import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Response } from 'express';
import { DomainError, DomainErrorCode } from '../../domain/errors';

const STATUS_BY_CODE: Record<DomainErrorCode, number> = {
  VALIDATION: 400,
  UNAUTHENTICATED: 401,
  TOKEN_REUSE_DETECTED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PROTECTED_RESOURCE: 409,
};

const CONFLICT_MESSAGES: Record<string, string> = {
  tenants_slug_key: 'This tenant slug is already taken',
  users_tenant_email_key: 'A user with this e-mail already exists in this tenant',
  roles_tenant_name_key: 'A role with this name already exists in this tenant',
  customers_tenant_tax_no_key: 'A customer with this tax number already exists in this tenant',
};

interface PgError {
  code?: string;
  constraint?: string;
  message?: string;
}

interface Translated {
  status: number;
  body: { code: string; message: unknown; details: unknown };
}

/** Central error handling: one JSON error shape, domain + PostgreSQL errors mapped to statuses. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, body } = this.translate(exception);
    if (status >= 500) this.logger.error(exception instanceof Error ? exception.stack : exception);
    response.status(status).json({ error: body });
  }

  private translate(exception: unknown): Translated {
    if (exception instanceof DomainError) {
      return {
        status: STATUS_BY_CODE[exception.code],
        body: { code: exception.code, message: exception.message, details: exception.details },
      };
    }
    if (exception instanceof HttpException) {
      const payload = exception.getResponse();
      const object =
        typeof payload === 'string' ? { message: payload } : (payload as Record<string, unknown>);
      return {
        status: exception.getStatus(),
        body: {
          code: (object.code as string) ?? exception.name,
          message: object.message,
          details: object.details,
        },
      };
    }
    const pg = exception as PgError;
    switch (pg?.code) {
      case '23505':
        return this.pg(
          409,
          'CONFLICT',
          CONFLICT_MESSAGES[pg.constraint ?? ''] ?? `Unique constraint violated: ${pg.constraint}`,
        );
      case '23503':
        return this.pg(422, 'REFERENCE_VIOLATION', `Foreign key violated: ${pg.constraint}`);
      case '23514':
        return this.pg(422, 'CONSTRAINT_VIOLATION', `Check constraint violated: ${pg.constraint}`);
      case '42501': // row-level security WITH CHECK failure / missing privilege
        return this.pg(403, 'TENANT_BOUNDARY', 'Operation outside the tenant boundary was blocked');
      default:
        return this.pg(500, 'INTERNAL', 'Internal server error');
    }
  }

  private pg(status: number, code: string, message: string): Translated {
    return { status, body: { code, message, details: undefined } };
  }
}
