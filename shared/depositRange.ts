/** The standard deposit an artist can choose: 10% to 50%, in steps of 5. The app and the server both use this. */
export const DEPOSIT_RANGE = { min: 10, max: 50, step: 5 } as const;
export const DEPOSIT_RANGE_WORDS = `Choose a deposit from ${DEPOSIT_RANGE.min}% to ${DEPOSIT_RANGE.max}%.`;

/**
 * True when `next` can be the standard deposit. A percentage saved before the range was shared stays
 * valid for that artist until they change it.
 */
export const standardDepositAllowed = (
  next: number,
  saved?: number | null
): boolean =>
  next === saved || (next >= DEPOSIT_RANGE.min && next <= DEPOSIT_RANGE.max);
