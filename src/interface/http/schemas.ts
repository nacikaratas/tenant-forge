import { z } from 'zod';
import { CUSTOMER_STATUSES } from '../../domain/customer';

export const uuidParam = z.string().uuid();

const money = z
  .string()
  .regex(/^\d{1,16}(\.\d{1,4})?$/, 'must be a non-negative decimal with up to 4 digits');

export const registerSchema = z.object({
  tenantName: z.string().trim().min(1).max(120),
  slug: z.string().trim().toLowerCase(),
  email: z.string().trim().max(254),
  password: z.string().max(128),
  displayName: z.string().trim().min(1).max(120),
});

export const loginSchema = z.object({
  tenant: z.string().trim().toLowerCase().min(1),
  email: z.string().trim().max(254),
  password: z.string().max(128),
});

export const refreshSchema = z.object({ refreshToken: z.string().min(1).max(512) });

export const createUserSchema = z.object({
  email: z.string().trim().max(254),
  password: z.string().max(128),
  displayName: z.string().trim().min(1).max(120),
  roleIds: z.array(z.string().uuid()).max(50).default([]),
});

export const updateUserSchema = z
  .object({
    displayName: z.string().trim().min(1).max(120).optional(),
    isActive: z.boolean().optional(),
    roleIds: z.array(z.string().uuid()).max(50).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'at least one field is required');

export const createRoleSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(300).optional(),
  permissions: z.array(z.string()).max(50).default([]),
});

export const setPermissionsSchema = z.object({ permissions: z.array(z.string()).max(50) });

export const createCustomerSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(254).nullish(),
  taxNo: z.string().trim().min(1).max(32).nullish(),
  creditLimit: money.optional(),
  status: z.enum(CUSTOMER_STATUSES).optional(),
  attributes: z.record(z.unknown()).optional(),
});

export const updateCustomerSchema = createCustomerSchema.partial();

export const listCustomersQuery = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const asOfQuery = z.object({ at: z.coerce.date() });

export const auditQuery = z.object({
  table: z.enum(['users', 'roles', 'customers']).optional(),
  recordId: z.string().uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().regex(/^\d+$/).optional(),
});
