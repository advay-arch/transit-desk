/** Every business type except a cement one. "Non Cement" counts as non-cement; a rate with no type (NA) does not. */
export const isNonCement = (type?: string | null) => !!type && (/non[\s_-]*cement/i.test(type) || !/cement/i.test(type));

/** Settings, "Business type rule": the business types that run on diesel. Until it is saved, cement ones do. Null = the type is not known. */
export const runsOnDiesel = (type: string | null | undefined, rule: string[] | null) =>
  !type ? null : rule ? rule.some((x) => x.toLowerCase() === type.toLowerCase()) : !isNonCement(type);

/** The goods category a set of rate business types agrees on, or null. */
export const categoryOf = (types: (string | null)[]) => {
  const c = new Set(types.filter(Boolean).map((t) => (isNonCement(t) ? 'non_cement' : 'cement')));
  return c.size === 1 ? [...c][0] : null;
};
