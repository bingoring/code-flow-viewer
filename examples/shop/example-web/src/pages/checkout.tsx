// Example only: read, never run.
import { useState } from 'react';

async function submitPayment(id: string): Promise<boolean> {
  const res = await fetch(`/orders/${id}/pay`, { method: 'POST' });
  return res.ok;
}

export default function CheckoutPage({ orderId }: { orderId: string }) {
  const [paid, setPaid] = useState(false);
  return (
    <main>
      <h1>Checkout</h1>
      <button onClick={async () => setPaid(await submitPayment(orderId))}>Pay now</button>
      {paid && <p>Payment requested</p>}
    </main>
  );
}
