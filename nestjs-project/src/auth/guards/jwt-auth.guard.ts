import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { BEARER_PREFIX } from '../auth.constants';
import { JwtPayload } from '../auth.types';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

type GuardedRequest = { headers: Record<string, string>; user?: unknown };

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest<GuardedRequest>();

    if (isPublic) {
      // Optional authentication: public routes identify the caller when a
      // valid token is sent (e.g. the owner of a non-ready video), but never
      // reject the request because of a missing or invalid token.
      const payload = await this.verifyBearer(request);
      if (payload) request.user = payload;
      return true;
    }

    const payload = await this.verifyBearer(request);
    if (!payload) {
      throw new UnauthorizedException();
    }
    request.user = payload;
    return true;
  }

  private async verifyBearer(
    request: GuardedRequest,
  ): Promise<JwtPayload | null> {
    const authHeader = request.headers?.authorization;
    if (!authHeader || !authHeader.startsWith(BEARER_PREFIX)) {
      return null;
    }
    const token = authHeader.slice(BEARER_PREFIX.length);
    try {
      return await this.jwtService.verifyAsync<JwtPayload>(token);
    } catch {
      return null;
    }
  }
}
