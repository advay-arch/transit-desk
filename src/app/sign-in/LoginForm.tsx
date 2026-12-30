'use client';
import { Must } from '@/components/Must';
import { useActionState, useState } from 'react';
import { createAuthClient } from '@neon/auth/next';
import { signIn, verifySignIn, helpRequestAction } from '../actions';

export function LoginForm(props: { startEmail?: string; startDev?: string; googleEnabled?: boolean; emailEnabled?: boolean }) {
  const [round, setRound] = useState(0); // "Use a different email" remounts the form: clean state, no page reload
  return <Steps key={round} {...props} again={() => setRound((n) => n + 1)} />;
}

function Steps({ startEmail, startDev, googleEnabled = false, emailEnabled = true, again }: { startEmail?: string; startDev?: string; googleEnabled?: boolean; emailEnabled?: boolean; again: () => void }) {
  const [email, setEmail] = useState(startEmail ?? '');
  const [oauthErr, setOauthErr] = useState('');
  const [oauthPending, setOauthPending] = useState(false);
  const [s, ask, asking] = useActionState(async (p: Awaited<ReturnType<typeof signIn>> | undefined, fd: FormData) => { setEmail(String(fd.get('email') ?? '').trim().toLowerCase()); return signIn(p as never, fd); },
    // Coming back from Google with an added email: the code is already sent, so start on the code screen.
    startEmail ? { ok: true, message: 'Google confirmed this email. A 6-digit code has been sent to it. It lasts 15 minutes.', devLink: startDev } : undefined);
  const [v, check, checking] = useActionState(verifySignIn, undefined);
  const [hp, doHelp, hpPending] = useActionState(helpRequestAction, undefined);

  async function signInGoogle() {
    setOauthErr(''); setOauthPending(true);
    try {
      const client = createAuthClient();
      const res = await client.signIn.social({ provider: 'google', callbackURL: '/api/google-done', errorCallbackURL: '/sign-in?google=error' });
      if (res?.error) { setOauthErr(res.error.message ?? 'Google sign-in failed'); setOauthPending(false); }
    } catch (e) {
      setOauthErr(e instanceof Error ? e.message : 'Google sign-in failed');
      setOauthPending(false);
    }
  }

  return <>
    {emailEnabled && (!s?.ok ? <form action={ask} className="form">{s?.message && <div className="err" role="alert">{s.message}</div>}<div className="field"><label htmlFor="email">Work email</label><Must><input id="email" name="email" type="email" autoComplete="username" required autoFocus placeholder="name@company.com" /></Must></div>
      <button disabled={asking} className="wide">{asking ? 'Sending…' : 'Email me a code'}</button></form>
      : <form action={check} className="form"><input type="hidden" name="email" value={email} />
        <div className="ok" role="status">{s.message}</div>
        {s.devLink && <div className="devlink">Staging only (no email is sent): your code is <b>{s.devLink}</b></div>}
        <div className="field"><label htmlFor="code">6-digit code sent to {email}</label><Must><input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required autoFocus className="otp" /></Must></div>
        {v?.message && <div className="err" role="alert">{v.message}</div>}
        <div className="actions"><button disabled={checking}>{checking ? 'Checking…' : 'Sign in'}</button><button type="button" className="secondary" onClick={again}>Use a different email</button></div></form>)}
    {googleEnabled && !s?.ok && <div className="or"><span>or</span></div>}
    {googleEnabled && !s?.ok && <div className="form">
      <button type="button" className="wide secondary" onClick={signInGoogle} disabled={oauthPending}>{oauthPending ? 'Redirecting to Google…' : 'Sign in with Google'}</button>
      {oauthErr && <div className="err" role="alert">{oauthErr}</div>}
    </div>}
    {!s?.ok && <details className="help-req"><summary>I cannot sign in</summary>
      <form action={doHelp} className="form" aria-label="Ask an Administrator for help">{hp?.message && <div className="ok" role="status">{hp.message}</div>}
        <div className="field"><label htmlFor="who">Your email address</label><Must><input id="who" name="who" required /></Must></div>
        <div className="field"><label htmlFor="note">What happened (optional)</label><input id="note" name="note" maxLength={300} /></div>
        <button disabled={hpPending} className="secondary">{hpPending ? 'Sending…' : 'Ask an Administrator for help'}</button></form></details>}
  </>;
}
