import Link from 'next/link';
import { redirect } from 'next/navigation';
import { LoginForm } from './LoginForm';
import { googleSignInOn, passwordSignInOn } from '@/lib/signin-methods';
import { currentSession } from '@/lib/server';

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  if (await currentSession()) redirect('/'); // already signed in
  if (sp.google === 'invalid' || sp.google === 'error') return <main className="signin card" role="alert" aria-labelledby="ge-h">
    <h1 id="ge-h">{sp.google === 'invalid' ? 'Invalid credentials' : 'Google sign-in did not finish'}</h1>
    <p>{sp.google === 'invalid' ? 'This Google account has not been added to TripPe. Ask an Administrator to add your work email, then try again.' : 'Something went wrong while signing in with Google. Nothing was changed. Go back and try again, or use the emailed code with the email an Administrator added.'}</p>
    <Link href="/sign-in" className="btn wide">Back to sign in</Link>
  </main>;
  const googleEnabled = googleSignInOn(); const passwordEnabled = passwordSignInOn();
  const emailEnabled = true; // the sign-in path; when this server cannot send, the form says so plainly
  return <main className="signin card">
    <h1>TripPe</h1>
    <p className="muted">Sign in with the work email your Administrator added. People who have not been added, or whose access was removed, cannot sign in.</p>
    {sp.invalid && <div className="err">That link is invalid, already used or expired. Sign in with a code instead, or ask an Administrator.</div>}
    {sp.expired && <div className="err">Your session ended. Please sign in again.</div>}
    <LoginForm startEmail={sp.otp} startDev={sp.dev} googleEnabled={googleEnabled} emailEnabled={emailEnabled} passwordEnabled={passwordEnabled} />
  </main>;
}
