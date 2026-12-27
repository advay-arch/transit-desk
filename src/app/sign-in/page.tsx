import { redirect } from 'next/navigation';
import { LoginForm } from './LoginForm';
import { googleSignInOn, passwordSignInOn } from '@/lib/signin-methods';
import { currentSession } from '@/lib/server';

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  if (await currentSession()) redirect('/'); // already signed in
  const googleEnabled = googleSignInOn(); const passwordEnabled = passwordSignInOn();
  const emailEnabled = true; // the sign-in path; when this server cannot send, the form says so plainly
  return <main className="signin card">
    <h1>Transit Desk</h1>
    <p className="muted">Sign in with the work email your Administrator added. People who have not been added, or whose access was removed, cannot sign in.</p>
    {sp.invalid && <div className="err">That link is invalid, already used or expired. Sign in with a code instead, or ask an Administrator.</div>}
    {sp.expired && <div className="err">Your session ended. Please sign in again.</div>}
    <LoginForm googleInvalid={sp.google === 'invalid'} startEmail={sp.otp} startDev={sp.dev} googleEnabled={googleEnabled} emailEnabled={emailEnabled} passwordEnabled={passwordEnabled} />
  </main>;
}
