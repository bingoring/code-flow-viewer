// Example only: read, never run.
export type QueueMessage = {
  action: 'paymentRequested' | 'refundRequested';
  orderId: string;
  amount: number;
};
