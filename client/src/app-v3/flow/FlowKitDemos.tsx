import { useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { Button, Card, KV, Row, SectionLabel, StatusLine } from "./controls";
import { Figure, Money } from "./Figure";
import { FillBar } from "./FillBar";
import { FlowScreen, TopBar } from "./FlowScreen";
import { formatAud, formatAudShort, proposalMoney } from "./money";
import { useNav } from "./nav";
import { ProposalPreview } from "./ProposalPreview";
import {
  FlowSheet,
  SheetFoot,
  registerSheet,
  useSheets,
  type RoutedSheetProps,
} from "./Sheet";
import { SlideBar, type SlideBarHandle } from "./SlideBar";
import { toast, undoPill } from "./Toast";
import { useConfirmed } from "./useConfirmed";

/** The demos stand in for the server: an answer after a short wait. */
const reply = <T,>(value: T, ms = 1400) =>
  new Promise<T>(resolve => setTimeout(() => resolve(value), ms));

const DAY_MS = 86400000;
/** A sitting at 11:00 am Brisbane time, some days from now. */
function sittingDay(daysAhead: number): Date {
  const d = new Date(Date.now() + daysAhead * DAY_MS);
  d.setUTCHours(1, 0, 0, 0);
  return d;
}
const SITTINGS = [9, 37, 65, 93].map(sittingDay);

const hours = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} m` : `${h} h`;
};

/* ---------------------------------------------------------------- fill bars, with the quote they drive */
function FillBars() {
  const [price, setPrice] = useState(80000);
  const [livePrice, setLivePrice] = useState<number | null>(null);
  const [minutes, setMinutes] = useState(240);
  const [deposit, setDeposit] = useState(25);
  const [liveDeposit, setLiveDeposit] = useState<number | null>(null);
  const shownPrice = livePrice ?? price;
  const shownDeposit = liveDeposit ?? deposit;
  return (
    <>
      <section className="tf-kit-section">
        <SectionLabel trail="drag sideways, or use the keys">
          Fill bar
        </SectionLabel>
        <FillBar
          label="Price"
          hideLabel
          steps
          value={price / 100}
          min={100}
          max={2000}
          step={50}
          ticks={[{ value: 800, label: "Usual" }]}
          format={v => formatAudShort(v * 100)}
          onInput={v => setLivePrice(v * 100)}
          onChange={v => {
            setPrice(v * 100);
            setLivePrice(null);
          }}
        />
        <p className="tf-cap">
          A tap does nothing. The quote below follows while you drag; the price
          is set when you let go: {formatAudShort(price)}.
        </p>
        <FillBar
          label="Length"
          slim
          value={minutes}
          min={30}
          max={480}
          step={30}
          format={hours}
          onChange={setMinutes}
        />
        <FillBar
          label="Deposit"
          split
          value={deposit}
          min={10}
          max={50}
          step={5}
          format={v => `${v}%`}
          onInput={setLiveDeposit}
          onChange={v => {
            setDeposit(v);
            setLiveDeposit(null);
          }}
        />
        <FillBar
          label="Deposit"
          value={25}
          min={10}
          max={50}
          step={5}
          disabled
          disabledText="25%, fixed on Free"
        />
      </section>

      <section className="tf-kit-section">
        <SectionLabel trail="shared fee rules">
          What the client will see
        </SectionLabel>
        <ProposalPreview
          serviceName="Day session"
          minutes={minutes}
          starts={SITTINGS.slice(0, 1)}
          money={proposalMoney({
            priceCents: shownPrice,
            tier: "pro",
            depositPercent: shownDeposit,
          })}
          side="artist"
          clientFirstName="Rory"
          live={livePrice !== null || liveDeposit !== null}
        />
        <ProposalPreview
          title="Your quote"
          serviceName="Half sleeve"
          minutes={240}
          starts={SITTINGS}
          stuck={[2]}
          money={proposalMoney({
            priceCents: 80000,
            sittings: 4,
            tier: "free",
          })}
          side="client"
          status={{ tone: "waiting", text: "Dates held until tomorrow" }}
        />
      </section>
    </>
  );
}

/* ---------------------------------------------------------------- slide bars */
function SlideBars() {
  const held = useRef<SlideBarHandle>(null);
  const [quote, setQuote] = useState<"draft" | "sent">("draft");
  const send = useConfirmed<void>({
    run: () => reply(null, 600),
    optimistic: () => {
      setQuote("sent");
      return () => setQuote("draft");
    },
    text: "Sending the quote to Rory",
    doneText: "Quote sent to Rory",
    undoneText: "Quote not sent",
    onUndo: () => held.current?.reset(),
    onError: () => held.current?.reset(),
  });
  const paid = useRef<SlideBarHandle>(null);
  const failed = useRef(0);
  return (
    <section className="tf-kit-section">
      <SectionLabel trail="or focus the thumb and press Enter">
        Slide to confirm
      </SectionLabel>
      <SlideBar
        ref={held}
        label="Slide to send to Rory"
        held={send.state === "held"}
        doneLabel={send.state === "held" ? "Sending in a moment" : "Sent"}
        onConfirm={() => send.confirm()}
        hint={
          quote === "sent"
            ? send.pending
              ? "Held for 8 seconds: Undo is on the pill below"
              : "The quote is with Rory"
            : "Nothing is sent until the Undo window ends"
        }
      />
      <SlideBar
        ref={paid}
        label="Slide to pay A$206.80"
        busyLabel="Paying"
        doneLabel="Paid"
        toast="Deposit paid"
        onConfirm={() => reply(undefined)}
        after={() => setTimeout(() => paid.current?.reset(), 2600)}
        hint="A payment is never held: the bar waits for the answer"
      />
      <SlideBar
        label="Slide to cancel the sitting"
        danger
        doneLabel="Cancelled"
        onConfirm={() =>
          failed.current++ % 2
            ? reply({ ok: true }, 900)
            : reply({ ok: false, error: "No connection. Try again" }, 900)
        }
        hint="This one fails the first time, to show the bar going back"
      />
      <SlideBar
        label="Slide to send"
        disabled
        onConfirm={() => {}}
        hint="Disabled until a date is chosen"
      />
    </section>
  );
}

/* ---------------------------------------------------------------- toasts */
function Toasts() {
  const [moved, setMoved] = useState(false);
  return (
    <section className="tf-kit-section">
      <SectionLabel trail="one at a time">Toast and Undo</SectionLabel>
      <div className="tf-wrap">
        <Button small onClick={() => toast("Hours copied to every day")}>
          Plain
        </Button>
        <Button small onClick={() => toast("Deposit paid", { tone: "paid" })}>
          Paid
        </Button>
        <Button
          small
          onClick={() =>
            toast("No connection. Try again", { tone: "attention" })
          }
        >
          Attention
        </Button>
        <Button
          small
          kind="primary"
          onClick={() => {
            setMoved(true);
            undoPill("Hana moved to Thursday", () => setMoved(false), {
              undone: "Hana stays on Tuesday",
            });
          }}
        >
          Undo pill
        </Button>
      </div>
      <StatusLine tone={moved ? "waiting" : "paid"}>
        Hana is on {moved ? "Thursday" : "Tuesday"}
      </StatusLine>
      <p className="tf-cap">
        A plain toast lets taps through. Rest a finger on the Undo pill and its
        countdown waits.
      </p>
    </section>
  );
}

/* ---------------------------------------------------------------- sheets */
function KitSittingSheet({ params, close }: RoutedSheetProps) {
  return (
    <>
      <Row title="Hana Sato" sub={`Sitting ${params.id}, 2 of 4`} />
      <p className="tf-sub">
        This sheet is named in the address, so a link can open it and Back
        closes it.
      </p>
      <SheetFoot>
        <Button kind="primary" big onClick={close}>
          Done
        </Button>
      </SheetFoot>
    </>
  );
}
registerSheet("kit-sitting", {
  component: KitSittingSheet,
  title: params => `Sitting ${params.id}`,
});

function Sheets() {
  const [open, setOpen] = useState<"quote" | "tall" | "bare" | null>(null);
  const [day, setDay] = useState(false);
  const [price, setPrice] = useState(400);
  const sheets = useSheets();
  const [path] = useLocation();
  const search = useSearch();
  const close = () => setOpen(null);
  return (
    <section className="tf-kit-section">
      <SectionLabel trail="drag the head down, Escape, Back">
        Sheets
      </SectionLabel>
      <div className="tf-wrap">
        <Button small onClick={() => setOpen("quote")}>
          Quote sheet
        </Button>
        <Button small onClick={() => setOpen("tall")}>
          Tall
        </Button>
        <Button small onClick={() => setOpen("bare")}>
          No title
        </Button>
        <Button small onClick={() => sheets.open("kit-sitting", { id: 42 })}>
          By address
        </Button>
      </div>
      <p className="tf-cap tf-num">
        Address: {search ? `${path}?${search}` : path}
      </p>

      <FlowSheet open={open === "quote"} onClose={close} title="Quote for Rory">
        <Card>
          <KV label="Flash piece" value="2 h" />
          <KV label="Thu 17 Dec" value="11:00 am" />
        </Card>
        <FillBar
          label="Price"
          hideLabel
          steps
          value={price}
          min={100}
          max={1200}
          step={50}
          format={v => formatAudShort(v * 100)}
          onChange={setPrice}
        />
        <Button onClick={() => setDay(true)} icon="calendar">
          Other day
        </Button>
        <p className="tf-sub">
          Rory pays{" "}
          <b className="tf-num">
            {formatAud(
              proposalMoney({ priceCents: price * 100, tier: "free" })
                .payTodayCents
            )}
          </b>{" "}
          to book.
        </p>
        <SheetFoot>
          <SlideBar
            label="Slide to send to Rory"
            doneLabel="Ready to send"
            toast="This is the kit: nothing was sent"
            onConfirm={() => {}}
            after={close}
          />
        </SheetFoot>
        <FlowSheet open={day} onClose={() => setDay(false)} title="Other day">
          {["Sat 19 Dec, 2:00 pm", "Tue 22 Dec, 2:00 pm"].map(slot => (
            <Card key={slot} onClick={() => setDay(false)}>
              <Row title={slot} chevron />
            </Card>
          ))}
        </FlowSheet>
      </FlowSheet>

      <FlowSheet open={open === "tall"} onClose={close} title="Aftercare" tall>
        {[
          "Leave the wrap on for three hours.",
          "Wash gently with warm water and plain soap.",
          "Pat dry. Do not rub.",
          "A thin layer of balm, twice a day, for two weeks.",
          "No swimming, sauna or sun for two weeks.",
        ].map((line, i) => (
          <Card key={line}>
            <Row title={`Step ${i + 1}`} sub={line} />
          </Card>
        ))}
      </FlowSheet>

      <FlowSheet open={open === "bare"} onClose={close} bare label="Arrived">
        <Figure as="h2" small caption="Hana, sitting 2 of 4">
          Arrived 10:52 am
        </Figure>
        <Button kind="primary" big onClick={close}>
          Start the sitting
        </Button>
      </FlowSheet>
    </section>
  );
}

/* ---------------------------------------------------------------- screens */
function Screens() {
  const nav = useNav();
  return (
    <section className="tf-kit-section">
      <SectionLabel trail="slide in by direction">
        Screens and Back
      </SectionLabel>
      <Card href="/kit/money">
        <Row
          title="Open an inner screen"
          sub="It slides in from the right. Its Back returns here, to this scroll position"
          chevron
        />
      </Card>
      <p className="tf-cap">
        {nav?.depth() ?? 0} steps back are possible from here.
      </p>
    </section>
  );
}

/** Everything in the kit that has to be driven to be seen. */
export function InteractiveDemos() {
  return (
    <>
      <FillBars />
      <SlideBars />
      <Toasts />
      <Sheets />
      <Screens />
    </>
  );
}

/** Two inner screens, to show Back, direction and the title bar. */
export function KitInnerScreen({ deeper = false }: { deeper?: boolean }) {
  const nav = useNav();
  return (
    <FlowScreen name={deeper ? "kit-payouts" : "kit-money"}>
      <TopBar title={deeper ? "Payouts" : "Money"} back titleAs="h2" />
      <Figure
        caption={deeper ? "On its way to your bank" : "Paid to you this month"}
      >
        <Money cents={deeper ? 184000 : 1293600} format={formatAud} short />
      </Figure>
      <Card>
        <KV label="Steps back from here" value={String(nav?.depth() ?? 0)} />
        <KV label="Came in going" value={nav?.direction() ?? "none"} />
      </Card>
      {deeper ? null : (
        <Card href="/kit/money/payouts">
          <Row title="Payouts" sub="One screen deeper" chevron />
        </Card>
      )}
      <p className="tf-sub">
        Inner screens carry Back and their own actions. Settings is reached from
        Home, through the avatar.
      </p>
      <Link href="/kit" className="tf-btn tf-btn--quiet">
        To the kit, as a new step
      </Link>
    </FlowScreen>
  );
}
