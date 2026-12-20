/** Error envelope produced by the global exception filters. */
export interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
}

/** Types a supertest response body (supertest declares it as `any`). */
export function bodyOf<T>(res: { body: unknown }): T {
  return res.body as T;
}
