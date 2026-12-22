// Example only: read, never run.
import { recordsOf, savePayout } from './ledger';
import { payoutOf } from './payout';

export async function settleDay(day: string): Promise<void> {
  const records = await recordsOf(day);
  if (records.length === 0) return;
  await savePayout(day, payoutOf(records));
}
