import { NextResponse } from 'next/server';
import { checkAdmin } from '@/lib/auth';
import { readBase, photoManifest, hasRedis, blobConfigured } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The script calls this first so it can skip re-uploading photos whose bytes
 * have not changed since the last run.
 */
export async function GET(request) {
  if (!checkAdmin(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }
  try {
    const base = await readBase();
    const hashes = await photoManifest();
    const photos = {};
    for (const row of base.rows) {
      if (row.photoHash) photos[row.id] = { hash: row.photoHash, url: row.photoUrl, thumb: row.photoThumbUrl };
    }
    return NextResponse.json({
      ok: true,
      count: base.rows.length,
      updatedAt: base.updatedAt,
      hashes,
      photos,
      storage: { redis: hasRedis(), blob: blobConfigured() },
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err?.message || err) }, { status: 500 });
  }
}
