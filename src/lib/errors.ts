export type FieldErrors = Record<string, string>;
export class AppError extends Error {
  constructor(public code: 'validation' | 'forbidden' | 'not_found' | 'conflict' | 'unauthenticated', message: string, public fields: FieldErrors = {}) {
    super(message);
  }
}
export const forbidden = (m = 'You do not have permission for this action') => new AppError('forbidden', m);
export const notFound = (m = 'Record not found') => new AppError('not_found', m);
export const conflict = (m: string) => new AppError('conflict', m);
export const invalid = (fields: FieldErrors, m = 'Please correct the highlighted fields') => new AppError('validation', m, fields);
