'use client';
import { useActionState, useState } from 'react';
import { createAuthClient } from '@neon/auth/next';
import { signIn, verifySignIn } from '../actions';

export function LoginForm({ googleEnabled = false, emailEnabled = true }: { googleEnabled?: boolean; emailEnabled?: boolean }) {
  const [email, setEmail] = useState('');
  const [oauthErr, setOauthErr] = useState('');
  const [oauthPending, setOauthPending] = useState(false);
  const [s, ask, asking] = useActionState(async (p: Awaited<ReturnType<typeof signIn>> | undefined, fd: FormData) => { setEmail(String(fd.get('email') ?? '').trim().toLowerCase()); return signIn(p as never, fd); }, undefined);
  const [v, check, checking] = useActionState(verifySignIn, undefined);

  async function signInGoogle() {
    setOauthErr(''); setOauthPending(true);
    try {
      const client = createAuthClient();
      const res = await client.signIn.social({ provider: 'google', callbackURL: '/' });
      if (res?.error) { setOauthErr(res.error.message ?? 'Google sign-in failed'); setOauthPending(false); }
    } catch (e) {
      setOauthErr(e instanceof Error ? e.message : 'Google sign-in failed');
      setOauthPending(false);
    }
  }

  return <>
    {googleEnabled && <div className="form" style={{ marginBottom: emailEnabled ? '1rem' : 0 }}>
      <div className="actions"><button type="button" onClick={signInGoogle} disabled={oauthPending}>{oauthPending ? 'Redirecting to Google…' : 'Sign in with Google'}</button></div>
      {oauthErr && <div className="err" role="alert">{oauthErr}</div>}
    </div>}
    {emailEnabled && (!s?.ok ? <form action={ask} className="form">{s?.message && <div className="err" role="alert">{s.message}</div>}<div className="field"><label htmlFor="email">Work email</label><input id="email" name="email" type="email" autoComplete="username" required autoFocus={!googleEnabled} /></div>
      <div className="actions"><button disabled={asking} className={googleEnabled ? 'secondary' : undefined}>{asking ? 'Sending…' : 'Email me a code'}</button></div></form>
      : <form action={check} className="form"><input type="hidden" name="email" value={email} />
        <div className="ok" role="status">{s.message}</div>
        {s.devLink && <div className="devlink">Staging only (no email is sent): your code is <b>{s.devLink}</b></div>}
        <div className="field"><label htmlFor="code">6-digit code sent to {email}</label><input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required autoFocus className="otp" /></div>
        {v?.message && <div className="err" role="alert">{v.message}</div>}
        <div className="actions"><button disabled={checking}>{checking ? 'Checking…' : 'Sign in'}</button><button type="button" className="secondary" onClick={() => location.reload()}>Use another email / resend</button></div></form>)}
  </>;
}
