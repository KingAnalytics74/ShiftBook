# Security

Shiftbuck holds care workers' pay, shifts and private messages. This page covers how it's protected, what the owner has to switch on, and how to report a problem.

## Reporting a problem

If you think you've found a security problem, **don't open a public GitHub issue**. Message the Shiftbuck team in the app (Settings → Message the Shiftbuck team), or contact WesByte Systems. Say what you found and how to repeat it. Please don't access or change other people's data while checking.

## What's built in

**People's data**
- Every database table has row-level security. Each person's documents can only be read or changed by them (`user_id = auth.uid()`), and a check stops a row being saved outside `data/users/<their id>/`.
- Community, message and team tables can't be read directly. Everything goes through views that never show user ids, and through functions that check who is asking. Moderator tools check `community_is_moderator()`.
- Posts always go out under the poster's own community profile, so nobody can post as another carer.
- Each document is capped at 256 KB, so one account can't fill the database.
- Likes show only a count and whether you liked a post, never who did. The likes table can't be read directly.
- Rate limits: 300 likes an hour, 20 posts an hour, 30 private messages an hour, 10 new conversations a day, 20 messages to the team an hour.

**Sign-in**
- Passwords are stored by Supabase Auth as a hash, never as typed. They must be at least 8 characters and not an obvious one. Reset links expire after an hour.
- "Forgot your password?" gives the same answer whether or not an account exists.
- **2-step verification** (Settings → Security): anyone can add an authenticator app such as Google Authenticator, Microsoft Authenticator or 1Password. After that, every new sign-in asks for its 6-digit code before the app opens, including Google sign-in and password-reset links. Turning it off needs a current code.
  - It's enforced in the database, not just the screens. `public.mfa_ok()` in `supabase/schema.sql` is true for a session that passed the code (`aal2`) or for someone who hasn't turned 2-step on. A restrictive policy on `documents`, and checks in the message, post, moderator and delete-account functions, refuse everyone else. So a stolen password gets nothing, even by calling the API directly.
  - A device stays verified for as long as it stays signed in (7 days), so people aren't asked on every visit.

