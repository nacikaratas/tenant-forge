import { Customer } from '../domain/customer';
import { DomainError } from '../domain/errors';
import {
  AuditEntry,
  AuditQuery,
  CustomerPatch,
  CustomerVersion,
  NewCustomer,
  TenantContext,
  TenantUnitOfWork,
} from './ports';

export class CustomerService {
  constructor(private readonly uow: TenantUnitOfWork) {}

  create(ctx: TenantContext, input: NewCustomer): Promise<Customer> {
    return this.uow.run(ctx, (tx) => tx.customers.create(input));
  }

  list(ctx: TenantContext, query: { search?: string; limit: number; offset: number }) {
    return this.uow.run(ctx, (tx) => tx.customers.list(query));
  }

  async get(ctx: TenantContext, id: string): Promise<Customer> {
    return this.uow.run(ctx, async (tx) => this.found(await tx.customers.findById(id)));
  }

  update(ctx: TenantContext, id: string, patch: CustomerPatch): Promise<Customer> {
    return this.uow.run(ctx, async (tx) => this.found(await tx.customers.update(id, patch)));
  }

  async delete(ctx: TenantContext, id: string): Promise<void> {
    await this.uow.run(ctx, async (tx) => {
      if (!(await tx.customers.delete(id)))
        throw new DomainError('NOT_FOUND', 'Customer not found');
    });
  }

  /** "What did this record look like at `at`?" */
  async asOf(ctx: TenantContext, id: string, at: Date): Promise<Customer> {
    return this.uow.run(ctx, async (tx) => this.found(await tx.customers.asOf(id, at)));
  }

  async history(ctx: TenantContext, id: string): Promise<CustomerVersion[]> {
    return this.uow.run(ctx, async (tx) => {
      const versions = await tx.customers.versions(id);
      if (versions.length === 0) throw new DomainError('NOT_FOUND', 'Customer not found');
      return versions;
    });
  }

  private found(customer: Customer | null): Customer {
    if (!customer) throw new DomainError('NOT_FOUND', 'Customer not found');
    return customer;
  }
}

export class AuditService {
  constructor(private readonly uow: TenantUnitOfWork) {}

  list(
    ctx: TenantContext,
    query: AuditQuery,
  ): Promise<{ items: AuditEntry[]; nextCursor: string | null }> {
    return this.uow.run(ctx, (tx) => tx.audit.list(query));
  }
}
