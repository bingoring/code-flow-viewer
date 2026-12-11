// Example only: read, never run.
import type { QueueMessage } from './messages';

export const queue = {
  async send(message: QueueMessage): Promise<void> {
    await fetch('https://queue.example.com/send', { method: 'POST', body: JSON.stringify(message) });
  },
};
