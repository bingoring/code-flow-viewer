// Example only: read, never run.
import { handlePaymentRequested, handleRefundRequested } from './payment';

export const actions = { paymentRequested: handlePaymentRequested, refundRequested: handleRefundRequested };
