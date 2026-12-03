import { CanActivate, ExecutionContext, SetMetadata, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { TokenService } from '../../application/ports';
import { UserService } from '../../application/user-service';
import { DomainError } from '../../domain/errors';
import { Permission } from '../../domain/permissions';

const PUBLIC_KEY = 'isPublic';
const PERMISSIONS_KEY = 'requiredPermissions';

export interface AuthContext {
  tenantId: string;
  userId: string;
}

type AuthedRequest = Request & { auth?: AuthContext };

/** Marks a route as reachable without a bearer token (login, register, health...). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

/** `@Auth()` injects the verified tenant + user of the current request. */
export const Auth = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext => {
  const request = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!request.auth) throw new DomainError('UNAUTHENTICATED', 'Not authenticated');
  return request.auth;
});

/**
 * Global guard, deny-by-default: every route needs a valid bearer token unless it is `@Public()`.
 * Permissions are read from the database on each request, so revoking a role takes effect immediately.
 */
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly users: UserService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const header = request.headers.authorization ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      throw new DomainError('UNAUTHENTICATED', 'Missing bearer token');
    }
    const claims = this.tokens.verifyAccessToken(token);
    request.auth = { tenantId: claims.tenantId, userId: claims.userId };

    const required = this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, targets) ?? [];
    // always checked (even with no required permission): a deactivated user's token stops working at once
    await this.users.assertAllowed(request.auth, required);
    return true;
  }
}
