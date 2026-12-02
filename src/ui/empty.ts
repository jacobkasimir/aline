/** Stable empty array for `useLiveQuery(...) ?? NONE` so memo dependencies don't change while loading. */
export const NONE: never[] = [];
