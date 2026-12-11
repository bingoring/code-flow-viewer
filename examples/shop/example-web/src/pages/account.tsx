// Example only: read, never run.
export async function renewSubscription(): Promise<boolean> {
  const res = await fetch('/subscriptions/renew', { method: 'POST' });
  return res.ok;
}

export default function AccountPage() {
  return (
    <main>
      <h1>Account</h1>
      <button onClick={() => renewSubscription()}>Renew subscription</button>
    </main>
  );
}
