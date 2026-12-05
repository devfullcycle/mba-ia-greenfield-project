/**
 * supertest types `res.body` as `any`; this narrows it to the shape the
 * test expects so assertions stay type-checked (no-unsafe-* lint rules).
 */
export function bodyOf<T>(res: { body: unknown }): T {
  return res.body as T;
}
