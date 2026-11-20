# Payments (Stripe and Razorpay)

AppForge can ask for a payment for any record, such as an invoice, an order or a booking. It creates a **Stripe Checkout** page or a **Razorpay Payment Link** for the record's amount. The payer opens the link and pays on the provider's own page, so card and UPI details never touch AppForge. The record is marked paid when the provider confirms the payment.

## 1. Server settings (admin)

Put these in `config/local.json` or the service's environment file. Never put them in source code or in an app.

| Setting | What it is |
|---|---|
| `STRIPE_SECRET_KEY` | Stripe secret key. Use `sk_test_…` for testing. |
| `STRIPE_WEBHOOK_SECRET` | The signing secret (`whsec_…`) of the webhook endpoint you add in Stripe. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Razorpay API key. Use `rzp_test_…` for testing. |
| `RAZORPAY_WEBHOOK_SECRET` | The secret you type when adding the webhook in Razorpay. |
| `PAYMENTS_ALLOW_LIVE` | `true` to allow **live** keys (`sk_live_…`, `rzp_live_…`). Without it, live keys are refused, so a test setup can't take real money by mistake. |
| `STRIPE_API_BASE`, `RAZORPAY_API_BASE` | For tests only: send API calls to a mock server. |

You can set up one provider or both. Build → Payments shows which are set up and whether they are in test or live mode. It also shows the webhook address to register.

### Register the webhook

AppForge must be reachable from the internet over HTTPS for this. See `DEPLOYMENT.md`.

- **Stripe:** Dashboard → Developers → Webhooks → Add endpoint.
  - URL: `https://<your AppForge>/api/payments/webhook/stripe`
  - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`
  - Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
- **Razorpay:** Dashboard → Settings → Webhooks → Add new webhook.
  - URL: `https://<your AppForge>/api/payments/webhook/razorpay`
  - Events: `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`
  - Choose a secret and put it in `RAZORPAY_WEBHOOK_SECRET`.

## 2. App settings (builders): Build → Payments

Add a payment setting for a form:

- **Form**: for example *Invoices*.
- **Provider**: Stripe or Razorpay.
- **Amount from**: a number, decimal, currency or formula field.
- **Currency**: a 3-letter code. It defaults to the app's region currency.
- **Payment status into** (optional): a dropdown, radio or text field.
  - When a link is made, it is set to the choice that best matches "Awaiting payment", "Pending" or "Due".
  - When the payment is confirmed, it is set to "Paid" (or the closest choice).
- **Payment link into** (optional): a URL or text field that receives the payment page address. You can show it in the customer portal or email it.
- **What the payer sees**: a description with `{{Field}}` placeholders, for example `Invoice {{Number}}`.

When the payment is confirmed, the form's **"edit" workflows run**, for example to email a receipt. The people who asked for the payment, and the record's creator, get a notification.

## 3. Asking for a payment

- **On a record:** the **💳 Payment link** button makes the link (or shows the existing unpaid one) to copy and send.
- **From a workflow:** the action **Create a payment link** runs after the record is saved and stores the link in the record.

## How it is kept safe

- Only a **signed webhook** marks a payment as paid; the payer's browser returning to `/pay/done` changes nothing.
  - Stripe signatures are checked with the 5-minute replay window.
  - Razorpay signatures are HMAC-SHA256.
- The paid amount and currency must match what was asked. A different amount is recorded as `mismatch` and the record is not marked paid.
- Each webhook event is handled once, and a paid payment never goes back to unpaid.
- While a link is unpaid it is reused, so one record never gets duplicate checkouts. A paid record can't be charged again.
- Keys stay on the server and are never sent to browsers. Provider calls go through AppForge's guarded HTTP client.
- People can only make links for records they can see. Link creation is rate-limited and recorded in the audit log (`payment.link`, `payment.paid`).
- **Make the payment status field read-only for users** in Build → Permissions. It's an ordinary field, so anyone who can edit the record could otherwise change it by hand. The Payments list always shows the provider's real status.

## What was tested

`tests/payments.test.js` (6 tests) and `tests/paymentsui.test.js` (2 headless-browser tests) run against local mock Stripe and Razorpay APIs:

- requests in the providers' formats, in minor units, with Basic or Bearer authentication and idempotency keys
- the signatures exactly as the providers compute them
- refusals: wrong secret, unsigned, replayed or old events, wrong amount, duplicate events, and an expiry after payment
- workflows after payment, notifications, the audit log, access checks, provider errors, live-key protection and no secrets in responses

**Not tested against the real Stripe or Razorpay services**, because that needs your own test-mode accounts and keys. With test keys set as above, the same flow works with Stripe's test cards (for example 4242 4242 4242 4242) and Razorpay's test mode.
