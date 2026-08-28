import { NextResponse } from 'next/server';
import { isLoggedIn } from '@/lib/auth';
import { getRows } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  if (!(await isLoggedIn())) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }
  try {
    const data = await getRows();
    return NextResponse.json({ ok: true, ...data }, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return NextResponse.json({ ok: false, error: String(err?.message || err) }, { status: 500 });
  }
}
