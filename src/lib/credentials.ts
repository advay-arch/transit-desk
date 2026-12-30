// Sign-in is by emailed code only. What is left here is the request for help from someone who cannot get in.
import { withoutOrg } from './db';

/** "I cannot sign in": tells the Administrators, once an hour per person. The caller learns nothing about whether the name exists. */
export async function requestHelp(identifier: string, note: string) {
  if (!identifier.trim()) return;
  await withoutOrg((db) => db.query('select auth_help_request($1,$2)', [identifier.slice(0, 200), note.slice(0, 300)]));
}
