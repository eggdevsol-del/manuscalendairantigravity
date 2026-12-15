# Tattoi Flow: foundation contract

Everything a screen author needs. Global namespace `TF`. Script order (index.html): rules, data, store, ui, router,
parts, screens, demo. Boot is automatic (`TF.boot()` on DOMContentLoaded). Money is integer cents. Times are epoch
ms in local time. `TF.now()` is the demo clock (ms): never use `Date.now()` for business time.

## 1. Adding a screen or a sheet

```js
TF.screens.register('money', {
  roles: ['artist'],                    // 'artist' and/or 'client'; default both
  render(el, params, ctx) { ... },      // el is the scrolling <section class="tf-screen tf-screen--money">, already empty
  onState(state, el, ctx) { ... },      // optional: patch in place instead of a full re-render
  onLeave(el, ctx) { ... }              // optional
});
TF.sheets.register('quote', {
  title: 'Quote' | (params) => string,  // omit or set bare: true for no title row
  tall: true,                           // optional: full height
  render(el, params, ctx) { ... },      // el is .tf-sheet-body
  onState(state, el, ctx) { ... },      // optional
  onClose(result, params) { ... }       // optional
});
```

`ctx = { name, params, local, state, rerender() }`; a sheet ctx also has `close(result)` and `setTitle(text)`.
`ctx.local` is a plain object that lives as long as the screen or sheet is open: keep drafts and UI state there
(open group, chosen slot, typed text), never in the DOM.

**Re-render rules.** After every store change the router empties `el` and calls `render` again (or `onState` if
you define it), for the current screen and every open registered sheet. It keeps: `scrollTop` of `el`; scroll of
any descendant with `data-keep-scroll="<key>"`; focus and caret of the focused element if it has `data-key="<key>"`
(kit controls take a `key` option for this: give every input, fill bar and slide bar a key). Re-render waits while
a kit control is being dragged (`TF.ui.isBusy()`), so in `onInput` update your live preview nodes directly and call
`TF.store.act` in `onChange` (release). Rings, split bars and `ui.money` animate across re-renders when given a
stable `key`.

**Routes.** Plain hashes: `#home #calendar #money #people #supplies #settings #messages #thread-<clientId>
#artist-page #my-booking #kit`. `#name-rest` resolves to the longest registered screen name, with
`params.id = rest`. A hash that names a registered sheet (`#sitting-<id>`) shows the persona's default screen
with that sheet open (`params.id`). Wrong role or unknown hash redirects to the default: artist `home`; client
`my-booking` once they have a client record, else `artist-page`.

- `TF.router.go(route, params?, { replace }?)`  extra params are kept in memory for that route
- `TF.router.back()`  closes the top sheet, else history back, else default route
- `TF.router.home()`, `TF.router.current() -> { name, params }`, `TF.router.refresh()`, `TF.router.defaultRoute()`
- `TF.sheets.open(name, params) -> ctx` from anywhere (sheets stack); `params.onClose(result)` is honoured
- `TF.sheets.close(name?, result?)`, `closeAll()`, `isOpen(name)`, `top()`

**Opening the shared sheets** (owners must accept these params; all optional unless marked):
- Quote: `TF.sheets.open('quote', { requestId })` or `{ clientId }`, plus `{ day: 'YYYY-MM-DD', start: ms, serviceId }`
- Pay: `TF.sheets.open('pay', { kind: 'deposit', planId })`, `{ kind: 'balance', sittingId }`,
  `{ kind: 'booknow', serviceId, start, dob?, terms? }`, `{ kind: 'offer', offerId }` (Supplies reorders with its own
  slide on the Supplies screen, not through the Pay sheet)
- Sitting: `TF.sheets.open('sitting', { id })`; Move `('move', { id })`; More `('sitting-more', { id })`
- Others registered as stubs: `fill-day { day }`, `client-card { id }`, `product { id }`, `request { photo? }`,
  `pick-time { serviceId }`, `forms { sittingId }`, `aftercare { sittingId }`

