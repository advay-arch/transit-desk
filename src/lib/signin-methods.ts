import { isNeonAuthEnabled } from './neon-auth';
/** The emailed code is the only way in. Google only identifies the person and then leads to the code screen; it is on whenever Neon Auth is configured (SIGNIN_GOOGLE=false switches it off). Password is off unless SIGNIN_PASSWORD=true. */
export const passwordSignInOn = (env = process.env) => env.SIGNIN_PASSWORD === 'true';
export const googleSignInOn = (env = process.env) => env.SIGNIN_GOOGLE !== 'false' && isNeonAuthEnabled();
