// Example only: read, never run.
import { queue } from '../queue/client';

export class SubscriptionService {
  async renew(userId: string): Promise<void> {
    await queue.send({ action: 'paymentRequested', orderId: `sub-${userId}`, amount: 500 });
  }
}

export const subscriptionService = new SubscriptionService();
