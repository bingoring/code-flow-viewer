// Invented code for the external trigger flow. Not part of examples/shop yet.
export const SETTLE = `// Example only: read, never run.
import { orders } from '../db/orders';
import { PaymentGateway } from '../gateway';
import { queue } from '../queue/client';

const LIMIT = 500;

/** Runs once a night, started from outside this repo. */
export async function settleDailyPayments(event: { date?: string }): Promise<void> {
  const date = event.date ?? yesterday();
  const paid = await orders.findPaidOn(date, LIMIT);
  if (paid.length === 0) return;

  const gateway = new PaymentGateway();
  let total = 0;
  for (const order of paid) {
    const result = await gateway.capture(order.id, order.amount);
    if (!result.approved) continue;
    total += order.amount;
  }

  await queue.send({ action: 'settlementFinished', date, total });
}

function yesterday(): string {
  const day = new Date();
  day.setDate(day.getDate() - 1);
  return day.toISOString().slice(0, 10);
}
`;
