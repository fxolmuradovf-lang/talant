import { NextResponse } from 'next/server';
import { checkPassword, makeToken, COOKIE_NAME, cookieOptions } from '@/lib/auth';

export const runtime = 'nodejs';

// Small brute-force brake: per-instance, per-IP, counting FAILURES only, so a
// shared office IP with many legitimate logins is never locked out.
const attempts = new Map();
const WINDOW = 10 * 60_000;
const MAX_FAILURES = 15;

function failureCount(ip) {
  const rec = attempts.get(ip);
  if (!rec || Date.now() - rec.t > WINDOW) return 0;
  return rec.n;
}

function noteFailure(ip) {
  const now = Date.now();
  const rec = attempts.get(ip);
  if (!rec || now - rec.t > WINDOW) attempts.set(ip, { n: 1, t: now });
  else rec.n += 1;
  if (attempts.size > 5000) {
    for (const [key, val] of attempts) {
      if (now - val.t > WINDOW) attempts.delete(key);
    }
  }
}

export async function POST(request) {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  if (failureCount(ip) >= MAX_FAILURES) {
    return NextResponse.json({ ok: false, error: 'Кўп марта уриниб кўрдингиз. 10 дақиқадан сўнг қайта уриниб кўринг.' }, { status: 429 });
  }

  let password = '';
  try {
    const body = await request.json();
    password = body?.password ?? '';
  } catch {
    /* ignore */
  }

  if (!process.env.SITE_PASSWORD) {
    return NextResponse.json({ ok: false, error: 'SITE_PASSWORD муҳит ўзгарувчиси белгиланмаган.' }, { status: 500 });
  }
  if (!checkPassword(password)) {
    noteFailure(ip);
    await new Promise((r) => setTimeout(r, 400));
    return NextResponse.json({ ok: false, error: 'Парол хато.' }, { status: 401 });
  }

  attempts.delete(ip);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE_NAME, makeToken(), cookieOptions());
  return res;
}
