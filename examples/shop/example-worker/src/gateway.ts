// Example only: read, never run.
import { parseGatewayResponse } from './gateway-response';

export class PaymentGateway {
  async charge(orderId: string, amount: number): Promise<{ approved: boolean }> {
    const res = await fetch('https://pay.example.com/charge', {
      method: 'POST',
      body: JSON.stringify({ orderId, amount }),
    });
    return parseGatewayResponse(await res.json());
  }
}
