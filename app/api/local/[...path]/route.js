import fs from 'node:fs/promises';
import path from 'node:path';
import { isLocal } from '@/lib/blobdriver';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json',
};

/**
 * Serves files from LOCAL_STORE_DIR during local development, standing in for
 * Vercel Blob's CDN. Disabled entirely when LOCAL_STORE_DIR is unset.
 */
export async function GET(_request, { params }) {
  if (!isLocal()) return new Response('Not found', { status: 404 });
  const { path: parts } = await params;
  const root = path.resolve(process.env.LOCAL_STORE_DIR);
  const target = path.resolve(root, ...(parts || []));
  if (target !== root && !target.startsWith(root + path.sep)) {
    return new Response('Forbidden', { status: 403 });
  }
  try {
    const data = await fs.readFile(target);
    return new Response(data, {
      headers: {
        'content-type': TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'public, max-age=31536000, immutable',
      },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}
