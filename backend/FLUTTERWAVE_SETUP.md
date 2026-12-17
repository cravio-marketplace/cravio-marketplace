# Cravio Flutterwave setup

This integration uses Flutterwave hosted checkout. The Flutterwave secret key and webhook hash belong only in the Render backend environment.

## Backend environment

Add these variables to the Render backend service:

- `FLW_SECRET_KEY`: Flutterwave test secret key during testing; replace with the live secret key only after launch approval.
- `FLW_SECRET_HASH`: webhook secret hash configured in the Flutterwave dashboard.
- `CUSTOMER_APP_URL`: customer app origin, normally `https://cravio-main-marketplace.vercel.app`.
- `FLW_BASE_URL`: optional; defaults to `https://api.flutterwave.com/v3`.

Do not add the secret key or webhook hash to Vercel or any `NEXT_PUBLIC_*` variable. Hosted checkout does not require a public key in the customer browser.

## Flutterwave webhook

Configure the V3 webhook URL as:

`https://cravio-marketplace-jwlq.onrender.com/api/payments/flutterwave/webhook`

Use the same webhook secret hash stored in `FLW_SECRET_HASH`. The backend verifies the webhook signature and then independently verifies each transaction with Flutterwave before updating an order.

## Database migration

Review and apply:

`backend/db/migrations/20261217000000_flutterwave_payment_foundation.sql`

Apply it to the shared Supabase project before deploying either application branch. It adds payment attempts, webhook events, refund records, payment expiry fields, and the server-side RPCs used to create, confirm, expire, and refund online orders.

The migration has not been applied by this implementation task.

## Operational behavior

- Cash on Pickup continues through the existing order flow and retains the cash debt cap.
- Flutterwave orders reserve stock at order creation and expire only if still unpaid after 15 minutes.
- A vendor cannot see or accept an online order until the backend verifies payment.
- Paid orders waiting for vendor approval are not subject to the unpaid-payment expiry.
- Gateway fees are recorded separately when Flutterwave returns the actual fee; Cravio does not add a customer surcharge.
- Paid online orders cancelled, rejected, or marked unfulfilled are queued for a full refund. Super admins can also request partial or full refunds from the admin order detail page.
- Refund requests are reconciled against Flutterwave. Ambiguous network failures are not blindly retried, to avoid duplicate refunds.

## Release order

1. Review and apply the database migration.
2. Configure Render environment variables and the Flutterwave webhook.
3. Deploy the backend branch.
4. Deploy the customer app branch.
5. Complete the test-mode checkout, webhook, expiry, vendor visibility, duplicate-payment, and refund tests.
6. Switch to live credentials only after the test cases pass and launch is approved.
