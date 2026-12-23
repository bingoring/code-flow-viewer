# examples/shop

Test-only example. Nothing here is run; tests copy these folders into temporary git repos and sessions edit them.

1. `example-web` calls `POST /orders/:id/pay` from `submitPayment` and `POST /subscriptions/renew` from `renewSubscription`.
2. `example-api` routes the pay request through the two filters that `app.ts` takes for every route, `requireUser` and `rateLimit` to `OrderService.pay`; `SubscriptionService.renew` is the other sender.
3. Both services send a `paymentRequested` message; `example-api` and `example-worker` keep the same `QueueMessage` type.
4. `example-worker` maps `paymentRequested` to `handlePaymentRequested`, which calls `PaymentGateway.charge` and `parseGatewayResponse`.
5. `parseGatewayResponse` has a bug on purpose: it compares to `'APPROVED'` while the gateway sends `approved`.
6. `example-api` also has `reportsRouter` (aliased as `r`) with a multi-line `GET /reports/daily/:day` and `POST /reports/:id/export`, and `ReportRepo.find` reads the `daily_reports` table.
7. `example-worker` settles a day with `settleDay`, which reads the ledger, takes `payoutOf` and saves the payout. Two things start it, and nothing in these repos does: `runNightlySettlement`, whose comment says that it runs every night, and the `settlementRequested` action, which no code here sends.
8. `payoutOf` has a bug on purpose: it adds the refunds to the sales.
