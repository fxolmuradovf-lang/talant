import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { put, list, del } from '@vercel/blob';

/*
 * Two interchangeable object stores behind one tiny interface.
 *
 *  - Vercel Blob: what production uses.
 *  - Local folder: used when LOCAL_STORE_DIR is set, so `npm run dev` works
 *    with no Vercel storage at all. Files land in that folder and are served
 *    back through /api/local/*. Dev-only convenience.
 */

export function isLocal() {
  return Boolean(process.env.LOCAL_STORE_DIR);
}

export function blobConfigured() {
  return isLocal() || Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
}

function localRoot() {
  return path.resolve(process.env.LOCAL_STORE_DIR);
}

const LOCAL_PREFIX = '/api/local/';

function localUrl(pathname) {
  return LOCAL_PREFIX + pathname;
}

function pathnameFromUrl(url) {
  const i = url.indexOf(LOCAL_PREFIX);
  return i === -1 ? null : url.slice(i + LOCAL_PREFIX.length);
}

/** Store bytes/text. `random: true` appends a unique suffix like Blob does. */
export async function putObject(pathname, body, { contentType, random = true, cacheSeconds } = {}) {
  if (isLocal()) {
    const ext = path.extname(pathname);
    const stem = pathname.slice(0, pathname.length - ext.length);
    const final = random ? `${stem}-${crypto.randomBytes(6).toString('hex')}${ext}` : pathname;
    const dest = path.join(localRoot(), final);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, typeof body === 'string' ? body : Buffer.from(body));
    return { url: localUrl(final), pathname: final };
  }
  const res = await put(pathname, body, {
    access: 'public',
    addRandomSuffix: random,
    allowOverwrite: !random,
    contentType,
    ...(cacheSeconds != null ? { cacheControlMaxAge: cacheSeconds } : {}),
  });
  return { url: res.url, pathname: res.pathname };
}

export async function listObjects(prefix) {
  if (isLocal()) {
    const root = localRoot();
    const out = [];
    async function walk(dir, rel) {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const relPath = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(path.join(dir, e.name), relPath);
        else if (relPath.startsWith(prefix)) {
          const st = await fs.stat(path.join(dir, e.name));
          out.push({ url: localUrl(relPath), pathname: relPath, uploadedAt: st.mtime.toISOString() });
        }
      }
    }
    await walk(root, '');
    return out;
  }
  const { blobs } = await list({ prefix, limit: 1000 });
  return blobs.map((b) => ({ url: b.url, pathname: b.pathname, uploadedAt: b.uploadedAt }));
}

export async function deleteObjects(urls) {
  if (!urls?.length) return;
  if (isLocal()) {
    await Promise.all(
      urls.map(async (u) => {
        const p = pathnameFromUrl(u);
        if (p) await fs.rm(path.join(localRoot(), p), { force: true });
      }),
    );
    return;
  }
  await del(urls);
}

export async function readJsonAt(url) {
  if (url.startsWith(LOCAL_PREFIX)) {
    const p = pathnameFromUrl(url);
    const raw = await fs.readFile(path.join(localRoot(), p), 'utf8');
    return JSON.parse(raw);
  }
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`blob fetch ${res.status}`);
  return res.json();
}
