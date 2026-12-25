# Before release

Steps done by hand. `pnpm deploy:check` reads the server's settings and database columns. It never calls Stripe or OneSignal, so it cannot confirm steps 2, 3 or 4.

## 1. Database

Run `pnpm deploy:migrate-practice` against the intended database before deploying the server, then `pnpm deploy:check`.

## 2. Stripe webhook events

Two events are new in this release. Add them to the live webhook endpoint, and to the test one:

- [ ] `charge.dispute.funds_withdrawn`: Stripe took the disputed money.
- [ ] `charge.dispute.funds_reinstated`: Stripe gave the money back.

Without the second, an artist may not get their money back when Stripe returns it after a dispute has closed.

The full list is `REQUIRED_WEBHOOK_EVENTS` in `server/services/stripe.ts`. Check the endpoint has them all:

- `checkout.session.completed`, `checkout.session.expired`
- `payment_intent.succeeded`
- `customer.subscription.updated`, `customer.subscription.deleted`
- `account.updated`
- `payout.created`, `payout.updated`, `payout.reconciliation_completed`, `payout.paid`, `payout.failed`
- `charge.refunded`
- `charge.dispute.created`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`

`account.updated` and the payout events come from artists' own accounts, so they need an endpoint that listens to connected accounts.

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
