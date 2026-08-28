import { NextResponse } from 'next/server';
import { isLoggedIn } from '@/lib/auth';
import { uploadPhoto } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BYTES = 4 * 1024 * 1024; // Vercel Functions cap request bodies at 4.5 MB
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp']);

export async function POST(request) {
  if (!(await isLoggedIn())) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ ok: false, error: 'multipart form required' }, { status: 400 });
  }

  const id = String(form.get('id') || '').slice(0, 200);
  const file = form.get('file');
  if (!id) return NextResponse.json({ ok: false, error: 'id required' }, { status: 400 });
  if (!file || typeof file === 'string') return NextResponse.json({ ok: false, error: 'file required' }, { status: 400 });
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ ok: false, error: 'Расм ҳажми жуда катта (4 MB дан кичик бўлиши керак).' }, { status: 413 });
  }

  const contentType = ALLOWED.has(file.type) ? file.type : 'image/jpeg';
  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const url = await uploadPhoto(id, buffer, { contentType, kind: 'manual' });
    return NextResponse.json({ ok: true, url });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err?.message || err) }, { status: 500 });
  }
}
