// Example only: read, never run.
import { settleDay } from '../settlement/service';

/** Runs once a night at 02:00. The schedule is kept on the server, not in this repo. */
export async function runNightlySettlement(day: string = yesterday()): Promise<void> {
  await settleDay(day);
}

function yesterday(): string {
  const date = new Date();
  date.setDate(date.getDate() - 1);
  return date.toISOString().slice(0, 10);
}
