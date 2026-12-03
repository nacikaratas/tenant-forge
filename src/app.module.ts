import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Kysely } from 'kysely';
import { AuthService } from './application/auth-service';
import { AuditService, CustomerService } from './application/customer-service';
import {
  Clock,
  PasswordHasher,
  TenantDirectory,
  TenantUnitOfWork,
  TokenService,
} from './application/ports';
import { RoleService } from './application/role-service';
import { UserService } from './application/user-service';
import { AppConfig } from './config';
import { Database } from './infrastructure/db/schema';
import { KyselyTenantUnitOfWork } from './infrastructure/db/unit-of-work';
import { JwtTokenService } from './infrastructure/security/jwt-token-service';
import { ScryptPasswordHasher } from './infrastructure/security/scrypt-hasher';
import { AccessGuard } from './interface/http/auth';
import {
  AuditController,
  AuthController,
  CustomersController,
  HealthController,
  RolesController,
  UsersController,
} from './interface/http/controllers';

const UOW = Symbol('UOW');
const DIRECTORY = Symbol('DIRECTORY');
const HASHER = Symbol('HASHER');
const TOKENS = Symbol('TOKENS');
const CLOCK = Symbol('CLOCK');

@Module({})
export class AppModule {
  /** Composition root: the only place where ports are bound to adapters. */
  static register(options: {
    config: AppConfig;
    db: Kysely<Database>;
    hasher?: PasswordHasher;
    clock?: Clock;
  }): DynamicModule {
    const { config, db } = options;
    const uow = new KyselyTenantUnitOfWork(db);
    return {
      module: AppModule,
      controllers: [
        AuthController,
        UsersController,
        RolesController,
        CustomersController,
        AuditController,
        HealthController,
      ],
      providers: [
        { provide: UOW, useValue: uow },
        { provide: DIRECTORY, useValue: uow },
        { provide: HASHER, useValue: options.hasher ?? new ScryptPasswordHasher() },
        {
          provide: TOKENS,
          useValue: new JwtTokenService(config.JWT_SECRET, config.ACCESS_TOKEN_TTL_SECONDS),
        },
        { provide: CLOCK, useValue: options.clock ?? { now: () => new Date() } },
        {
          provide: AuthService,
          inject: [UOW, DIRECTORY, HASHER, TOKENS, CLOCK],
          useFactory: (
            u: TenantUnitOfWork,
            d: TenantDirectory,
            h: PasswordHasher,
            t: TokenService,
            c: Clock,
          ) =>
            new AuthService(u, d, h, t, c, {
              accessTtlSeconds: config.ACCESS_TOKEN_TTL_SECONDS,
              refreshTtlDays: config.REFRESH_TOKEN_TTL_DAYS,
            }),
        },
        {
          provide: UserService,
          inject: [UOW, HASHER],
          useFactory: (u: TenantUnitOfWork, h: PasswordHasher) => new UserService(u, h),
        },
        {
          provide: RoleService,
          inject: [UOW],
          useFactory: (u: TenantUnitOfWork) => new RoleService(u),
        },
        {
          provide: CustomerService,
          inject: [UOW],
          useFactory: (u: TenantUnitOfWork) => new CustomerService(u),
        },
        {
          provide: AuditService,
          inject: [UOW],
          useFactory: (u: TenantUnitOfWork) => new AuditService(u),
        },
        {
          provide: APP_GUARD,
          inject: [Reflector, TOKENS, UserService],
          useFactory: (r: Reflector, t: TokenService, u: UserService) => new AccessGuard(r, t, u),
        },
      ],
    };
  }
}
