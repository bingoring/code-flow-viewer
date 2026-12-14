// Example only: read, never run.
import { actions } from './actions';
import type { QueueMessage } from './queue/messages';

export async function handleMessage(message: QueueMessage): Promise<void> {
  const handler = actions[message.action];
  await handler(message);
}
