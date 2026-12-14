# Board access use cases

Progress uses passkeys only — there are no passwords. The board at `/board` is open to read; the owner edits freely and everyone else edits by donating.

| Use case | What happens |
| --- | --- |
| Read the board | Open `/board` (or **Open editor** on the landing page). The board loads for everyone without signing in. |
| Owner edits | The first passkey account created on the deployment is the board owner. Sign in with a passkey on **My Ideas**, then open the board to create, edit, delete, and reorder items — no donation needed. |
| Donate to edit | A visitor without the owner session who tries to edit is offered a Stripe donation. One donation unlocks one edit: the change is queued, paid for through Stripe Checkout, and applied automatically by a webhook once the payment succeeds. |
| Read-only visitors | Visitors who do not edit simply read the board; no sign-in or donation is required to view it. |

Passkey sessions apply to one browser and deployment origin. An expired session or a different device requires signing in again.

API clients authenticate owner writes with the owner's passkey session cookie. Donation edits go through `POST /api/edits` (queue) and `POST /api/checkout` (Stripe Checkout Session); the Stripe webhook applies the queued edit on payment. API writes require an `Origin` matching the deployment origin. Reads are open.

## Configuring donations

Donation-to-edit is inert until Stripe is configured. Set these Worker secrets:

```sh
npx wrangler secret put STRIPE_SECRET_KEY --name taskflow
npx wrangler secret put STRIPE_WEBHOOK_SECRET --name taskflow
```

Point the Stripe webhook at `https://<your-host>/my-ideas/stripe/webhook` for `checkout.session.completed` events. Optionally set `STRIPE_PRICE_ID` (an existing Price) or `STRIPE_DONATION_AMOUNT` (cents, default `500`) for the donation amount. Without these secrets, owner-only editing still works and the donation path reports that Stripe is not configured.

## Passkey access for My Ideas

Open **My Ideas** to browse the open ideas list. Anyone can add an idea without signing in; it joins at the bottom. The first passkey account created on the origin owns the board and can edit, delete, and move ideas freely; other accounts and visitors move an idea up by donating (one donation, one move), applied automatically after payment.