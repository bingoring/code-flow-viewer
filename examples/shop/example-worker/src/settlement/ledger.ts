// Example only: read, never run.
export type LedgerRecord = { type: 'payment' | 'refund'; orderId: string; amount: number };

export async function recordsOf(day: string): Promise<LedgerRecord[]> {
  const res = await fetch(`https://ledger.example.com/records?day=${day}`);
  return (await res.json()) as LedgerRecord[];
}

export async function savePayout(day: string, amount: number): Promise<void> {
  await fetch('https://ledger.example.com/payouts', { method: 'POST', body: JSON.stringify({ day, amount }) });
}
