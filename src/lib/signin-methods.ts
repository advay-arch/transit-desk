import { isNeonAuthEnabled } from './neon-auth';
/** The emailed code is the only way in. The Google shortcut stays off unless SIGNIN_GOOGLE=true. */
export const googleSignInOn = (env = process.env) => env.SIGNIN_GOOGLE === 'true' && isNeonAuthEnabled();
