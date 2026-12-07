/** Fields the e2e specs read from API responses (supertest types them as any). */
export interface ApiBody {
  id: string;
  sub: string;
  email: string;
  error: string;
  access_token: string;
  refresh_token: string;
  public_id: string;
  processing_status: string;
  publication_status: string;
  part_size_bytes: number;
  total_parts: number;
  size_bytes: number;
  duration_seconds: number;
  thumbnail_url: string | null;
  url: string;
  method: string;
  expires_at: string;
}

export const bodyOf = (res: { body: unknown }): ApiBody => res.body as ApiBody;