Registered screens: `home, calendar, money, people, supplies, settings` (artist), `messages, thread` (both),
`artist-page, my-booking` (client), `kit` (gallery). Top centre of the first 44 px of a screen must stay clear on
narrow windows: the "Demo" pill sits there, centred on the top-bar axis (it hides once the screen is scrolled more than 20 px and is back at the top; on a wide window the panel is beside the phone and the pill and its sheet are not used).
Going Back restores the scroll position of the screen you return to (the calendar places its own).

## 2. State shape (`TF.store.get()`; read only)

```
{ v, seedDay 'YYYY-MM-DD', persona 'jess'|'visitor'|'theo'|'hana', clock { offset, chip }, visitorId, seq,
  artist { id, name, first, business, handle, city, hue, bio, address, plan 'free'|'pro'|'studio', depositPct,
           takingBookings, linkName, wallpaper, noticeHours 72, override (dayKey treated as a working day | null),
           hours[7] (0 = Sunday) { on, type 'tattoo'|'design'|'off', start, end, breakStart, breakEnd } (minutes),
           services[] { id 'flash'|'day'|'half'|'full'|'touch', name, sittings, minutes, priceCents, bookNow, photo, desc },
           portfolio[photoId], hero, reminders { balanceLink, forms, quoteNudge, aftercare } },
  clients[]  { id, name, first, email, phone, hue, photos[], tags[], notes[{ id, text, at }], dob, createdAt, visitor },
  requests[] { id, clientId, createdAt, status 'new'|'quoted'|'booked'|'lapsed'|'declined', idea, size, when,
               styles[], placement, photos[], planId },
  plans[]    { id, clientId, requestId, serviceId, serviceName, status 'pending'|'accepted'|'declined'|'withdrawn'|
               'refunded'|'lapsed', sittings[ids], total, priceCents (per sitting), minutes, depositPct,
               depositCents (bundle), createdAt, sentAt, nudgedAt, lapsesAt, acceptedAt, depositPaymentId, photo,
               source 'quote'|'booknow'|'waitlist'|'lastminute', discountPct, note, offerId },
  sittings[] { id, planId, clientId, index, total, serviceId, serviceName, start, minutes, priceCents, depositCents,
               paidCents, status 'pending'|'confirmed'|'completed'|'cancelled'|'no-show',
               paymentStatus 'pending_deposit'|'deposit_paid'|'fully_paid', photo, arrivedAt, finishedAt,
               forms { signedAt, answers[5 bool], flags[text], photoOk, nudgedAt, remindedAt },
               request { amountCents, sentAt, seenAt, paidAt } | null, cash, linkSentAt,
               cancel { at, mode 'refund'|'keep'|'released', refundCents, reason } | null, movedFrom },
  payments[] { id, at, clientId, planId, sittingIds[], type 'deposit'|'balance'|'refund', method 'wallet'|'card'|'cash',
               tier, baseCents, clientFeeCents, clientTotalCents, artistFeeCents, netCents, payoutAt, refundedAt,
               refundOf, label }   // refunds are negative rows
  threads[]  { id 't-<clientId>', clientId, unreadArtist, unreadClient, blocked, reportedAt, reportReason,
               messages[{ id, at, from 'artist'|'client'|'system', kind, text, ...ref }] },
             // kind: 'text' | 'pill' (system line) | 'request' {requestId} | 'proposal' {planId} |
             //       'payreq' {sittingId} | 'move' {moveId} | 'offer' {offerId}
  waitlist[] { id, clientId, serviceId, note, joinedAt, status 'waiting'|'offered' },
  offers[]   { id, kind 'waitlist'|'lastminute', start, minutes, entries[{ clientId, serviceId, minutes, priceCents,
               depositCents, waitlistId? }], status 'open'|'taken'|'withdrawn'|'expired', sentAt, takenBy, planId,
               discountPct, fullPriceCents? },
  moves[]    { id, sittingId, clientId, from, to, at, status 'pending'|'agreed'|'declined'|'closed' },
  supplies   { supplier { id, name, city }, products[{ id, name, category, shape 'bottle'|'box'|'tub'|'roll',
               tint 'ink'|'grey'|'accent'|'pale'|'green', options[{ id, label, priceCents }] }],
               usual[{ productId, optionId, qty }], orders[{ id, at, lines[], subtotalCents, shippingCents, feeCents,
               totalCents, supplier }] (newest first), coverHours, lastOrderAt },
  checklist { stepId: true }, ui { free bag, see ui.set },
  story { hanaSittingId, kenjiSittingId, theoPlanId, inesPlanId, fillDayKey, fillSittingId } }
```

