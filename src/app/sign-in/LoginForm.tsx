'use client';
import { useActionState, useState } from 'react';
import { createAuthClient } from '@neon/auth/next';
import { signIn, verifySignIn, passwordSignIn, helpRequestAction } from '../actions';

export function LoginForm(props: { googleInvalid?: boolean; startEmail?: string; startDev?: string; googleEnabled?: boolean; emailEnabled?: boolean; passwordEnabled?: boolean }) {
  const [round, setRound] = useState(0); // "Use a different email" remounts the form: clean state, no page reload
  return <Steps key={round} {...props} again={() => setRound((n) => n + 1)} />;
}

function Steps({ googleInvalid = false, startEmail, startDev, googleEnabled = false, emailEnabled = true, passwordEnabled = false, again }: { googleInvalid?: boolean; startEmail?: string; startDev?: string; googleEnabled?: boolean; emailEnabled?: boolean; passwordEnabled?: boolean; again: () => void }) {
  const [popup, setPopup] = useState(googleInvalid);
  const [email, setEmail] = useState(startEmail ?? '');
  const [oauthErr, setOauthErr] = useState('');
  const [oauthPending, setOauthPending] = useState(false);
  const [s, ask, asking] = useActionState(async (p: Awaited<ReturnType<typeof signIn>> | undefined, fd: FormData) => { setEmail(String(fd.get('email') ?? '').trim().toLowerCase()); return signIn(p as never, fd); },
    // Coming back from Google with an added email: the code is already sent, so start on the code screen.
    startEmail ? { ok: true, message: 'Google confirmed this email. A 6-digit code has been sent to it. It lasts 15 minutes.', devLink: startDev } : undefined);
  const [v, check, checking] = useActionState(verifySignIn, undefined);
  const [pw, doPw, pwPending] = useActionState(passwordSignIn, undefined);
  const [hp, doHelp, hpPending] = useActionState(helpRequestAction, undefined);

  async function signInGoogle() {
    setOauthErr(''); setOauthPending(true);
    try {
      const client = createAuthClient();
      const res = await client.signIn.social({ provider: 'google', callbackURL: '/api/google-done' });
      if (res?.error) { setOauthErr(res.error.message ?? 'Google sign-in failed'); setOauthPending(false); }
    } catch (e) {
      setOauthErr(e instanceof Error ? e.message : 'Google sign-in failed');
      setOauthPending(false);
    }
  }

  return <>
    {popup && <div role="alertdialog" aria-modal="true" aria-labelledby="gi-h" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 50, display: 'grid', placeItems: 'center', padding: 12 }}>
      <div className="card" style={{ maxWidth: 380 }}><h2 id="gi-h" style={{ marginTop: 0 }}>Invalid credentials</h2>
        <p>This Google account has not been added to Transit Desk. Ask an Administrator to add your work email, then try again.</p>
        <button type="button" autoFocus onClick={() => { setPopup(false); history.replaceState(null, '', '/sign-in'); }}>OK</button></div></div>}
    {emailEnabled && (!s?.ok ? <form action={ask} className="form">{s?.message && <div className="err" role="alert">{s.message}</div>}<div className="field"><label htmlFor="email">Work email</label><input id="email" name="email" type="email" autoComplete="username" required autoFocus /></div>
      <div className="help">A 6-digit code is sent only to an email an Administrator has added.</div>
      <button disabled={asking} className="wide">{asking ? 'Sending…' : 'Email me a code'}</button></form>
      : <form action={check} className="form"><input type="hidden" name="email" value={email} />
        <div className="ok" role="status">{s.message}</div>
        {!s.devLink && <div className="help">Nothing arrived? Check spam, or ask an Administrator to confirm this exact address was added.</div>}
        {s.devLink && <div className="devlink">Staging only (no email is sent): your code is <b>{s.devLink}</b></div>}
        <div className="field"><label htmlFor="code">6-digit code sent to {email}</label><input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required autoFocus className="otp" /></div>
        {v?.message && <div className="err" role="alert">{v.message}</div>}
        <div className="actions"><button disabled={checking}>{checking ? 'Checking…' : 'Sign in'}</button><button type="button" className="secondary" onClick={again}>Use a different email</button></div></form>)}
    {googleEnabled && !s?.ok && <div className="or"><span>or</span></div>}
    {googleEnabled && !s?.ok && <div className="form">
      <button type="button" className="wide" onClick={signInGoogle} disabled={oauthPending}>{oauthPending ? 'Redirecting to Google…' : 'Sign in with Google'}</button>
      {oauthErr && <div className="err" role="alert">{oauthErr}</div>}
    </div>}
    {passwordEnabled && !s?.ok && <div className="or"><span>or</span></div>}
    {passwordEnabled && !s?.ok && <form action={doPw} className="form" aria-label="Sign in with username and password">{pw?.message && <div className="err" role="alert">{pw.message}</div>}
      <div className="field"><label htmlFor="username">Username</label><input id="username" name="username" autoComplete="username" autoCapitalize="none" required /></div>
      <div className="field"><label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="current-password" required /></div>
      <div className="help">Your Administrator gives you a username and password. Only they can change them.</div>
      <button disabled={pwPending} className="wide">{pwPending ? 'Signing in…' : 'Sign in'}</button></form>}
    {!s?.ok && <details className="help-req"><summary>I cannot sign in</summary>
      <form action={doHelp} className="form" aria-label="Ask an Administrator for help">{hp?.message && <div className="ok" role="status">{hp.message}</div>}
        <div className="field"><label htmlFor="who">Your email address</label><input id="who" name="who" required /></div>
        <div className="field"><label htmlFor="note">What happened (optional)</label><input id="note" name="note" maxLength={300} /></div>
        <button disabled={hpPending} className="secondary">{hpPending ? 'Sending…' : 'Ask an Administrator for help'}</button></form></details>}
  </>;
}
