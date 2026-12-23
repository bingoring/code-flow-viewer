// Example only: read, never run.
import type { LedgerRecord } from './ledger';

const FEE_RATE = 0.03;

export function payoutOf(records: LedgerRecord[]): number {
  const sales = records.reduce((sum, record) => sum + record.amount, 0);
  return Math.round(sales * (1 - FEE_RATE));
}
