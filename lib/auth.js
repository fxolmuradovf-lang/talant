import crypto from 'node:crypto';
import { cookies } from 'next/headers';

export const COOKIE_NAME = 'talant_session';
const SESSION_DAYS = 30;

function secret() {
  const s = process.env.AUTH_SECRET;
  if (s && s.length >= 8) return s;
  // Fallback so the app still boots if AUTH_SECRET was forgotten. Sessions
  // then die on every redeploy, which is annoying but not insecure.
  return 'insecure-fallback-' + (process.env.SITE_PASSWORD || 'no-password');
}

/**
 * The current password is folded into the signing key, so changing
 * SITE_PASSWORD immediately invalidates every session that was issued under
 * the old one - which is the whole point of changing it.
 */
function signingKey() {
  return crypto
    .createHash('sha256')
    .update(secret() + '|' + (process.env.SITE_PASSWORD || ''))
    .digest();
}

function sign(payload) {
  return crypto.createHmac('sha256', signingKey()).update(payload).digest('base64url');
}

export function makeToken() {
  const exp = Date.now() + SESSION_DAYS * 86400_000;
  return `${exp}.${sign(String(exp))}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return false;
  const [exp, sig] = token.split('.');
  if (!exp || !sig) return false;
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  const expected = sign(exp);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Constant-time password comparison. */
export function checkPassword(input) {
  const real = process.env.SITE_PASSWORD || '';
  if (!real) return false; // no password configured -> refuse everything
  const a = Buffer.from(String(input ?? ''));
  const b = Buffer.from(real);
  if (a.length !== b.length) {
    // still burn a compare to keep timing flat
    crypto.timingSafeEqual(b, b);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

/** For server components / route handlers: is the visitor logged in? */
export async function isLoggedIn() {
  const jar = await cookies();
  return verifyToken(jar.get(COOKIE_NAME)?.value);
}

export function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_DAYS * 86400,
  };
}

/** Bearer-token check used by the update script's admin endpoints. */
export function checkAdmin(request) {
  const expected = process.env.ADMIN_TOKEN || '';
  if (!expected) return false;
  const header = request.headers.get('authorization') || '';
  const got = header.replace(/^Bearer\s+/i, '');
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
