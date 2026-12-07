/**
 * Builds a partial test double typed as the dependency it replaces. Keys are
 * checked against the real type, so a renamed member breaks compilation.
 */
export function fake<T>(
  members: Partial<Record<keyof NoInfer<T>, unknown>> = {},
): T {
  return members as T;
}
