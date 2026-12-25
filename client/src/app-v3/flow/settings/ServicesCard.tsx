import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@shared/support";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  resolveDepositPercentage,
  resolvePaymentTier,
  type PaymentTier,
} from "@shared/fees";
import { cardPaymentsReady, publicServices } from "@shared/publicServices";
import { useArtistSetup } from "@/features/onboarding/ArtistSetupContext";
import { trpc } from "@/lib/trpc";
import { Button, Chips, KV, Stepper, TextField, Toggle } from "../controls";
import { cx } from "../cx";
import { FillBar } from "../FillBar";
import { Money } from "../Figure";
import { formatAud, formatAudShort } from "../money";
import { serviceWords } from "../public/ArtistPage";
import { priceRange } from "../quote/quotePlan";
import { FlowSheet } from "../Sheet";
import { toast } from "../Toast";
import { flushHeld, readableError, useConfirmed } from "../useConfirmed";
import { hoursWords } from "./scheduleEdit";
import {
  SITTINGS_MAX,
  bookNowBlock,
  bookNowPatch,
  bookNowWords,
  lengthMax,
  listProblem,
  patchService,
  readStoredServices,
  serviceProblem,
  serviceQuote,
  serviceView,
  type StoredService,
} from "./servicesEdit";
import { SavedTick, useSavedTick } from "./SavedTick";
import { useSerialSave } from "./useSerialSave";
import "./settings.css";

/** A length step that the saved length sits on: 15 minutes, else 5, else 1. */
const lengthStep = (minutes: number) =>
  minutes % 15 === 0 ? 15 : minutes % 5 === 0 ? 5 : 1;
const sittingsWords = (n: number) => `${n} sitting${n === 1 ? "" : "s"}`;

type Held = { prev: StoredService[]; next: StoredService[]; name: string };

/**
 * Settings: the services. Pick one; its card shows what clients see on the booking page and what a
 * quote for it comes to, by the shared fee rules. Length, price and sittings are bars and a stepper
 * that save on release; name and description save as typing pauses. A new service is added in a
 * small sheet, since it needs a name first; removing one is held for Undo.
 *
 * Prices are stored in dollars (the Quote sheet and the public page read them so). The list is saved
 * whole, one save at a time, and every field of every service the card does not touch goes back as it came.
 */
