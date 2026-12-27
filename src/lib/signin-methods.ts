import { isNeonAuthEnabled } from './neon-auth';
/** Email code is the sign-in path. Password and Google are off unless the owner turns them on (SIGNIN_PASSWORD=true, SIGNIN_GOOGLE=true). */
export const passwordSignInOn = (env = process.env) => env.SIGNIN_PASSWORD === 'true';
export const googleSignInOn = (env = process.env) => env.SIGNIN_GOOGLE === 'true' && isNeonAuthEnabled();
