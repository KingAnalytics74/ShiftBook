/*
 * config.js — settings for your Shiftbuck deployment.
 *
 * Leave supabaseUrl and supabaseAnonKey empty to run in DEMO MODE: sign-in codes are shown
 * on screen and data stays in this browser. Fill them in to use real accounts and cloud sync.
 * Both values are in Supabase → Project Settings → API. The anon key is safe to publish:
 * row-level security in supabase/schema.sql stops anyone reading another person's data.
 */
window.SHIFTBOOK_CONFIG = {
  supabaseUrl: "https://dfejgtomnabnpychtpcs.supabase.co",          // e.g. "https://abcdefgh.supabase.co" (a custom Supabase domain also needs adding to connect-src in index.html)
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRmZWpndG9tbmFibnB5Y2h0cGNzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMzODEyMjUsImV4cCI6MjEwODk1NzIyNX0.bdhCQTRFPuntcFyYpHXnDpGs-szqNs5tzFUCqowDyfQ", // the "anon public" key (safe to publish)
  signIn: {
    phone: false,           // code by text message (needs an SMS provider such as Twilio set up in Supabase)
    email: true,            // code by email
    password: true,         // email and password (Supabase → Authentication → Providers → Email, on by default)
    google: true,           // "Continue with Google": the button appears by itself once Google is on in Supabase → Authentication → Providers
    apple: false            // turn on after adding Apple in Supabase → Authentication → Providers
  },
  // Google's "Web client" ID (Google Cloud → Google Auth Platform → Clients), the same one pasted into Supabase →
  // Authentication → Providers → Google. With it filled in, Google's own button signs people in on shiftbuck.com,
  // so Google shows "shiftbuck.com" instead of the Supabase address. Leave it empty to use the old redirect.
  // shiftbuck.com must be listed under that client's "Authorised JavaScript origins". The ID is safe to publish.
  googleClientId: "428650943675-h477jnm09rcueeernr4uekgp4057cq0t.apps.googleusercontent.com",
  // Shown on the 2-step verification screen under "Lost your phone, or no code?", for people locked out of their
  // account. Leave it empty and the screen just says to contact WesByte Systems.
  supportEmail: "",
  defaultCountryCode: "+44", // used when someone types a UK number like 07700 900123
  // Community: false shows "Coming soon" (with messages to the Shiftbuck team still working). Set to true to open
  // posts, spaces and messages between carers.
  communityOpen: false,
  // Support Shiftbuck, paid inside the app: Paystack's public key (Paystack → Settings → API Keys & Webhooks,
  // "pk_test_..." or "pk_live_..."; safe to publish). People tap an amount, then pay in Paystack's checkout over the page.
  // No secret key is needed for tips. See docs/support-payments.md.
  paystackPublicKey: "pk_test_42dbe5aa730fda54d0ba5d6dbc98cba24953f908",
  // A pk_test_ key never shows on shiftbuck.com itself, only on preview deployments and localhost, so test payments
  // can't reach real people.
  // Must be turned on in the Paystack account. NGN for now: on 2026-12-21 Paystack refused USD ("Currency not supported
  // by merchant"). Once USD is on, switch to "USD" with amounts like [3, 5, 10, 20].
  supportCurrency: "NGN",
  supportAmounts: [1000, 2000, 5000, 10000], // in supportCurrency, shown as buttons; "Other" takes $1 to $100 (₦500 to ₦100,000)
  // Paystack needs an email for every payment and sends the receipt there. Someone signed in with a phone number has
  // none, so this one is used instead.
  supportEmailFallback: "tips@shiftbuck.com",
  // Or, without the key above, a payment page to send people to (for example a Paystack Payment Page,
  // https://paystack.shop/pay/...). With neither, the support card and the prompts stay hidden.
  supportUrl: ""
};
