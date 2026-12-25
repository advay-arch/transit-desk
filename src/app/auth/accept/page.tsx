import { acceptLink } from '../../actions';
// A button (POST) instead of consuming the token on GET, so mail scanners that prefetch links cannot use up the single-use token.
export default async function Accept({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { token } = await searchParams;
  return <div className="center card"><h2>Sign in to Transit Desk</h2><form action={acceptLink}><input type="hidden" name="token" value={token ?? ''} /><button>Continue</button></form></div>;
}
