import { Redis } from '@upstash/redis';
import {
  blobConfigured,
  deleteObjects,
  listObjects,
  putObject,
  readJsonAt,
} from './blobdriver';

/*
 * Storage layout
 * --------------
 * Object store (Vercel Blob) : every photo, plus the "base" dataset produced by
 *   the Python script (data/base-*.json). Paths carry a random suffix, which
 *   (a) makes URLs unguessable and (b) sidesteps CDN staleness, since a new
 *   upload never reuses the previous URL.
 * Redis / KV : the manual overrides only - Talant text and hand-uploaded photos
 *   - as a single hash. A save is one atomic HSET, so two people editing
 *   different rows can never clobber each other.
 *
 * With no Redis credentials everything degrades to object-store-only (overrides
 * in data/ov-*.json). Fully functional; two saves in the same second from
 * different devices could drop one. Adding Redis removes that caveat.
 *
 * Crucially, base data and overrides live apart. That is what makes "re-running
 * update.py never destroys typed work" true structurally, not by convention.
 */

const K_BASE_PTR = 'talant:basePtr';
const K_OVERRIDES = 'talant:ov';
const K_IMPORTED = 'talant:ovImported';

let _redis = null;
export function redis() {
  if (_redis !== null) return _redis;
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  _redis = url && token ? new Redis({ url, token }) : false;
  return _redis;
}

export function hasRedis() {
  return redis() !== false;
}

export { blobConfigured };

async function putJson(prefix, data) {
  const { url } = await putObject(`${prefix}-${Date.now()}.json`, JSON.stringify(data), {
    contentType: 'application/json',
    random: true,
  });
  return url;
}

async function newestObject(prefix) {
  const objects = await listObjects(prefix);
  if (!objects.length) return null;
  objects.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
  return objects[0];
}

/** Keep the newest `keep` files under a prefix, delete the rest. */
async function prune(prefix, keep = 3) {
  try {
    const objects = await listObjects(prefix);
    if (objects.length <= keep) return;
    objects.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
    await deleteObjects(objects.slice(keep).map((o) => o.url));
  } catch {
    /* pruning is best-effort */
  }
}

/* ------------------------------------------------------------------ base --- */

export async function readBase() {
  if (!blobConfigured()) return { rows: [], updatedAt: null, missingBlob: true };
  let url = null;
  const r = redis();
  if (r) {
    const ptr = await r.get(K_BASE_PTR);
    if (ptr) {
      try {
        url = (typeof ptr === 'string' ? JSON.parse(ptr) : ptr).url;
      } catch {
        url = null;
      }
    }
  }
  if (!url) url = (await newestObject('data/base-'))?.url || null;
  if (!url) return { rows: [], updatedAt: null };
  try {
    const data = await readJsonAt(url);
    return { rows: data.rows || [], updatedAt: data.updatedAt || null };
  } catch {
    return { rows: [], updatedAt: null };
  }
}

export async function writeBase(rows) {
  const payload = { rows, updatedAt: new Date().toISOString() };
  const url = await putJson('data/base', payload);
  const r = redis();
  if (r) {
    await r.set(
      K_BASE_PTR,
      JSON.stringify({ url, count: rows.length, updatedAt: payload.updatedAt }),
    );
  }
  await prune('data/base-', 3);
  return { url, updatedAt: payload.updatedAt };
}

/* ------------------------------------------------------------- overrides --- */

/**
 * `strict` matters: a read failure must never be mistaken for "no overrides".
 * writeOverrides reads before it writes, so a swallowed error there would
 * replace everyone's edits with just the row being saved.
 */
export async function readOverrides({ strict = false } = {}) {
  const r = redis();
  if (r) {
    const raw = (await r.hgetall(K_OVERRIDES)) || {};
    const out = {};
    for (const [id, val] of Object.entries(raw)) {
      out[id] = typeof val === 'string' ? safeParse(val) : val;
    }
    if (Object.keys(out).length === 0) {
      const imported = await importLegacyOverrides(r, strict);
      if (imported) return imported;
    }
    return out;
  }
  if (!blobConfigured()) return {};
  let newest;
  try {
    newest = await newestObject('data/ov-');
  } catch (err) {
    if (strict) throw new Error(`Таҳрирларни ўқиб бўлмади: ${err?.message || err}`);
    return {};
  }
  if (!newest) return {};
  try {
    return await readJsonAt(newest.url);
  } catch (err) {
    if (strict) throw new Error(`Таҳрирларни ўқиб бўлмади: ${err?.message || err}`);
    return {};
  }
}

/**
 * Connecting Redis after the site has been running on blob-only storage would
 * otherwise make every existing edit disappear. Pull them across once.
 */
