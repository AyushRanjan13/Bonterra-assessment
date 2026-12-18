import { AppError } from './errors.js';

export const MAX_REQUEST_AMOUNT_CENTS = 100_000_000; // $1,000,000.00

/**
 * Validates a positive USD cent integer within safe operational bounds.
 */
export function assertValidPositiveCents(value: unknown, fieldName = 'amount_cents'): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `${fieldName} must be an integer representing USD cents.`
    );
  }
  if (value <= 0) {
    throw new AppError('VALIDATION_ERROR', `${fieldName} must be greater than 0 cents.`);
  }
  if (value > MAX_REQUEST_AMOUNT_CENTS) {
    throw new AppError(
      'VALIDATION_ERROR',
      `${fieldName} cannot exceed ${MAX_REQUEST_AMOUNT_CENTS} cents (${formatUsd(MAX_REQUEST_AMOUNT_CENTS)}).`
    );
  }
  return value;
}

/**
 * Validates a non-negative integer cent balance.
 */
export function assertNonNegativeCents(value: unknown, fieldName = 'cents'): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `${fieldName} must be a non-negative integer representing USD cents.`
    );
  }
  return value;
}

/**
 * Computes exact available cents for a fund and verifies balance invariants.
 */
export function computeAvailableCents(
  allocatedCents: number,
  committedCents: number,
  paidCents: number
): number {
  assertNonNegativeCents(allocatedCents, 'allocated_cents');
  assertNonNegativeCents(committedCents, 'committed_cents');
  assertNonNegativeCents(paidCents, 'paid_cents');

  const available = allocatedCents - committedCents - paidCents;
  if (!Number.isSafeInteger(available) || available < 0) {
    throw new AppError(
      'INTERNAL_ERROR',
      'Fund balance invariant violated: committed + paid exceeds allocated.'
    );
  }
  return available;
}

/**
 * Formats integer USD cents using pure integer arithmetic (no floating-point division).
 */
export function formatUsd(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new AppError('VALIDATION_ERROR', `Invalid integer cent value: ${String(cents)}`);
  }
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const wholeDollars = Math.trunc(abs / 100);
  const remainderCents = abs % 100;
  const formattedDollars = String(wholeDollars).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${formattedDollars}.${String(remainderCents).padStart(2, '0')}`;
}
