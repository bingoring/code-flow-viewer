// Example only: read, never run.
import { PaymentGateway } from '../gateway';
import type { QueueMessage } from '../queue/messages';

export async function handlePaymentRequested(message: QueueMessage): Promise<void> {
  const result = await new PaymentGateway().charge(message.orderId, message.amount);
  if (!result.approved) throw new Error(`payment declined for ${message.orderId}`);
}

export async function handleRefundRequested(message: QueueMessage): Promise<void> {
  console.log(`refund requested for ${message.orderId}`);
}
