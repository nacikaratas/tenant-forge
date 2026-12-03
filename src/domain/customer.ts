export const CUSTOMER_STATUSES = ['active', 'blocked', 'archived'] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

export interface Customer {
  id: string;
  name: string;
  email: string | null;
  taxNo: string | null;
  creditLimit: string;
  status: CustomerStatus;
  attributes: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}
