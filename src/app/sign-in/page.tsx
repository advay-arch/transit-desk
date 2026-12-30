import Link from 'next/link';
import { redirect } from 'next/navigation';
import { LoginForm } from './LoginForm';
import { Road } from './Road';
import { googleSignInOn } from '@/lib/signin-methods';
import { currentSession } from '@/lib/server';

function Shell({ children, ...rest }: React.ComponentProps<'main'>) {
  return <main className="signin" {...rest}>
    <header className="signin-art"><h1>TripPe</h1><Road /></header>
    <div className="signin-pane"><div className="signin-box">{children}</div></div>
  </main>;
}

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  if (await currentSession()) redirect('/'); // already signed in
  if (sp.google === 'invalid' || sp.google === 'error') return <Shell role="alert" aria-labelledby="ge-h">
    <h2 id="ge-h">{sp.google === 'invalid' ? 'Invalid credentials' : 'Google sign-in did not finish'}</h2>
    <p>{sp.google === 'invalid' ? 'This Google account has not been added to TripPe. Ask an Administrator to add your work email, then try again.' : 'Something went wrong while signing in with Google. Nothing was changed. Go back and try again, or use the emailed code with the email an Administrator added.'}</p>
    <Link href="/sign-in" className="btn wide">Back to sign in</Link>
  </Shell>;
  const googleEnabled = googleSignInOn();
  const emailEnabled = true; // the sign-in path; when this server cannot send, the form says so plainly
  return <Shell>
    <h2>Sign in</h2>
    {sp.invalid && <div className="err">That link is invalid, already used or expired. Sign in with a code instead, or ask an Administrator.</div>}
    {sp.expired && <div className="err">Your session ended. Please sign in again.</div>}
    <LoginForm startEmail={sp.otp} startDev={sp.dev} googleEnabled={googleEnabled} emailEnabled={emailEnabled} />
  </Shell>;
}
