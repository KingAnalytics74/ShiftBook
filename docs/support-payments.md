# Turning on "Support Shiftbuck" payments

People pay inside the app. They tap an amount (£2, £3, £5, £10 or their own), then Apple Pay or Google Pay, and confirm in their phone's own payment sheet. The page never changes. If the device has neither wallet, a card form shows in the same place.

Until the two keys below are set, nothing about payments shows in the app.

## What you need

- A Stripe account for WesByte Systems.
- About 20 minutes.

## 1. Create the Stripe account

1. Sign up at <https://dashboard.stripe.com/register> and choose the United Kingdom.
2. Under **Settings → Business**, enter WesByte Systems' details and the bank account for payouts.
3. Under **Settings → Public details**, set:
   - the **statement descriptor** to `SHIFTBUCK`, which is what people see on their bank statement
   - a support email
4. To email a receipt after each payment, go to **Settings → Customer emails** and turn on **Successful payments**. This is optional.

## 2. Allow Apple Pay and Google Pay on shiftbuck.com

1. Go to **Settings → Payment methods** and check that **Cards**, **Apple Pay** and **Google Pay** are on.
2. Go to **Settings → Payment method domains** and add `shiftbuck.com`. Add `www.shiftbuck.com` too if the site answers there.
3. Do this in both **test mode** and **live mode**.

Without this step, Apple Pay won't appear.

## 3. Get the two keys

Find them in **Developers → API keys**.

| Key | Looks like | Where it goes | Safe to publish? |
|---|---|---|---|
| Publishable key | `pk_live_...` | `stripePublishableKey` in `app/src/config.js` | Yes |
| Secret key | `sk_live_...` | Vercel only, as `STRIPE_SECRET_KEY` | **Never.** Not in code, not in chat, not in config.js |

## 4. Put the secret key in Vercel

1. Open Vercel, then **Project → Settings → Environment Variables**.
2. Add `STRIPE_SECRET_KEY`. Give the **Production** environment the `sk_live_...` key, and **Preview** the `sk_test_...` key.
3. Redeploy so the function picks it up.

This key is what lets `api/support-intent.js` start payments. It only accepts amounts from £1 to £100.

## 5. Test before going live

1. On a preview deployment, put the **test** publishable key (`pk_test_...`) in `stripePublishableKey`.
2. Open the support sheet: on a laptop at least 1100px wide, use **Support Shiftbuck** in the side menu. On narrower screens, use **Settings → Support Shiftbuck**.
3. Pay with Stripe's test card `4242 4242 4242 4242`, any future date and any CVC. Test mode accepts this card.
4. To check that card payments needing a bank check work, use `4000 0025 0000 3155`. The bank check appears in a pop-up and the payment finishes in place.
5. The payment should show in **Payments** in the Stripe dashboard, in test mode.

## 6. Go live

1. Put the `pk_live_...` key in `stripePublishableKey` in `app/src/config.js`.
2. Merge the change.

The amount buttons are set by `supportAmounts` in the same file.

## Costs

Stripe charges **1.5% + 20p** for each standard UK card payment, including Apple Pay and Google Pay. There's no monthly fee. A £3 payment leaves about £2.75.

Small amounts lose the most to the fixed 20p. That's why the buttons start at £2.

## Words to use

WesByte Systems isn't a charity. So the app says "support" and "payment", not "donation", and Gift Aid doesn't apply. Keep any new wording the same way.

## Where the code is

- `app/src/support-pay.js`: the amount buttons and the Stripe Express Checkout (Apple Pay and Google Pay). It falls back to Stripe's card form.
- `api/support-intent.js`: the Vercel function that creates each payment with the secret key.
- `app/src/app.js`, section "support Shiftbuck": when the prompt shows and what it says.
- `vercel.json` and the `<meta>` policy in `app/index.html`: they allow Stripe's script and frames, and the `payment` permission.