**In the browser**
- **Content Security Policy** (in each page's `<head>`): only this site's own scripts can run, and the app can only connect to Supabase. Any injected script is blocked.
- **Third-party code**: fonts and the Supabase library are served from this site. The only outside scripts are Google Analytics and Microsoft Clarity, both loaded only after cookie consent (`app/src/analytics.js`). Analytics gets page visits only, with ad features off and private codes stripped from addresses. Clarity records taps and scrolling with all on-screen text masked (`data-clarity-mask` on `<body>`), so recordings never show pay, payslips, messages or anything typed; its ad use is off. In the Clarity dashboard, keep **Settings → Masking** on **Strict**. No ads or other trackers.
- **Clickjacking guard** (`app/src/guard.js`): the app stays hidden if another site puts it inside a frame.
- **On Vercel** (`vercel.json`): the same Content Security Policy is also sent as a header, with `frame-ancestors 'none'`, plus HTTPS-only (HSTS), `X-Frame-Options: DENY`, `nosniff`, and a Permissions-Policy that turns off camera, microphone and location. If the policy in `app/index.html` changes, change it in `vercel.json` too.
- **Referrer policy**: other sites are only told the site (shiftbuck.com), never which page someone came from. In the app this is `strict-origin-when-cross-origin`, because Google's sign-in button checks the site it's on.
- **Google sign-in** (when `googleClientId` is set in `app/src/config.js`): Google's button loads from `accounts.google.com/gsi/`, the only outside frame the policy allows. Google hands back a signed token with a one-time nonce, and Supabase checks both before signing the person in.
- **Support payments** (when `stripePublishableKey` is set in `app/src/config.js`): Stripe.js loads from `js.stripe.com` only when someone opens the support sheet, and the policy allows its frames (`js.stripe.com`, `hooks.stripe.com`) and `api.stripe.com`. The `payment` permission is allowed for this site and `js.stripe.com` only, so Apple Pay and Google Pay work. Card details stay inside Stripe's frames. The secret key lives only in Vercel as `STRIPE_SECRET_KEY`, used by `api/support-intent.js`, which takes nothing from the browser but the amount and checks it (£1 to £100, GBP, card only).
- Everything people type is escaped before it's shown on a page. Timesheet CSVs neutralise cells starting with `=`, `+`, `-` or `@`, so they can't run as formulas in Excel.

## What the owner must switch on

These are settings in Supabase, GitHub and the domain, and can't be done in code. Do them before real carers sign up.

**Supabase → Authentication**
- [ ] **Providers → Email:** keep **Confirm email** on. Set the minimum password length to 8. On a paid plan, turn on **leaked password protection**.
- [ ] **Rate Limits:** keep the defaults or lower them, for example 30 codes or emails an hour.
- [ ] **URL Configuration:** set *Site URL* to the live address and list only your own addresses under *Redirect URLs*.
- [ ] **Multi-factor authentication:** turn on TOTP, and make sure everyone in `community_moderators` uses it. Moderators can read reported messages.
- [ ] **Bot and abuse protection:** turn on CAPTCHA (Cloudflare Turnstile or hCaptcha) once sign-ups start. The app will then need the CAPTCHA widget and its address added to the Content Security Policy.

**Supabase → Project**
- [ ] Run `supabase/schema.sql`, then **Advisors → Security** and fix anything it lists.
- [ ] Keep the `service_role` key secret. It's never needed in the app. Only the founder or a named lead holds the live project login, with two-step sign-in on that account.
- [ ] Turn on daily backups (paid plan) or export the database regularly.

**GitHub**
- [ ] **Settings → Pages:** tick **Enforce HTTPS**.
- [ ] Turn on two-step sign-in for everyone with write access.
- [ ] **Settings → Branches:** protect the default branch so changes need a reviewed pull request (see CONTRIBUTING.md).
- [ ] **Settings → Code security:** turn on secret scanning and Dependabot alerts.

**Web address**
Shiftbuck lives at `https://shiftbuck.com` on Vercel, so it has its own browser storage, separate from any other site. The old `kinganalytics74.github.io` address only forwards to it. Keep two-step sign-in on the Vercel account and the domain account: whoever controls them controls where shiftbuck.com points. Supabase's *Site URL* and *Redirect URLs* must list only shiftbuck.com addresses.

## Demo mode

With `app/src/config.js` empty, there are no real accounts. Data stays in the browser on that device, unencrypted, and anyone using the same browser can see it. Don't use demo mode for real carers' data.

## Changing these protections

- A new outside service (analytics, CAPTCHA, a custom Supabase domain) must be added to the Content Security Policy in `app/index.html`, the privacy notice, and this page.
- Database changes need founder and Data Analyst sign-off (see CONTRIBUTING.md). Keep row-level security on for every table, and run the schema twice to check it re-runs cleanly.

## 2-step verification: owner steps

1. **Turn it on in the database.** Run `supabase/schema.sql` again in Supabase → SQL Editor. It is safe to run over the existing database: it only adds `mfa_ok()` and the new checks.
2. **Check that Supabase allows it.** In Supabase → Authentication → Multi-Factor, **TOTP (App Authenticator)** must be enabled. It's on by default.
3. **Optional: set a contact email.** Put an address in `supportEmail` in `app/src/config.js`. It shows on the sign-in code screen under "Lost your phone, or no code?".

### Someone has lost their phone

Supabase can't send backup codes. So:

1. Check it's really them, for example with a reply from the email address on their account.
2. In Supabase → SQL Editor, find their user id:

   ```sql
   select id from auth.users where email = 'their@email';
   ```

3. Remove their authenticator:

   ```sql
   delete from auth.mfa_factors where user_id = '<that id>';
   ```

They can then sign in as usual and turn 2-step verification on again with their new phone.