export function ServicesCard({
  className,
  id,
}: {
  className?: string;
  id?: string;
}) {
  const setup = useArtistSetup();
  const settings = trpc.artistSettings.get.useQuery();
  const plan = trpc.billing.subscriptionStatus.useQuery();
  const utils = trpc.useUtils();
  const upsert = trpc.artistSettings.upsert.useMutation();
  const tick = useSavedTick();
  const titleId = useId();

  const row = settings.data as
    | {
        services?: string | null;
        depositPercentage?: number | null;
        subscriptionTier?: string | null;
        publicOpenings?: number | boolean | null;
        stripeConnectAccountId?: string | null;
        stripeConnectOnboardingComplete?: number | boolean | null;
      }
    | undefined;
  // "Show my next openings" (Booking page card): booking a service now picks one of them
  const openingsOn = !!Number(row?.publicOpenings ?? 0);
  const storedRaw = row?.services ?? null;
  const [list, setList] = useState<StoredService[] | null>(null);
  const listRef = useRef(list);
  listRef.current = list;
  const [unreadable, setUnreadable] = useState(false);
  const [sel, setSel] = useState(0);
  const [live, setLive] = useState<{ minutes?: number; priceCents?: number }>(
    {}
  );
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [priceDraft, setPriceDraft] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const shownRaw = useRef<string | null | undefined>(undefined);

  const restore = () => {
    const read = readStoredServices(storedRawRef.current);
    if (read) setList(read);
    shownRaw.current = storedRawRef.current;
  };
  const storedRawRef = useRef(storedRaw);
  storedRawRef.current = storedRaw;
  const saver = useSerialSave<string>({
    send: value => upsert.mutateAsync({ services: value }),
    onSaved: value => {
      shownRaw.current = value;
      utils.artistSettings.get.setData(undefined, (old: any) =>
        old ? { ...old, services: value } : old
      );
      tick.show();
      void utils.artistSettings.invalidate();
      void utils.feed.invalidate();
      void setup?.onSaved();
    },
    onError: e => {
      toast(readableError(e), { tone: "attention" });
      restore();
      void utils.artistSettings.invalidate();
    },
  });
  const held = useConfirmed<Held>({
    run: () => {
      const now = listRef.current;
      if (now) saver.save(JSON.stringify(now));
    },
    optimistic: ({ prev, next }) => {
      setList(next);
      setSel(s => Math.max(0, Math.min(s, next.length - 1)));
      return () => setList(prev);
    },
    text: ({ name }) => `Removing ${name}`,
    undoneText: ({ name }) => `${name} kept`,
  });
  const heldRef = useRef(held);
  heldRef.current = held;
  useEffect(() => () => heldRef.current.flush(), []);

  useEffect(() => {
    if (!row) return;
    if (storedRaw === shownRaw.current) return;
    if (saver.busy || held.pending) return;
    const read = readStoredServices(storedRaw);
    setUnreadable(!read);
    setList(read ?? []);
    shownRaw.current = storedRaw;
  }, [row, storedRaw, saver.busy, held.pending]);

  const tier: PaymentTier = plan.data
    ? resolvePaymentTier((plan.data as { tier?: string }).tier)
    : resolvePaymentTier(row?.subscriptionTier);
  const pct = resolveDepositPercentage(tier, row?.depositPercentage);

  const send = (next: StoredService[], soon = false) => {
    if (held.state === "held") held.flush();
    setList(next);
    listRef.current = next;
    saver.save(JSON.stringify(next), { soon });
  };
  const patch = (fields: Partial<StoredService>, soon = false) => {
    const now = listRef.current;
    const at = Math.min(sel, (now?.length ?? 1) - 1);
    if (!now || unreadable || !now[at]) return;
    // only what was touched is judged: a saved service may predate a field the check needs
    const problem = serviceProblem({ ...serviceDefaults(now[at]), ...fields });
    if (problem) {
      toast(problem, { tone: "attention" });
      return;
    }
    const next = patchService(now, at, fields);
    const refused = listProblem(storedRawRef.current, next);
    if (refused) {
      toast(refused, { tone: "attention" });
      return;
    }
    send(next, soon);
  };

  const shell = (body: ReactNode) => (
    <div className={cx("tf-root", className)}>
      <section
        id={id}
        className="tf-card tf-set-card tf-set-card--jump"
        aria-labelledby={titleId}
      >
        <header className="tf-set-head">
          <div>
            <h2 className="tf-h" id={titleId}>
              Services
            </h2>
            <p className="tf-sub">
              What you offer, how long it takes and what it costs.
            </p>
          </div>
          <SavedTick on={tick.on} words="Services saved" />
        </header>
        {body}
      </section>
    </div>
  );

  if (!list) {
    return shell(
      settings.isError ? (
        <div className="tf-set-note" role="alert">
          <span className="tf-sub">Your services could not be loaded.</span>
          <Button small onClick={() => void settings.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <p className="tf-sub" role="status">
          Loading your services
        </p>
      )
    );
  }

  const addSheet = (
    <AddServiceSheet
      open={adding}
      onClose={() => setAdding(false)}
      onAdd={async service => {
        if (held.state === "held") held.flush();
        const next = [...(listRef.current ?? []), service];
        await saver.saveAndWait(JSON.stringify(next));
        setList(next);
        listRef.current = next;
        setSel(next.length - 1);
      }}
    />
  );

  if (unreadable) {
    return shell(
      <p className="tf-set-warn" role="alert">
        Your saved services could not be read. Before replacing them, email{" "}
        <a href={SUPPORT_MAILTO}>{SUPPORT_EMAIL}</a>.
      </p>
    );
  }
  if (!list.length) {
    return shell(
      <>
        <p className="tf-sub">
          Add your first service to start creating quotes.
        </p>
        <Button kind="primary" icon="plus" onClick={() => setAdding(true)}>
          Add a service
        </Button>
        {addSheet}
      </>
    );
  }

  const index = Math.min(sel, list.length - 1);
  const stored = list[index];
  const view = serviceView(stored);
  const nowBlock = bookNowBlock(stored, openingsOn, cardPaymentsReady(row));
  const minutes = live.minutes ?? view.minutes;
  const priceCents = live.priceCents ?? view.priceCents;
  const quote = serviceQuote({
    priceCents,
    sittings: view.sittings,
    tier,
    pct,
  });
  const dragging = live.minutes != null || live.priceCents != null;
  const money = (cents: number) => (
    <Money cents={cents} format={formatAud} roll={!dragging} />
  );
  // What the public page will say, read by the same rules the server sends it by (with the bars'
  // live values): only the length and sittings that will really show are promised here.
  const onPage = publicServices([
    {
      ...stored,
      ...(live.minutes != null ? { duration: live.minutes } : {}),
      ...(live.priceCents != null ? { price: live.priceCents / 100 } : {}),
      name: "service",
      showInFunnel: true,
    },
  ])[0];
  const pageWords = serviceWords(onPage);
  const pageShows = [
    onPage.priceCents
      ? (onPage.sittings ?? 1) > 1
        ? "the price a sitting starts from"
        : "the price it starts from"
      : "",
    onPage.durationMinutes ? "the length" : "",
    onPage.sittings ? "the sittings" : "",
  ].filter(Boolean);
  const prices = priceRange(view.priceCents, priceCents);
  const priceMax = Math.max(prices.max, Math.ceil(view.priceCents / 100));
  const nameNow = nameDraft ?? view.name;
  const nameBad = nameDraft != null && !nameDraft.trim();
  const choose = (i: number) => {
    setSel(i);
    setLive({});
    setNameDraft(null);
    setPriceDraft(null);
  };
  const commitPrice = (text: string) => {
    setPriceDraft(null);
    const dollars = Number(text);
    if (text.trim() === "" || !Number.isFinite(dollars) || dollars < 0) {
      toast("Enter a price of A$0 or more", { tone: "attention" });
      return;
    }
    const rounded = Math.round(dollars * 100) / 100;
    if (Math.round(rounded * 100) !== view.priceCents)
      patch({ price: rounded });
  };

  return shell(
    <>
      <div className="tf-set-svc-pick">
        <Chips
          label="Service"
          scroll
          value={index}
          options={list.map((s, i) => ({
            value: i,
            label: serviceView(s).name.trim() || "Untitled service",
          }))}
          onChange={v => v != null && choose(v)}
        />
      </div>
      <div className="tf-set-svc-prev">
        <div className="tf-set-svc-client">
          <div className="tf-over">On your booking page</div>
          {view.shown ? (
            <>
              <b className="tf-set-svc-name">
                {nameNow.trim() || "Untitled service"}
              </b>
              <span className="tf-cap">
                {view.description.trim() ||
                  "No description. Clients see the name only."}
              </span>
              <span className="tf-cap">
                {pageWords.facts
                  ? `${pageWords.trail} · ${pageWords.facts}`
                  : pageWords.trail}
              </span>
            </>
          ) : (
            <span className="tf-cap">Not listed. You can still quote it.</span>
          )}
        </div>
        <div className="tf-set-svc-maths">
          <div className="tf-over">A quote for this</div>
          <KV
            label={
              view.sittings > 1
                ? `Each sitting, ${hoursWords(minutes)}`
                : `One sitting, ${hoursWords(minutes)}`
            }
            value={money(priceCents)}
          />
          {view.sittings > 1 ? (
            <KV
              label={`${view.sittings} sittings in all`}
              value={money(quote.totalCents)}
            />
          ) : null}
          <KV
            label={`Deposit, ${quote.pct}%${view.sittings > 1 ? ` of all ${view.sittings}` : ""}`}
            value={money(quote.depositCents)}
          />
          <KV label={quote.feeLabel} value={money(quote.feeCents)} />
          <KV
            total
            label="Client pays today"
            value={money(quote.payTodayCents)}
          />
          {quote.artistFeeCents > 0 ? (
            <KV
              label={quote.artistFeeLabel}
              value={money(quote.artistFeeCents)}
            />
          ) : null}
          <KV
            label={
              quote.artistFeeCents > 0
                ? "You receive from the deposit, after the fee"
                : "You receive from the deposit"
            }
            value={money(quote.receiveCents)}
          />
          <KV
            label="Left to pay on each sitting day"
            value={money(quote.onDayCents)}
          />
          <p className="tf-cap">
            The booking fee is paid by the client on top. Paid through Tattoi,
            each sitting day comes to {formatAud(quote.onDayClientCents)} with
            that day&rsquo;s booking fee.
          </p>
        </div>
      </div>
      <TextField
        label="Name"
        value={nameNow}
        maxLength={120}
        tone={nameBad ? "bad" : undefined}
        hint={nameBad ? "A service needs a name" : undefined}
        onChange={v => {
          setNameDraft(v);
          if (v.trim()) patch({ name: v }, true);
        }}
        onBlur={() => setNameDraft(null)}
      />
      <TextField
        label="Description"
        multiline
        rows={2}
        maxLength={1000}
        value={view.description}
        onChange={v => patch({ description: v }, true)}
      />
      <div className="tf-field">
        <div className="tf-label" aria-hidden="true">
          Length of each sitting
        </div>
        <FillBar
          key={`len-${index}`}
          label="Length of each sitting"
          hideLabel
          value={view.minutes}
          min={lengthStep(view.minutes)}
          max={lengthMax(view.minutes)}
          step={lengthStep(view.minutes)}
          format={hoursWords}
          onInput={v => setLive(l => ({ ...l, minutes: v }))}
          onChange={v => {
            setLive(l => ({ ...l, minutes: undefined }));
            if (v !== view.minutes) patch({ duration: v });
          }}
        />
      </div>
      <div className="tf-field">
        <div className="tf-label" aria-hidden="true">
          {view.sittings > 1 ? "Price of each sitting" : "Price"}
        </div>
        <FillBar
          key={`price-${index}`}
          label={view.sittings > 1 ? "Price of each sitting" : "Price"}
          hideLabel
          value={view.priceCents / 100}
          min={prices.min}
          max={priceMax}
          step={prices.step}
          format={v => formatAudShort(Math.round(v * 100))}
          onInput={v =>
            setLive(l => ({ ...l, priceCents: Math.round(v * 100) }))
          }
          onChange={v => {
            setLive(l => ({ ...l, priceCents: undefined }));
            if (Math.round(v * 100) !== view.priceCents)
              patch({ price: Math.round(v * 100) / 100 });
          }}
        />
      </div>
      <TextField
        label="Exact price, A$"
        type="number"
        inputMode="decimal"
        min={0}
        step="0.01"
        value={priceDraft ?? String(view.priceCents / 100)}
        onChange={setPriceDraft}
        onEnter={commitPrice}
        onBlur={e => {
          if (priceDraft != null) commitPrice(e.currentTarget.value);
        }}
      />
      <div className="tf-line tf-line--between tf-set-ctl">
        <span className="tf-set-lab">Sittings</span>
        <Stepper
          label="sittings"
          value={view.sittings}
          min={1}
          max={SITTINGS_MAX}
          format={sittingsWords}
          onChange={v => patch({ sittings: v }, true)}
        />
      </div>
      <div className="tf-line tf-line--between tf-set-ctl">
        <span className="tf-grow">
          <span className="tf-set-lab" id={`${titleId}-list`}>
            List on your booking page
          </span>
          <span className="tf-cap tf-set-block">
            Clients see its name and description when they send a request.
          </span>
        </span>
        <Toggle
          checked={view.shown}
          labelledBy={`${titleId}-list`}
          onChange={on => patch({ showInFunnel: on })}
        />
      </div>
      <div className="tf-line tf-line--between tf-set-ctl">
        <span className="tf-grow">
          <span className="tf-set-lab" id={`${titleId}-price`}>
            Show the price on my page
          </span>
          <span className="tf-cap tf-set-block">
            {!view.priceShown
              ? "Off: your page says By quote, and the price stays between you and your client."
              : !view.shown
                ? "On, and shown once this service is listed on your booking page."
                : onPage.priceCents
                  ? `On: your page shows ${pageShows.join(", ")} and your deposit.${onPage.durationMinutes ? "" : " The length shows once it is from 15 minutes to 24 hours."} The quote you send is still the price.`
                  : "On, but a price of A$0 is not shown. Set a price to show it."}
          </span>
        </span>
        <Toggle
          checked={view.priceShown}
          labelledBy={`${titleId}-price`}
          onChange={on => patch({ showPrice: on })}
        />
      </div>
      <div className="tf-line tf-line--between tf-set-ctl">
        <span className="tf-grow">
          <span className="tf-set-lab" id={`${titleId}-now`}>
            Clients can book this now
          </span>
          <span className="tf-cap tf-set-block" id={`${titleId}-now-why`}>
            {bookNowWords(view.bookNow, nowBlock)}
          </span>
        </span>
        <Toggle
          checked={view.bookNow}
          labelledBy={`${titleId}-now`}
          // turning it on needs the price shown, one sitting and openings on; it can always be turned off
          disabled={!view.bookNow && !!nowBlock}
          onChange={on => patch(bookNowPatch(on))}
        />
      </div>
      {nowBlock === "payments" && !setup ? (
        <div>
          <Button small href="/bank-payouts">
            Bank and payouts
          </Button>
        </div>
      ) : null}
      <div className="tf-set-svc-foot">
        <Button small icon="plus" onClick={() => setAdding(true)}>
          Add a service
        </Button>
        <Button
          small
          kind="quiet"
          icon="trash"
          onClick={() => {
            const now = listRef.current ?? [];
            held.confirm({
              prev: now,
              next: now.filter((_, i) => i !== index),
              name: view.name.trim() || "the untitled service",
            });
          }}
        >
          Remove {view.name.trim() || "this service"}
        </Button>
      </div>
      <p className="tf-cap">
        Removing a service keeps existing bookings as they are. It is no longer
        offered for new ones.
      </p>
      {addSheet}
    </>
  );
}

/** The fields a check needs, filled from a saved service that may predate some of them. */
function serviceDefaults(s: StoredService): StoredService {
  return {
    ...s,
    name: typeof s.name === "string" && s.name.trim() ? s.name : "Service",
    duration: typeof s.duration === "number" ? s.duration : 60,
    price: typeof s.price === "number" ? s.price : 0,
    sittings: typeof s.sittings === "number" ? s.sittings : 1,
  };
}

/** A new service needs a name before it can be anything, so it is added on purpose, not as it is typed. */
function AddServiceSheet({
  open,
  onClose,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (service: StoredService) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [minutes, setMinutes] = useState(120);
  const [price, setPrice] = useState("400");
  const [sittings, setSittings] = useState(1);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    // a change still held for Undo is sent now, so its pill does not sit over this sheet
    flushHeld();
    setName("");
    setMinutes(120);
    setPrice("400");
    setSittings(1);
    setError("");
  }, [open]);
  const add = async () => {
    const service: StoredService = {
      name: name.trim(),
      duration: minutes,
      price: Math.round(Number(price) * 100) / 100,
      description: "",
      sittings,
      showInFunnel: true,
    };
    const problem =
      price.trim() === "" || !Number.isFinite(Number(price))
        ? "Enter a name, positive duration and valid price and session count."
        : serviceProblem(service);
    if (problem) {
      setError(problem);
      return;
    }
    setError("");
    setBusy(true);
    try {
      await onAdd(service);
      onClose();
    } catch (e) {
      setError(readableError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <FlowSheet
      open={open}
      onClose={() => !busy && onClose()}
      title="Add a service"
      trapBack
    >
      <form
        className="tf-stack"
        onSubmit={e => {
          e.preventDefault();
          void add();
        }}
      >
        <TextField
          label="Name"
          value={name}
          maxLength={120}
          onChange={setName}
          autoFocus
        />
        <div className="tf-field">
          <div className="tf-label" aria-hidden="true">
            Length of each sitting
          </div>
          <FillBar
            label="Length of each sitting"
            hideLabel
            value={minutes}
            min={15}
            max={720}
            step={15}
            format={hoursWords}
            onChange={setMinutes}
          />
        </div>
        <TextField
          label="Price of each sitting, A$"
          type="number"
          inputMode="decimal"
          min={0}
          step="0.01"
          value={price}
          onChange={setPrice}
        />
        <div className="tf-line tf-line--between tf-set-ctl">
          <span className="tf-set-lab">Sittings</span>
          <Stepper
            label="sittings"
            value={sittings}
            min={1}
            max={SITTINGS_MAX}
            format={sittingsWords}
            onChange={setSittings}
          />
        </div>
        {error ? (
          <p className="tf-set-warn" role="alert">
            {error}
          </p>
        ) : null}
        <Button kind="primary" big type="submit" disabled={busy}>
          {busy ? "Adding" : "Add service"}
        </Button>
      </form>
    </FlowSheet>
  );
}