Sample world (relative to today, written as of 8:40 am): clients `hana kenji theo rory sofia callum ines` (photo
sets) plus `mia jack priya liam zoe noah ava ben olivia ethan grace lucy sam`. Requests `r-rory r-sofia r-callum`
are new; `r-theo`, `r-ines` are quoted (pending plans); waitlist `w1 olivia`, `w2 ethan`, `w3 ben`. Ava owes
A$112.50 from a finished touch-up. The fill day is `story.fillDayKey` (two working days ahead, 6 h 30 m free).
Persisted in localStorage (`tattoi-flow-v3`), rebuilt when the real date changes.

## 3. Store

- `TF.store.act(name, payload) -> { ok: true, ...result, undo? }` or `{ ok: false, error, ... }`. Never throws on
  bad input; `error` is ready to show. Actions marked U return `undo()` (restores all business data; pass it
  to `ui.undoPill` or let `ui.slideBar({ undo })` do it).
- `TF.store.subscribe(fn(state, info)) -> unsubscribe` (screens do not need it: the router re-renders you).
- `TF.store.flush()` runs pending scripted jobs now. `TF.store.reset()`. `TF.store.PERSONAS / CLOCKS / WALLS`.
- Scripted life (real-time delays): message reply 2 s; balance request "seen" 3 s; a nudged non-persona client
  signs forms after 5 s; a waitlist offer is taken by its first entry after 8 s unless a persona client (hana, theo,
  the visitor) is among those offered; a last-minute offer is taken after 10 s. Clock-driven: quote reminder at
  24 h, lapse at 48 h, forms reminder inside 24 h, balance link at 8:00 am on the day, offers expire at their start.

