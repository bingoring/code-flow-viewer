// Example only: read, never run.
import { queue } from '../queue/client';

export class OrderService {
  async pay(orderId: string): Promise<void> {
    await queue.send({ action: 'paymentRequested', orderId, amount: 1000 });
  }

  async cancel(orderId: string): Promise<void> {
    await queue.send({ action: 'refundRequested', orderId, amount: 1000 });
  }
}

export const orderService = new OrderService();
