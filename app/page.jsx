import { isLoggedIn } from '@/lib/auth';
import Login from '@/components/Login';
import TableApp from '@/components/TableApp';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const authed = await isLoggedIn();
  if (!authed) {
    return <Login configured={Boolean(process.env.SITE_PASSWORD)} />;
  }
  return <TableApp />;
}
