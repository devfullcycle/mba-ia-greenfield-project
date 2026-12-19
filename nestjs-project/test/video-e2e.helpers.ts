import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { ApiErrorEnvelope } from '../src/common/openapi/api-error-envelope.dto';
import { MailService } from '../src/mail/mail.service';
import {
  CreateVideoResponseDto,
  UploadStatusDto,
} from '../src/videos/dto/upload-plan.dto';

/** Union of the JSON shapes the video routes answer with (success or error). */
export type VideoApiBody = CreateVideoResponseDto &
  UploadStatusDto &
  ApiErrorEnvelope;

/** Types supertest's `any` body for the video routes. */
export function body(res: { body: unknown }): VideoApiBody {
  return res.body as VideoApiBody;
}

/** Registers, confirms (capturing the e-mailed token) and logs a user in. */
export async function registerConfirmAndLogin(
  app: INestApplication<App>,
  email: string,
  password = 'password123',
): Promise<string> {
  let token = '';
  jest
    .spyOn(app.get(MailService), 'sendConfirmationEmail')
    .mockImplementationOnce((_email, _name, confirmationToken) => {
      token = confirmationToken;
      return Promise.resolve();
    });
  await request(app.getHttpServer())
    .post('/auth/register')
    .send({ email, password })
    .expect(201);
  await request(app.getHttpServer())
    .get('/auth/confirm-email')
    .query({ token });
  const res = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ email, password })
    .expect(200);
  return (res.body as { access_token: string }).access_token;
}