| Action | Payload | Result / notes |
|---|---|---|
| `demo.persona` | `{ persona }` | closes sheets, goes to that persona's default route |
| `demo.clock` | `{ chip: 'before'|'chair'|'over'|'tomorrow' }` | 'chair' and 'over' also mark Hana arrived; 'before' clears it |
| `demo.reset` / `demo.check` | `{}` / `{ id }` | fresh sample data (wallpaper kept) / tick a checklist step |
| `ui.set` | `{ key, value }` | persisted UI preference in `state.ui` |
| `request.send` | `{ name, email, dob 'YYYY-MM-DD' or {d,m,y}, idea, terms, phone?, size?, when?, styles?, placement?, photos? }` | `{ requestId, clientId }`; creates the visitor's client; errors carry `errors{}` |
| `quote.send` U | `{ requestId or clientId, serviceId, starts[ms], priceCents?, minutes?, depositPct?, total?, note?, confirmOutOfHours? }` | `{ planId }`; replaces a quote already pending for the same request (its dates count as free); out of hours returns `{ ok:false, needsConfirm:true, error:'Ends 2 h after you close at 6:00 pm' }`: resend with `confirmOutOfHours: true` |
| `quote.withdraw` U / `quote.nudge` / `quote.decline` | `{ planId }` | decline is the client's "Not for me" |
| `pay.deposit` | `{ planId, method? }` | `{ payment, paymentId, sittingId }` |
| `pay.balance` | `{ sittingId, method? }` | `{ payment }`; allowed once confirmed (link goes out the morning of) or completed |
| `book.now` | `{ serviceId, start, method?, name?, email?, dob?, terms? }` | `{ planId, sittingId, payment }`; service must have `bookNow`; refused under 18 when a date of birth is known |
| `payment.refund` U | `{ paymentId }` | `{ refundCents }` incl. booking fee; a deposit refund cancels its open sittings |
| `forms.sign` | `{ sittingId, answers[5 bool], consent: true, signature: true, photoOk? }` or `{ sittingId, nothingChanged: true }` | `{ flags }` |
| `forms.nudge` | `{ sittingId }` | |
| `sitting.arrive` U | `{ sittingId }` | only on the day |
| `sitting.adjust` U | `{ sittingId, priceCents? , addMinutes? }` | `{ remainingCents }` |
| `sitting.cash` U | `{ sittingId }` | remaining balance paid in cash, no fees |
| `sitting.finish` U | `{ sittingId, amountCents? }` | `{ remainingCents }`; posts the balance request |
| `sitting.seen` / `sitting.resend` U | `{ sittingId }` | resend keeps its Needs-you row for 90 s as "Sent just now" |
| `sitting.move` U | `{ sittingId, start, confirmOutOfHours? }` | `{ from, to }` |
| `move.ask` | `{ sittingId, start }` | client; refused inside 72 h with the reason |
| `move.withdraw` | `{ moveId, silent? }` | client takes a request back; `silent` (the Undo straight after asking) leaves no trace in the thread |
| `move.answer` U | `{ moveId, agree }` | |
| `sitting.cancel` U | `{ sittingId, mode: 'refund'|'keep', reason?, all? }` | `{ refundCents, keptCents, freed[{ start, minutes }] }` |
| `sitting.noshow` U | `{ sittingId }` | only after the start time; `{ keptCents, freed }` |
| `waitlist.join` / `waitlist.leave` | `{ serviceId?, note?, clientId? }` / `{ clientId? }` | default client is the persona |
| `offer.waitlist` U | `{ start, entries?: [{ waitlistId, priceCents? }] }` | `{ offerId, count, skipped }`; default everyone waiting |
| `offer.lastminute` U | `{ start, serviceId?, discountPct? (5-40, default 15) }` | `{ offerId, count, priceCents }` |
| `offer.take` | `{ offerId, clientId?, method? }` | first payer wins; `{ planId, sittingId, payment }`; a quote still pending for the same service is withdrawn |
| `offer.move` U | `{ offerId, sittingId }` | a client who already holds a date takes the earlier time as a move: deposit carries over, nothing is paid; `{ from, to }` |
| `offer.withdraw` U | `{ offerId }` | |
| `client.add` U | `{ name }` | `{ clientId }` |
| `client.tag` / `client.note` / `client.noteRemove` U | `{ clientId, tag, on? }` / `{ clientId, text }` / `{ clientId, noteId }` | |
| `settings.plan` U | `{ plan }` | Free forces deposit 25% |
| `settings.depositPct` | `{ pct }` | refused on Free |
| `settings.hours` | `{ day 0-6, patch: { start?, end?, type?, breakStart?, breakEnd? } }` | 15-minute steps |
| `settings.hoursCycle` / `settings.hoursCopy` U | `{ day }` | Tattooing, Design day, Off / copy to all working days |
| `settings.service` | `{ serviceId, patch: { name?, minutes?, priceCents?, sittings?, bookNow? } }` | |
| `settings.reminder` | `{ key, on? }` | |
| `settings.wallpaper` | `{ wallpaper }` | re-themes at once |
| `settings.booking` | `{ takingBookings?, linkName?, bio? }` | |
| `supplies.qty` / `supplies.add` U / `supplies.remove` U | `{ productId, optionId, qty }` (add: `replace?`) | usual order, qty 0-12 |
| `supplies.reorder` U | `{}` | `{ orderId, totalCents }` |
| `message.send` | `{ threadId or clientId, text, reply?: false }` | sender is the persona's role |
| `thread.read` | `{ threadId, side? }` | returns `unchanged` when nothing to clear (no re-render) |
| `thread.report` / `thread.block` | `{ threadId, reason }` / `{ threadId, on? }` | |

