# Before release

Steps done by hand. `pnpm deploy:check` reads the server's settings and database columns. It never calls Stripe, OneSignal, Resend or Shopify, so it cannot confirm steps 2 to 4 or 7 to 10.

## 1. Database

Run `pnpm install --frozen-lockfile` first, so the installed packages match the lockfile.

This release changes no tables. Run `pnpm deploy:migrate-practice` against the intended database before deploying the server, then `pnpm deploy:check`.

## 2. Stripe webhook events

Stripe needs two webhook destinations. Both go to `https://www.tattoi.app/api/stripe/webhook`, and both must send **Snapshot** payloads, not Thin ones. Each has its own signing secret (`whsec_...`), and the server accepts either. Do this once with live keys and once with test keys.

**A. Your account**: payments, refunds, disputes and plans on Tattoi's own Stripe account. In Stripe, choose events from "Your account".

- [ ] Its signing secret is saved as `STRIPE_WEBHOOK_SECRET`.
- [ ] It sends all of these:
  - `checkout.session.completed`, `checkout.session.expired`
  - `payment_intent.succeeded`
  - `customer.subscription.updated`, `customer.subscription.deleted`
  - `charge.refunded`, `application_fee.refunded`
  - `charge.dispute.created`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`

**B. Connected accounts**: news from artists' and suppliers' own Stripe accounts. In Stripe, choose events from "Connected accounts".

- [ ] Its signing secret is saved as `STRIPE_CONNECT_WEBHOOK_SECRET`. Until it is, every event from this destination is refused with a 400.
- [ ] It sends all of these:
  - `account.updated`
  - `payout.created`, `payout.updated`, `payout.reconciliation_completed`, `payout.paid`, `payout.failed`

Then check both:

- [ ] Each destination shows a 200 for a recent event in Stripe. A 400 means its secret is missing or belongs to the other destination.

New in this release, so an older destination will not have them:

- `application_fee.refunded`: Tattoi's fee went back with a refund. Without it, the fee part of some refunds is missing from the records.
- `charge.dispute.funds_withdrawn`: Stripe took the disputed money.
- `charge.dispute.funds_reinstated`: Stripe gave the money back. Without it, an artist may not get their money back when Stripe returns it after a dispute has closed.

The full list is `REQUIRED_WEBHOOK_EVENTS` in `server/services/stripe.ts`. The ones for destination B are `CONNECT_WEBHOOK_EVENTS`.

## 3. OneSignal

- [ ] `VITE_ONESIGNAL_APP_ID` is set for the web build, the app build and the server.
- [ ] `ONESIGNAL_API_KEY` is set on the server only. It is a secret: never give it a `VITE_` name.
- [ ] The Apple (APNs) and Firebase credentials are saved in OneSignal.
- [ ] A real alert, such as a new message, arrives once on an iPhone and once on an Android phone. The test alert button is not enough: only real alerts carry the key that stops repeats.

## 4. Payments on a phone

Use a store build (`CAPACITOR_SERVER_URL` unset) on a real iPhone and a real Android phone. A simulator, or a shell that loads the website, does not prove this.

With Stripe test keys:

- [ ] Pay a deposit with 4242 4242 4242 4242. The booking shows as paid.
- [ ] Pay with 4000 0000 0000 3220 and approve the bank check. It opens inside the app and the booking shows as paid.
- [ ] Use the same card and fail the check. The message is clear, nothing is charged, and you can try again.
- [ ] Pay with 4000 0084 0000 1629. The check passes, then the card is declined.
- [ ] Close the app fully and open it again. The card form still loads.
- [ ] During a bank check, switch to another app and back.
- [ ] Repeat for Book now, a balance, a payment from chat and a supplier order.
- [ ] As an artist, open Bank & payouts and choose "Set up payouts in your browser". The website opens in the phone's browser, sign-in leads to the payout page, and the app shows the new status when you return.

With live keys (secret and publishable both live, app rebuilt):

- [ ] Make one small real payment on each phone, if you can with a card whose bank asks for approval in its own app. Check for one charge in Stripe and one paid booking, then refund it.

## 5. Website

- [ ] Pay by card in a browser with 4000 0000 0000 3220. The bank check opens and the browser console shows no content security policy errors.

## 6. Screens changed on 26 December 2026, to try on a phone

- [ ] Older pop-up sheets (supply orders, calendar events, add client, checkout): drag one down to close it, and on Android press Back. The page underneath stays open.
- [ ] Settings, Hours: set a day to finish at 11:00 pm, then at midnight. The phone's own time picker opens, and the late times appear on the booking page.
- [ ] Discover: search for an artist, open the map, open an artist, then press Back until you are home.
- [ ] Two web alerts about different conversations both stay in the notification list.
- [ ] Settings, Help: tapping the address opens the phone's email app.
- [ ] A payment request shows as a card in the client's conversation, and paying it alerts the artist once.

## 7. New and changed settings

Set these on the server only. Never give a secret a `VITE_` name. `.env.example` describes each one.

| Setting | What to do |
| --- | --- |
| `STORE_CREDENTIALS_KEY` | Before release. Any private text of 32 characters or more. Keep a safe copy: if it is lost or changed, every supplier must connect Shopify again. Without it, new Shopify connections are refused. |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | See step 2. |
| `SHOPIFY_ORDER_HANDOFF` | Leave off (`false` or blank). Suppliers are emailed supply orders. If you ever turn it on, change the Terms first: they say orders are not sent to Shopify. |
| `SUPPORT_EMAIL` | An address you read. It is shown to people and gets replies to Tattoi's emails. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Alerts in browsers. Keep the pair you already use: a new pair disconnects everyone. |
| `ENABLE_SHOPIFY_IMPORT_SIMULATOR` | Remove it. It no longer does anything. |

## 8. Email, switched on last

- [ ] Verify the sending domain in Resend.
- [ ] Put this release live with email off, then wait at least 20 minutes. The version before it still queued some emails while email was off, and those need time to be closed unsent.
- [ ] Set `APP_URL` to the live address, then `RESEND_API_KEY` and `EMAIL_FROM` together. While either email setting is blank, email is off.
- [ ] Anything queued while email was off is closed as not sent. It never goes out later, so nobody gets old news when you switch email on.
- [ ] Buy one item from a test supplier's store. The supplier gets one alert and one email, and the buyer gets one email.
- [ ] Resend that payment event from Stripe. Nothing more arrives.
- [ ] Mark the order as sent, then refund another one. The buyer gets one email for each.

## 9. Supplier imports and stock

Automated tests use made-up stores and a small test database, so check these on staging with real MySQL:

- [ ] Import a Shopify store and a WooCommerce store by address, once with the code on the homepage and once with the code in a TXT record.
- [ ] Connect a Shopify test store with a Client ID and secret, import it, then disconnect it.
- [ ] Sell an item in that Shopify store. Within about 15 minutes the count in Tattoi goes down. Add stock in Shopify. The count in Tattoi does not go up until the supplier chooses "Use Shopify's count".
- [ ] Run two server copies at once during an import and a paid order. Each job runs once.
- [ ] Try the product search, a product with more than 250 options (it is left out, with a reason) and a file import.

## 10. Owner decisions and checks

- [ ] Ask Shopify in writing whether each supplier making their own Shopify app to connect to Tattoi is allowed under its terms.
- [ ] Have a lawyer review the Terms and Privacy pages, then fill in the business details. Both pages carry a draft note until then.
- [ ] Decide how directory suppliers are paid. Artists pay Tattoi for these orders, and nothing in Tattoi pays the supplier. Look for paid orders whose supplier has not been paid.
- [ ] Check suppliers marked active by the older Stripe webhook: confirm each one can take payments in Stripe.
- [ ] On a real iPhone and a real Android phone, check one alert for a message, a booking and a store order. Tap each one and check the right page opens.
