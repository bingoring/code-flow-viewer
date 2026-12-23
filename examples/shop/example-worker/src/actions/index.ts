// Example only: read, never run.
import { handlePaymentRequested, handleRefundRequested } from './payment';
import { handleSettlementRequested } from './settlement';

export const actions = { paymentRequested: handlePaymentRequested, refundRequested: handleRefundRequested, settlementRequested: handleSettlementRequested };
