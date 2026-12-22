// Example only: read, never run.
export type QueueMessage = {
  action: 'paymentRequested' | 'refundRequested' | 'settlementRequested';
  orderId: string;
  amount: number;
  day?: string;
};
