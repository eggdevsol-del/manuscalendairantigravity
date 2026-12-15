# Tattoi Flow (prototype)

A brand-new, working, phone-sized prototype of Tattoi with sample data. It is self-contained: it does not use
the server, the database or Stripe, and nothing in the real app depends on it.

## Run it

Either:

- open `index.html` in a browser (double-click it), or
- serve the folder and open the address it prints:

```bash
npx serve prototype/tattoi-flow
```

On a wide window the phone sits beside a demo panel. On a phone-sized window, tap the "Demo" pill at the top.

## Test it

The demo panel lets you:

- switch who you are: Jess (artist), a new visitor from Instagram, Theo (has a quote to pay), Hana (in the chair today)
- move the clock to before, during or after a sitting
- follow the "Try this" checklist, which ticks itself off
- start again, which resets the sample data

Both sides share one live state, so a request sent as the visitor appears on Jess's home at once.

## What is real and what is new

Fees, deposits and plan prices follow the real rules (3.4% booking fee with an A$5 minimum; Free plan 2% and a
fixed 25% deposit; Pro A$99; Studio A$499). Nine behaviours are new compared with the app and are listed in the
demo panel under "What is new here".

## For developers

- `CONTRACT.md` documents the state, actions, selectors and component kit.
- `node tests/rules.check.js` runs the rule tests (fees, deposits, free-slot finding, plan maths).
- Plain files, classic script tags, one global `TF`. No build step.
