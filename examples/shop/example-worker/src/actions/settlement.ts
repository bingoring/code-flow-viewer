// Example only: read, never run.
import type { QueueMessage } from '../queue/messages';
import { settleDay } from '../settlement/service';

export async function handleSettlementRequested(message: QueueMessage): Promise<void> {
  if (!message.day) throw new Error('settlementRequested without a day');
  await settleDay(message.day);
}
