import { DomainError } from './errors';

export const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 128;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Minimal, NIST-style policy: length first, plus at least one letter and one digit. */
export function assertStrongPassword(password: string): void {
  const problems: string[] = [];
  if (password.length < MIN_PASSWORD_LENGTH) {
    problems.push(`must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    problems.push(`must be at most ${MAX_PASSWORD_LENGTH} characters`);
  }
  if (!/[A-Za-z]/.test(password)) problems.push('must contain a letter');
  if (!/\d/.test(password)) problems.push('must contain a digit');
  if (problems.length > 0) {
    throw new DomainError('VALIDATION', `Weak password: ${problems.join(', ')}`, { problems });
  }
}

export function normaliseEmail(email: string): string {
  const normalised = email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(normalised)) {
    throw new DomainError('VALIDATION', `Invalid e-mail address: ${email}`);
  }
  return normalised;
}

export function assertValidSlug(slug: string): void {
  if (!SLUG_PATTERN.test(slug)) {
    throw new DomainError(
      'VALIDATION',
      'Tenant slug must be 3-40 chars of lowercase letters, digits and dashes, not starting or ending with a dash',
    );
  }
}
