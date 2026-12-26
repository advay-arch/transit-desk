import { LoginForm } from './LoginForm';
import { isNeonAuthEnabled } from '@/lib/neon-auth';
import { signOut } from '../actions';

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const googleEnabled = isNeonAuthEnabled();
  const emailEnabled = Boolean(process.env.SMTP_HOST?.trim()) || process.env.SHOW_DEV_LINKS === 'true' || !googleEnabled;
  return <div className="center card"><h2>Transit Desk</h2><p className="muted">Private site. Sign-in is by invitation, using your verified work email.</p>
    <p className="help">{googleEnabled && !emailEnabled ? 'Sign in with your approved Google account.' : 'Use Google sign-in or enter your work email for a 6-digit code.'} Not invited yet, or your access ended? Ask an Administrator. Roles and client scope are set separately from sign-in.</p>
    {sp.invalid && <div className="err">That link is invalid, already used or expired. Ask an Administrator for a new invitation.</div>}
    {sp.expired && <div className="err">Your session ended. Please sign in again.</div>}
    {sp.unauthorized && <div className="err">Your Google account is not linked to an active employee in Transit Desk. Ask an Administrator. <form action={signOut} style={{ display: 'inline' }}><button className="secondary" type="submit">Sign out</button></form></div>}
    <LoginForm googleEnabled={googleEnabled} emailEnabled={emailEnabled} /></div>;
}
