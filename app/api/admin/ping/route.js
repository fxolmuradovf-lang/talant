import { NextResponse } from 'next/server';
import { checkAdmin } from '@/lib/auth';
import { hasRedis, blobConfigured } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Lets the script verify its token and the server's storage config up front. */
export async function GET(request) {
  const authed = checkAdmin(request);
  return NextResponse.json(
    {
      ok: authed,
      adminTokenConfigured: Boolean(process.env.ADMIN_TOKEN),
      sitePasswordConfigured: Boolean(process.env.SITE_PASSWORD),
      blob: blobConfigured(),
      redis: hasRedis(),
    },
    { status: authed ? 200 : 401 },
  );
}