async function importLegacyOverrides(r, strict) {
  if (await r.get(K_IMPORTED)) return null;
  let legacy = null;
  try {
    const newest = await newestObject('data/ov-');
    if (newest) legacy = await readJsonAt(newest.url);
  } catch (err) {
    if (strict) throw new Error(`Эски таҳрирларни ўқиб бўлмади: ${err?.message || err}`);
    return null;
  }
  const entries = Object.entries(legacy || {});
  if (!entries.length) {
    await r.set(K_IMPORTED, new Date().toISOString());
    return null;
  }
  const updates = {};
  for (const [id, val] of entries) updates[id] = JSON.stringify(val);
  await r.hset(K_OVERRIDES, updates);
  await r.set(K_IMPORTED, new Date().toISOString());
  return legacy;
}

/**
 * Merge a patch of overrides into storage.
 * patch = { [id]: { talant?, photoUrl?, photoThumbUrl?, photoCleared? } }
 * A field set to null/'' is removed, i.e. "revert to what the script found".
 */
export async function writeOverrides(patch) {
  const now = new Date().toISOString();
  const r = redis();
  if (r) {
    const existing = await readOverrides({ strict: true });
    const updates = {};
    const removals = [];
    for (const [id, fields] of Object.entries(patch)) {
      const merged = applyPatch(existing[id], fields, now);
      if (merged === null) removals.push(id);
      else updates[id] = JSON.stringify(merged);
    }
    if (Object.keys(updates).length) await r.hset(K_OVERRIDES, updates);
    if (removals.length) await r.hdel(K_OVERRIDES, ...removals);
    return { count: Object.keys(patch).length, atomic: true };
  }

  const all = await readOverrides({ strict: true });
  for (const [id, fields] of Object.entries(patch)) {
    const merged = applyPatch(all[id], fields, now);
    if (merged === null) delete all[id];
    else all[id] = merged;
  }
  await putJson('data/ov', all);
  await prune('data/ov-', 3);
  return { count: Object.keys(patch).length, atomic: false };
}

function applyPatch(prev, fields, now) {
  const next = { ...(prev || {}) };
  for (const [k, v] of Object.entries(fields || {})) {
    if (v === null || v === undefined || v === '') delete next[k];
    else next[k] = v;
  }
  delete next.updatedAt;
  if (Object.keys(next).length === 0) return null;
  next.updatedAt = now;
  return next;
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

/* ---------------------------------------------------------------- merged --- */

const PLACEHOLDER = '/placeholder-user.svg';

/** Base rows + manual overrides, with overrides always winning. */
export async function getRows() {
  const [base, ov] = await Promise.all([readBase(), readOverrides()]);
  const rows = base.rows.map((row) => {
    const o = ov[row.id] || {};
    const manualPhoto = o.photoUrl || null;
    const cleared = Boolean(o.photoCleared) && !manualPhoto;
    const photo = manualPhoto || (cleared ? null : row.photoUrl || null);
    const thumb = manualPhoto
      ? o.photoThumbUrl || manualPhoto
      : cleared
        ? null
        : row.photoThumbUrl || row.photoUrl || null;
    return {
      id: row.id,
      name: row.name || '',
      dob: row.dob || '',
      education: row.education || '',
      position: row.position || '',
      talant: o.talant || '',
      photo: photo || PLACEHOLDER,
      thumb: thumb || PLACEHOLDER,
      hasPhoto: Boolean(photo),
      photoIsManual: Boolean(manualPhoto),
      photoFromDoc: Boolean(row.photoUrl),
    };
  });

  // Overrides whose row has vanished from the xlsx (renamed person, most
  // likely). Surfaced in the UI so typed work is never silently lost.
  const known = new Set(base.rows.map((r) => r.id));
  const orphans = Object.entries(ov)
    .filter(([id]) => !known.has(id))
    .map(([id, o]) => ({ id, talant: o.talant || '', photoUrl: o.photoUrl || null }));

  return {
    rows,
    updatedAt: base.updatedAt,
    orphans,
    storage: { redis: hasRedis(), blob: blobConfigured() },
  };
}

/** id -> hash of the photo the script last uploaded, so re-runs skip uploads. */
export async function photoManifest() {
  const base = await readBase();
  const out = {};
  for (const row of base.rows) if (row.photoHash) out[row.id] = row.photoHash;
  return out;
}

export async function uploadPhoto(id, buffer, { contentType = 'image/jpeg', kind = 'full' } = {}) {
  const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg';
  const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, '') || 'row';
  const { url } = await putObject(`photos/${safeId}-${kind}.${ext}`, buffer, {
    contentType,
    random: true,
    cacheSeconds: 31536000,
  });
  return url;
}
