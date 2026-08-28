import { NextResponse } from 'next/server';
import { checkAdmin } from '@/lib/auth';
import { uploadPhoto } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_BYTES = 4 * 1024 * 1024;

/** Photo upload endpoint for the update script (multipart: id, kind, file). */
export async function POST(request) {
  if (!checkAdmin(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ ok: false, error: 'multipart form required' }, { status: 400 });
  }

  const id = String(form.get('id') || '').slice(0, 200);
  const kind = String(form.get('kind') || 'doc').replace(/[^a-z]/g, '') || 'doc';
  const file = form.get('file');
  if (!id) return NextResponse.json({ ok: false, error: 'id required' }, { status: 400 });
  if (!file || typeof file === 'string') return NextResponse.json({ ok: false, error: 'file required' }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ ok: false, error: 'file too large' }, { status: 413 });

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const type = file.type && file.type.startsWith('image/') ? file.type : 'image/jpeg';
    const url = await uploadPhoto(id, buffer, { contentType: type, kind });
    return NextResponse.json({ ok: true, url });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err?.message || err) }, { status: 500 });
  }
}
