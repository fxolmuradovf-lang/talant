import { NextResponse } from 'next/server';
import { isLoggedIn } from '@/lib/auth';
import { writeOverrides, getRows } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_TALANT = 8000;

export async function POST(request) {
  if (!(await isLoggedIn())) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  let patch;
  try {
    const body = await request.json();
    patch = body?.patch;
  } catch {
    return NextResponse.json({ ok: false, error: 'bad json' }, { status: 400 });
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return NextResponse.json({ ok: false, error: 'patch required' }, { status: 400 });
  }
  if (Object.keys(patch).length > 2000) {
    return NextResponse.json({ ok: false, error: 'too many rows in one save' }, { status: 400 });
  }

  const clean = {};
  for (const [id, fields] of Object.entries(patch)) {
    if (typeof id !== 'string' || id.length > 200) continue;
    const f = {};
    if ('talant' in fields) {
      const t = fields.talant == null ? null : String(fields.talant).slice(0, MAX_TALANT);
      f.talant = t && t.trim() ? t : null;
    }
    if ('photoUrl' in fields) f.photoUrl = fields.photoUrl ? String(fields.photoUrl).slice(0, 1000) : null;
    if ('photoThumbUrl' in fields) f.photoThumbUrl = fields.photoThumbUrl ? String(fields.photoThumbUrl).slice(0, 1000) : null;
    if ('photoCleared' in fields) f.photoCleared = fields.photoCleared ? true : null;
    if (Object.keys(f).length) clean[id] = f;
  }

  try {
    const result = await writeOverrides(clean);
    const data = await getRows();
    return NextResponse.json({ ok: true, saved: result.count, atomic: result.atomic, ...data });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err?.message || err) }, { status: 500 });
  }
}