Checklist step ids ticked by actions: `request quote deposit arrive finish balance fill move pro depositSplit
reorder forms wallpaper`.

## 4. Selectors (`TF.sel`)

Lookups: `client(id) plan(id) sitting(id) service(id) request(id) payment(id) offer(id) move(id) product(id)
thread(clientId) threadById(id) me()` (persona's client or null) `role() persona() isPersonaClient(id) today()
remaining(sitting) holds(sitting)`.

- Sittings: `sittingsOn(date, includeGone?) sittingsBetween(from, to) sittingsOf(clientId) planSittings(planId)
  nextSitting(clientId)`
- Money of things: `sittingMoney(s|id) -> { priceCents, depositCents, paidCents, remainingCents, feeCents,
  payTotalCents, artistFeeCents, netCents, paymentStatus, paidProgress }`;
  `planMoney(planId) -> { sittings, priceCents, totalCents, pct, depositCents, feeCents, payTodayCents,
  artistFeeCents, receiveCents, balanceCents, balancePayment, depositPayment, paid }`;
  `quotePreview({ serviceId, sittings?, priceCents?, depositPct? })` -> rules.quoteMoney plus `payTodayCents,
  feeCents, receiveCents, locked, service`; `cancelPreview(sittingId, all) -> { count, refundCents, keepCents }`;
  `chase(planId) -> [{ id, label, at, done }]` with `.dueText`; `tracker(sittingId) -> { amountCents, sentAt,
  seenAt, paidAt, step 0-3, cash }`
- Home: `whoNext() -> { kind 'chair'|'due'|'soon'|'later'|'free', figure, caption, sitting, client }`;
  `rings() -> { chair, booked, needs }` each `{ progress, label, title, ... }`; `inChair()`; `collectToday()`;
  `needsYou() -> [{ id, kind 'move'|'forms'|'flag'|'unpaid'|'late', tone, title, detail, clientId, sittingId,
  action { label, act, payload } or { label, open (sheet), params }, second? }]`;
  `postcards() -> [{ request, client, lapsed, photo, service }]`
- Calendar: `day(date) -> { date, dayKey, open, hours, type, sittings, bookedMinutes, workMinutes, progress, cents,
  fill, isToday, offers }`; `fillDay(date) -> { freeMinutes, worthCents, show, blocks[{ startMin, endMin, minutes,
  start, worthCents }] }`; `freeBlocks(date)`; `freeSlots({ minutes, limit, perDay, days, step, from, excludeId })
  -> [{ start, minutes, dayKey }]`; `daySlots(date, minutes, step?, excludeId?) -> [ms]`; `nextOpening(serviceId?)`;
  `autoRhythm(first, count, minutes) -> { rhythm, starts, adjusted }`; `outOfHours(start, minutes)`;
  `waitlist() -> [{ entry, client, service, priceCents, depositCents, payTodayCents, minutes }]`;
  `lastMinuteAudience(start?)` (leaves out anyone already offered that time); `openOffers()`; `offersFor(clientId)`; `offerEntry(offerId, clientId)`
- Booked money, one rule everywhere: `bookedAhead() -> { cents, from, to }` = confirmed sittings with something left to
  pay, net of the plan fee, this week and the 8 after it. `rings().booked`, `moneyFacts().bookedAheadCents` and
  `weekMoney().bookedCents` all use it.
- Money: `weekMoney(when?) -> { start, end, offset, label, netCents, grossCents, artistFeeCents, payments,
  bookedCents, pendingCents, landsAt, landsCents, isCurrent, isFuture }`; `river()` -> 17 weeks (offset -8..8)
  `{ offset, start, earnedCents, bookedCents, pendingCents, isCurrent, label }`; `moneyFacts() -> { readyCents,
  nextPayoutAt, nextPayoutCents, collectCents, bookedAheadCents, monthTakingsCents, plan, planCosts }`;
  `toCollect()`; `recentPayments(n)`
- People: `people() -> { thisWeek, thisMonth, later, dueBack, other, bookedCount }` of
  `clientSummary(id) -> { client, spendCents, next, last, project { planId, name, done, total, progress, photo,
  unfinished }, pendingPlan, sittings, thread, waitlist, request, untilProgress, reason? }`
- Supplies: `supplies() -> { supplier, lines[{ productId, optionId, name, option, priceCents, qty, product }],
  totals, categories[{ name, products }], reorder { dueAt, days, bookedHours14 }, orders[{ order, status }],
  figure, caption }`; `orderStatus(order) -> { step, label, steps }`
- Messages: `threads(side?) -> [{ thread, client, last, lastText, unread, next }]`; `messageText(m)`;
  `unreadCount(side?)`
- Client side: `clientStage(clientId?) -> { stage 'none'|'sent'|'quote'|'lapsed'|'booked'|'today'|'owing'|'healing'|
  'done', figure, caption, timeline 0-3, action { kind 'payDeposit'|'signForms'|'payBalance'|'aftercare', label,
  planId|sittingId } | null, rings { paid, forms, healing, aftercare }, client, plan, sitting, request, offers,
  pendingMove }`; `formsStatus(sittingId)`; `moveAsk(sittingId) -> { ok, why, slots }`;
  `artistPage() -> { artist, fromCents, depositPct, nextOpening, bookNow, facts[4] }`
- Demo: `checklist()`, `clock()`

## 5. Rules (`TF.rules`, pure; tests in tests/rules.check.js)

Fees `clientFee(c) artistFee(c, plan) payment(c, plan, method)`; deposits `depositPct(plan, chosen)
depositLocked(plan) deposit(price, pct) quoteMoney({ priceCents, sittings, plan, depositPct })`; plans
`planCosts(takings) PLANS CROSSOVER_CENTS`; text `money(c)` "A$1,234.50", `moneyShort(c)` "A$800", `fmtDate`
"Thu 14 Jan", `fmtDateLong fmtDay(d, now) fmtTime` "10:00 am" (also accepts minutes), `fmtDateTime fmtDayTime
fmtRange(start, minutes) fmtDuration(min) fmtAgo(then, now) fmtIn(then, now) plural(n, one, many?)`; dates
`dayKey fromKey startOfDay addDays at(date, minutes) minutesOf sameDay dayDiff weekStart`; time
`hoursFor slotFits freeBlocks freeMinutes workMinutes daySlots freeSlots rhythmStarts checkStarts autoRhythm
outOfHours` (take a ctx from `TF.sel.ctx()`); `hourlyRate fillWorth fillDay`; people `age isAdult validEmail
validateRequest(r, now) -> { ok, errors, hint } serviceForSize`; `aftercare(completedAt, now)`;
`canAskToMove payoutDate supplyTotals(lines) reorderDue`. Lists: `SIZES WHEN STYLES PLACEMENTS TAGS MEDICAL
CONSENT AFTERCARE RHYTHM_LABEL`.

Break rule: a sitting that fits before the break stays on one side of it; a longer one may run through it but
may not start or end inside it.

## 6. Photos (`TF.data`)

`TF.data.PHOTOS[id] = { id, src, w, h, kind 'tattoo'|'process'|'flash', shows (alt text), use[], pos }`,
`photo(id)`, `src(id)`, `HERO` (rory-1), `PROCESS` (hana-4), `FLASH` (theo-4), `PORTFOLIO[9]`,
`SAMPLE_PICKER[12]` (the request sheet's picker). None of the 30 photos is a portrait: faces are always orbs.

## 7. Kit (`TF.ui`): builders return DOM nodes

`h('tag.class', attrs?, ...kids)` (attrs: class, text, style object, dataset, onclick etc., ref; buttons get
type=button), `clear(el)`, `icon(name, size?)` (names in `ui.ICONS`; decorative, put words on the control).

| Builder | Options | Markup |
|---|---|---|
| `figure(text or node, caption, { small })` | | `h1.tf-figure` + `p.tf-figure-cap` |
| `money(cents, { key, short })` | rolls from the last value drawn with `key`; `.setMoney(c)` | `span.tf-num` |
| `numberRoll(el, to, format?)` | | |
| `card(...kids)` | | `div.tf-card` (`--tight --flush --strong`; a `button.tf-card` is tappable) |
| `ring({ value 0-1, size, label, sub, second, tone, child, key, title })` | `.setValue(v, second)` | `div.tf-ring` |
| `avatar(person, { size, ring: n or { value, second, tone, label } })` | person = `{ name, hue }` | `span.tf-avatar` |
| `splitBar({ parts[{ value, tone 'accent'|'paid'|'white'|'dim'|'hatch', label, amount }], key, height, legend })` | `.setParts([..])` | `div.tf-split` |
| `fillBar({ value, min, max, step, label, format, onInput, onChange, disabled, disabledText, slim, split, steps, ticks[{ value, label }], key })` | `.value`, `.setValue(v)`; arrows, Page Up/Down, Home, End. The value follows a sideways drag of more than 8 px by the distance dragged; a plain tap does nothing. `steps: true` adds 44 px minus and plus buttons (returns `div.tf-fill-wrap`). Disabled is one look everywhere: grey fill and a lock | `div.tf-fill[role=slider]` |
| `slideBar({ label, doneLabel, onConfirm, undo, toast, after(res), danger, disabled, hint, key })` | `onConfirm` returns a store result; `{ ok:false, error }` resets and toasts; `undo: 'text'` shows the Undo pill when the result has `undo`; `after` runs ~0.5 s later (close the sheet there). Confirms at 75% of travel or on a flick; a shorter slide nudges and says "Slide all the way across"; a tap only nudges. A label that starts "Slide to" has those words dimmed. Its Undo pill stays 8 s | `div.tf-slide` |
| `button(label, { kind 'primary'|'white'|'quiet', big, small, block, icon, onClick, disabled, key })` | | `button.tf-btn` |
| `iconButton(icon, label, { onClick, glass, badge, key })` | label is the aria-label | `button.tf-iconbtn` |
| `chip(label, { on, onClick, icon, sub, fact, tone, key })` | no onClick = quiet fact chip | `.tf-chip` |
| `chips({ options[value or { value, label, sub, disabled }], value or values + multi, onChange, scroll, allowNone, normalise, label, key })` | updates itself | `div.tf-chips` |
| `toggle / check ({ checked, label, onChange, key })` | | `button.tf-switch` / `.tf-check` |
| `stepper({ value, min, max, step, label, format, onChange, key })` | | `div.tf-stepper` |
| `field({ label, hint, counter, tone }, control)`, `input({ key, value, placeholder, type, inputmode, multiline, rows, maxlength, onInput(v), onEnter(v), label })` | | `label.tf-field`, `.tf-input`, `.tf-textarea` |
| `row({ lead, title, sub, trail, chevron, onClick, key })`, `kv(label, value, { total })` | | `.tf-row`, `.tf-kv` |
| `status(tone, text)`, `steps({ labels, current, subs[], fresh, label })` (the one tracker: 20 px nodes, tick when done, halo on `current`), `notif({ title, body, time, enter })` | tone `paid|waiting|attention` | `.tf-status-line`, `.tf-steps`, `.tf-notif` |
| `topBar({ title, back: true or fn, left, right, align })` | | `header.tf-topbar` |
| `photo(id, { ratio, tint, eager, radius })`, `img(id)` | fixed aspect box, lazy | `div.tf-photo` |
| `postcard({ photo, hue, name, sub, tag, tagRight, mini, wide, lapsed, onClick, key })` | | `.tf-postcard` |
| `sittingBlock({ sitting, client?, height?, sub?, onClick })` (the calendar uses this kit builder; there is no `TF.parts.sittingBlock`) | 40 px an hour, min 54 | `.tf-block` (`is-pending`, `is-done`); free time: `button.tf-free` |
| `copyButton(label, text)`, `notice(title, text, kids)` | | |
| `toast(text, { tone, ms })`, `undoPill(text, undoFn, { ms, undone })` | one at a time, 5 s (8 s after a slide or a money action); the countdown waits while a finger rests on the pill | `#toasts .tf-toast` |
| `sheet.open({ title, tall, bare, render(body, handle), onClose })` | ad-hoc sheet; `handle.close()` | prefer `TF.sheets.open` |

Shared parts (`TF.parts`, js/core/parts.js and css/parts.css): `proposalPreview({ planId, side, title })` or a draft
`{ name, serviceName, minutes, starts, sittings, money, depositPct, side, title, live, key, stuck }` -> `.tf-prop` card, used
by the Quote sheet and by open quotes in the thread; `nowCard` and `nowCards()` (added by js/screens/sitting.js: Home's list of
cards, so whoever is next today always has Arrived on show, and a paid sitting shrinks to one line).

Toasts: `body.has-toast` is set while a toast or the Undo pill is showing. A plain toast lets taps through; only the
Undo pill takes them. System pills carry `by: 'client'|'artist'|null` (who caused them); the side that caused a pill
is never notified of it. `state.ui` keys in use: `blockedBy:<threadId>`, `reportedBy:<threadId>`,
`report:<threadId>:<side>`, `supSkip`, `mb-own-pill`, `mb-rev`, `flagSeen:<sittingId>` (a yes on the medical form has been opened).

CSS helpers: type `tf-title tf-h tf-sub tf-cap tf-over tf-dim tf-num tf-strike tf-clip tf-clamp`; layout `tf-stack
(--tight) tf-line (--between --top) tf-grow tf-wrap tf-hscroll tf-divider tf-sr tf-section-head` (an overline with its right-hand value, on the gutter); `tf-dot (--paid --waiting
--attention --accent)`; `tf-sheet-foot` (sticky footer inside a sheet for the slide bar); `tf-hint (--good --bad)`.
Tokens (css/tokens.css): `--ink --ink-2 --ink-3 --hair --edge --accent --on-accent --accent-rgb --paid --waiting
--attention --glass --glass-strong --well --sheet-rgb --w1..--w4 --gutter --gap --pad --tap --tap-primary --r-card
--r-inner --r-pill --ease --spring --t-fast --t --t-slow --safe-top --safe-bottom --fs-*`. A mini wallpaper
preview is `<div data-wall="ocean" style="position:relative"><div class="tf-wall"><i class="tf-glow g1"></i><i
class="tf-glow g2"></i><div class="tf-wall-scrim"></div></div>...</div>`.

**Contrast.** Use `--ink` or `--ink-2` for text (both at least 4.8:1 on every wallpaper and on glass, measured at
the lightest gradient stop under a light); `--ink-3` only for large or non-essential text; text on `--accent`
uses `--on-accent`; accent shapes sit on `--well`. Status colours are dots or rings with words beside them.

## 8. Screenshots and tests

- `node tests/rules.check.js` (rules, sample world and store flows on six different "todays").
- `tests/shot.sh "<query>" out.png [wide]` or the Puppeteer driver with `url('<query>')`.
- Query (local testing only; starts from fresh data and saves nothing):
  `?shot=<route>&sheet=<name>&params=k:v,k:v&persona=<p>&clock=<chip>&plan=<plan>&wall=<w>&scene=<s,s>&demo`
  - `params` go to the sheet if `sheet` is given, else to the screen. Tokens: `$hana $kenji` (sitting ids)
    `$theoPlan $inesPlan $fillDay $fillSitting $today`; numbers and true/false are converted.
  - `scene`: `arrived finished paid requested quoted booked theopaid offered filled moveasked pro lapsed ordered`.
  - Examples: `?shot=home&scene=finished`, `?shot=home&sheet=quote&params=requestId:r-rory`,
    `?shot=my-booking&persona=theo&sheet=pay&params=kind:deposit,planId:$theoPlan`, `?shot=kit&wall=dawn`.
- `#kit` shows every component on the live wallpaper.
