import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthService } from '../../application/auth-service';
import { AuditService, CustomerService } from '../../application/customer-service';
import { RoleService } from '../../application/role-service';
import { UserService } from '../../application/user-service';
import { PERMISSIONS } from '../../domain/permissions';
import { Auth, AuthContext, Public, RequirePermissions } from './auth';
import {
  asOfQuery,
  auditQuery,
  createCustomerSchema,
  createRoleSchema,
  createUserSchema,
  listCustomersQuery,
  loginSchema,
  refreshSchema,
  registerSchema,
  setPermissionsSchema,
  updateCustomerSchema,
  updateUserSchema,
  uuidParam,
} from './schemas';
import { ZodPipe } from './zod.pipe';

const ID = new ZodPipe(uuidParam);
type Input<T extends z.ZodTypeAny> = z.infer<T>;

@ApiTags('Auth')
@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly users: UserService,
  ) {}

  @Public()
  @Post('auth/register')
  @ApiOperation({ summary: 'Create a tenant with default roles and its first admin user' })
  register(@Body(new ZodPipe(registerSchema)) body: Input<typeof registerSchema>) {
    return this.auth.register(body);
  }

  @Public()
  @Post('auth/login')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Exchange tenant slug + e-mail + password for an access/refresh token pair',
  })
  login(@Body(new ZodPipe(loginSchema)) body: Input<typeof loginSchema>) {
    return this.auth.login(body);
  }

  @Public()
  @Post('auth/refresh')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Rotate a refresh token',
    description:
      'The old token is single-use. Presenting it again revokes the entire token family.',
  })
  refresh(@Body(new ZodPipe(refreshSchema)) body: Input<typeof refreshSchema>) {
    return this.auth.refresh(body.refreshToken);
  }

  @Public()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Body(new ZodPipe(refreshSchema)) body: Input<typeof refreshSchema>): Promise<void> {
    await this.auth.logout(body.refreshToken);
  }

  @ApiBearerAuth()
  @Get('me')
  @ApiOperation({ summary: 'Current user, tenant and effective permissions' })
  me(@Auth() ctx: AuthContext) {
    return this.users.me(ctx);
  }
}

@ApiTags('Users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UserService) {}

  @Get()
  @RequirePermissions('users:read')
  list(@Auth() ctx: AuthContext) {
    return this.users.list(ctx);
  }

  @Post()
  @RequirePermissions('users:write')
  create(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(createUserSchema)) body: Input<typeof createUserSchema>,
  ) {
    return this.users.create(ctx, body);
  }

  @Patch(':id')
  @RequirePermissions('users:write')
  update(
    @Auth() ctx: AuthContext,
    @Param('id', ID) id: string,
    @Body(new ZodPipe(updateUserSchema)) body: Input<typeof updateUserSchema>,
  ) {
    return this.users.update(ctx, id, body);
  }
}

@ApiTags('Roles & permissions')
@ApiBearerAuth()
@Controller()
export class RolesController {
  constructor(private readonly roles: RoleService) {}

  @Get('permissions')
  @RequirePermissions('roles:read')
  @ApiOperation({ summary: 'The permission catalog' })
  catalog() {
    return PERMISSIONS;
  }

  @Get('roles')
  @RequirePermissions('roles:read')
  list(@Auth() ctx: AuthContext) {
    return this.roles.list(ctx);
  }

  @Get('roles/matrix')
  @RequirePermissions('roles:read')
  @ApiOperation({ summary: 'Permission matrix: every role against every permission' })
  matrix(@Auth() ctx: AuthContext) {
    return this.roles.matrix(ctx);
  }

  @Post('roles')
  @RequirePermissions('roles:write')
  create(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(createRoleSchema)) body: Input<typeof createRoleSchema>,
  ) {
    return this.roles.create(ctx, body);
  }

  @Put('roles/:id/permissions')
  @RequirePermissions('roles:write')
  setPermissions(
    @Auth() ctx: AuthContext,
    @Param('id', ID) id: string,
    @Body(new ZodPipe(setPermissionsSchema)) body: Input<typeof setPermissionsSchema>,
  ) {
    return this.roles.setPermissions(ctx, id, body.permissions);
  }

  @Delete('roles/:id')
  @HttpCode(204)
  @RequirePermissions('roles:write')
  async remove(@Auth() ctx: AuthContext, @Param('id', ID) id: string): Promise<void> {
    await this.roles.delete(ctx, id);
  }
}

@ApiTags('Customers')
@ApiBearerAuth()
@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomerService) {}

  @Get()
  @RequirePermissions('customers:read')
  list(
    @Auth() ctx: AuthContext,
    @Query(new ZodPipe(listCustomersQuery)) q: Input<typeof listCustomersQuery>,
  ) {
    return this.customers.list(ctx, { search: q.q, limit: q.limit, offset: q.offset });
  }

  @Post()
  @RequirePermissions('customers:write')
  create(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(createCustomerSchema)) body: Input<typeof createCustomerSchema>,
  ) {
    return this.customers.create(ctx, body);
  }

  @Get(':id')
  @RequirePermissions('customers:read')
  get(@Auth() ctx: AuthContext, @Param('id', ID) id: string) {
    return this.customers.get(ctx, id);
  }

  @Patch(':id')
  @RequirePermissions('customers:write')
  update(
    @Auth() ctx: AuthContext,
    @Param('id', ID) id: string,
    @Body(new ZodPipe(updateCustomerSchema)) body: Input<typeof updateCustomerSchema>,
  ) {
    return this.customers.update(ctx, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('customers:delete')
  async remove(@Auth() ctx: AuthContext, @Param('id', ID) id: string): Promise<void> {
    await this.customers.delete(ctx, id);
  }

  @Get(':id/history')
  @RequirePermissions('customers:history')
  @ApiOperation({ summary: 'Every version of the record with the period it was current' })
  history(@Auth() ctx: AuthContext, @Param('id', ID) id: string) {
    return this.customers.history(ctx, id);
  }

  @Get(':id/as-of')
  @RequirePermissions('customers:history')
  @ApiOperation({
    summary: 'Time travel: the record as it was at a given instant',
    description: 'e.g. `?at=2026-12-01T09:00:00Z`. Works for deleted records too.',
  })
  asOf(
    @Auth() ctx: AuthContext,
    @Param('id', ID) id: string,
    @Query(new ZodPipe(asOfQuery)) q: Input<typeof asOfQuery>,
  ) {
    return this.customers.asOf(ctx, id, q.at);
  }
}

@ApiTags('Audit')
@ApiBearerAuth()
@Controller('audit-log')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermissions('audit:read')
  @ApiOperation({ summary: 'Trigger-written audit trail (newest first, cursor pagination)' })
  list(@Auth() ctx: AuthContext, @Query(new ZodPipe(auditQuery)) q: Input<typeof auditQuery>) {
    return this.audit.list(ctx, {
      tableName: q.table,
      recordId: q.recordId,
      from: q.from,
      to: q.to,
      limit: q.limit,
      cursor: q.cursor,
    });
  }
}

@ApiTags('Health')
@Controller('health')
export class HealthController {
  @Public()
  @Get()
  health() {
    return { status: 'ok' };
  }
}
