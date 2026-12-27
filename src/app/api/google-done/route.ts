import { getNeonAuth, isNeonAuthEnabled } from '@/lib/neon-auth';
import { requestSignIn } from '@/lib/auth';
import { sendCode } from '@/lib/mailer';

const go = (to: string) => new Response(null, { status: 303, headers: { Location: to } }); // relative: never trusts a Host header

/** Where Google sends people back to. Google only proves whose email it is; it never signs anyone in.
 *  An email an Administrator added gets a code and the code screen; anyone else gets the "invalid credentials" pop-up. */
export async function GET() {
  if (!isNeonAuthEnabled()) return go('/sign-in');
  let email = '';
  try {
    const auth = getNeonAuth(); const { data } = await auth.getSession();
    if (data?.user?.email && data.user.emailVerified) email = data.user.email.trim().toLowerCase();
    await auth.signOut().catch(() => {}); // the Google session is not kept
  } catch { /* treated as invalid below */ }
  if (!email) return go('/sign-in?google=invalid');
  const r = await requestSignIn(email);
  if (!r.code) return go('/sign-in?google=invalid');
  await sendCode(email, r.code);
  return go(`/sign-in?otp=${encodeURIComponent(email)}${r.code && process.env.SHOW_DEV_LINKS === 'true' ? `&dev=${r.code}` : ''}`);
}
