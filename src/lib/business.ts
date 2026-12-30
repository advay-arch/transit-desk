/** Every business type except a cement one. "Non Cement" counts as non-cement; a rate with no type (NA) does not. */
export const isNonCement = (type?: string | null) => !!type && (/non[\s_-]*cement/i.test(type) || !/cement/i.test(type));
