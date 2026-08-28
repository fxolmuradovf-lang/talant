import { NextResponse } from 'next/server';
import { checkAdmin } from '@/lib/auth';
import { writeBase, readBase, readOverrides } from '@/lib/store';
import { putObject, listObjects, deleteObjects, readJsonAt } from '@/lib/blobdriver';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Called by scripts/update.py. Replaces the base dataset.
 * Manual overrides are stored separately and are never touched here, which is
 * what makes "re-running the script never destroys typed work" true by design.
 *
 * Body: { syncId, chunkIndex, chunkCount, rows: [...] }
 * Chunking exists only so a very large dataset stays under Vercel's 4.5 MB
 * request body limit; chunkCount = 1 is the normal path.
 */
export async function POST(request) {
  if (!checkAdmin(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'bad json' }, { status: 400 });
  }

  const rows = Array.isArray(body?.rows) ? body.rows.map(normalizeRow).filter(Boolean) : null;
  if (!rows) return NextResponse.json({ ok: false, error: 'rows array required' }, { status: 400 });

  const chunkCount = Math.max(1, Number(body.chunkCount) || 1);
  const chunkIndex = Math.max(0, Number(body.chunkIndex) || 0);
  const syncId = String(body.syncId || 'single').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'single';

  const allowShrink = Boolean(body.allowShrink);

  try {
    if (chunkCount === 1) {
      const result = await commit(rows, allowShrink);
      return NextResponse.json({ ok: result.ok !== false, ...result }, { status: result.ok === false ? 409 : 200 });
    }

    await putObject(
      `tmp/sync-${syncId}-${String(chunkIndex).padStart(4, '0')}.json`,
      JSON.stringify(rows),
      { contentType: 'application/json', random: false, cacheSeconds: 60 },
    );

    if (chunkIndex < chunkCount - 1) {
      return NextResponse.json({ ok: true, received: chunkIndex + 1, of: chunkCount });
    }

    const chunks = await listObjects(`tmp/sync-${syncId}-`);
    if (chunks.length !== chunkCount) {
      return NextResponse.json(
        { ok: false, error: `expected ${chunkCount} chunks, found ${chunks.length}` },
        { status: 409 },
      );
    }
    chunks.sort((a, b) => a.pathname.localeCompare(b.pathname));
    const all = [];
    for (const c of chunks) all.push(...(await readJsonAt(c.url)));
    const result = await commit(all, allowShrink);
    await deleteObjects(chunks.map((c) => c.url)).catch(() => {});
    return NextResponse.json({ ok: result.ok !== false, ...result }, { status: result.ok === false ? 409 : 200 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err?.message || err) }, { status: 500 });
  }
}

/**
 * A sync replaces the whole table, so a truncated run (wrong column letter,
 * a stray --limit, an xlsx that failed to parse) would silently wipe it.
 * Refuse anything that drops more than half the rows unless told otherwise.
 */
async function commit(rows, allowShrink = false) {
  const seen = new Set();
  const unique = [];
  for (const r of rows) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    unique.push(r);
  }

  const previous = await readBase();
  const before = previous.rows.length;
  if (!allowShrink && before > 0 && unique.length < Math.ceil(before / 2)) {
    return {
      ok: false,
      error:
        `Хавфсизлик текшируви: сайтда ${before} қатор бор эди, янги маълумотда эса ${unique.length} та. ` +
        `Агар бу тўғри бўлса, скриптни --allow-shrink билан ишга туширинг.`,
      count: before,
      wouldBe: unique.length,
      rejected: true,
    };
  }

  const { updatedAt } = await writeBase(unique);
  const ov = await readOverrides();
  const orphans = Object.keys(ov).filter((id) => !seen.has(id));
  return {
    count: unique.length,
    previousCount: before,
    updatedAt,
    orphanOverrides: orphans.length,
    orphanIds: orphans.slice(0, 50),
  };
}

function normalizeRow(r) {
  if (!r || typeof r !== 'object') return null;
  const id = String(r.id ?? '').trim().slice(0, 200);
  if (!id) return null;
  const str = (v, n) => (v == null ? '' : String(v).slice(0, n));
  return {
    id,
    name: str(r.name, 300),
    dob: str(r.dob, 100),
    education: str(r.education, 6000),
    position: str(r.position, 6000),
    photoUrl: r.photoUrl ? str(r.photoUrl, 1000) : null,
    photoThumbUrl: r.photoThumbUrl ? str(r.photoThumbUrl, 1000) : null,
    photoHash: r.photoHash ? str(r.photoHash, 80) : null,
    photoSource: str(r.photoSource, 300),
  };
}
