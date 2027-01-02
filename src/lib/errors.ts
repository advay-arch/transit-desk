export type FieldErrors = Record<string, string>;
/** Production builds hide error messages from the browser but keep this, so the error screen can tell a refusal from a fault. */
export const NOT_PERMITTED = 'NOT_PERMITTED';
export class AppError extends Error {
  digest?: string;
  constructor(public code: 'validation' | 'forbidden' | 'not_found' | 'conflict' | 'unauthenticated', message: string, public fields: FieldErrors = {}) {
    super(message);
    if (code === 'forbidden') this.digest = NOT_PERMITTED;
  }
}
export const forbidden = (m = 'You do not have permission for this action') => new AppError('forbidden', m);
export const notFound = (m = 'Record not found') => new AppError('not_found', m);
export const conflict = (m: string) => new AppError('conflict', m);
export const invalid = (fields: FieldErrors, m = 'Please correct the highlighted fields') => new AppError('validation', m, fields);
