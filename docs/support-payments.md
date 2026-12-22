# Turning on "Support Shiftbuck" payments

People pay inside the app. They tap an amount ($3, $5, $10, $20 or their own), then **Pay**, and Paystack's checkout opens over the page. They pay by card there, and it closes when they're done.

Tips use only Paystack's **public** key. Nothing goes in Vercel, and there's no server code for them.

## What you need

- Access to WesByte Systems' Paystack account (Developer is enough).
- About 10 minutes.

## 1. Check which currencies the account can take

The app charges in US dollars, because most people using it are in the UK and Paystack can't charge in pounds. UK cards pay in dollars fine; their bank converts to pounds.

1. In the Paystack dashboard, look for the currency switcher next to the balance, and under **Settings → Preferences** for the currencies the account accepts.
2. If USD isn't there, the account owner asks Paystack support to turn on USD payments. Nigerian accounts usually need a dollar (domiciliary) bank account for the payouts.
3. Until USD is on, either set `supportCurrency: "NGN"` in `app/src/config.js` to test in naira, or try a test payment: if USD is off, Paystack's checkout says "Currency not supported by merchant". On 2026-12-21 that is what it said, so the app is set to NGN for now.

## 2. The keys

Find them in **Settings → API Keys & Webhooks**.

| Key | Looks like | Where it goes | Safe to publish? |
|---|---|---|---|
| Public key | `pk_test_...` / `pk_live_...` | `paystackPublicKey` in `app/src/config.js` | Yes |
| Secret key | `sk_test_...` / `sk_live_...` | Not used for tips. Later, Vercel only as `PAYSTACK_SECRET_KEY` | **Never.** Not in code, not in chat |

## 3. Test

The test key is in `config.js` now, so no real money moves. A `pk_test_` key only switches tips on for preview deployments and localhost, never on shiftbuck.com itself, so this is safe to merge.

To let a tester try it on the live site, send them `https://shiftbuck.com/app/?testpay=1`. That turns test payments on for that browser tab only (`?testpay=0` turns them off). The payment sheet then says the payment is fake and that support payments are still being built, and lists Paystack's test card. Test mode never shows the end-of-period prompt on shiftbuck.com, only the Support Shiftbuck buttons.

1. Open the support sheet: on a laptop at least 1100px wide, use **Support Shiftbuck** in the side menu. On narrower screens, use **Settings → Support Shiftbuck**.
2. Pick an amount and tap **Pay**.
3. Use Paystack's test card `4084 0840 8408 4081`, CVV `408`, any future expiry date.
4. The sheet should come back with "Thank you for the ₦2,000", and the payment shows under **Transactions** in the dashboard, in test mode.

## 4. Go live

1. The account must be activated (business documents approved by Paystack).
2. Put the `pk_live_...` key in `paystackPublicKey` in `app/src/config.js`.
3. Merge the change.

The amount buttons are set by `supportAmounts` and the currency by `supportCurrency`, in the same file.

## Costs

Paystack takes a percentage of each payment, higher for international cards (most UK cards). Check the current rates at <https://paystack.com/pricing> for the account's country before setting the smallest amount.

## Words to use

WesByte Systems isn't a charity. So the app says "support" and "payment", not "donation", and Gift Aid doesn't apply. Keep any new wording the same way.

## Where the code is

- `app/src/support-pay.js`: the amount buttons and opening Paystack's checkout.
- `app/src/app.js`, section "support Shiftbuck": when the prompt shows and what it says.
- `vercel.json` and the `<meta>` policy in `app/index.html`: they allow Paystack's script and checkout frame, and the `payment` permission.
