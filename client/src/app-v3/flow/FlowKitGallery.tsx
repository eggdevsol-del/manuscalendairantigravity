import { useState } from "react";
import { Route, Router, Switch } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { WallpaperPicker } from "../design/WallpaperPicker";
import {
  Button,
  Card,
  Check,
  Chip,
  Chips,
  CopyButton,
  IconButton,
  KV,
  Notif,
  Row,
  SectionLabel,
  StatusChip,
  StatusDot,
  StatusLine,
  Stepper,
  Steps,
  TextField,
  Toggle,
} from "./controls";
import { Figure, Money } from "./Figure";
import { InteractiveDemos, KitInnerScreen } from "./FlowKitDemos";
import { FlowScreen, TopBar } from "./FlowScreen";
import { NavProvider } from "./nav";
import { SheetHost } from "./Sheet";
import { ToastHost } from "./Toast";
import { Icon, ICON_NAMES } from "./icons";
import { FreeBlock, Photo, Postcard, SittingBlock } from "./Photo";
import { AvatarOrb, Ring } from "./Ring";
import { SplitBar } from "./SplitBar";

/** Drawn sample artwork, so the gallery needs no image files or network. */
const art = (skin: string, shade: string, ink: string, lines: string) =>
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${skin}"/><stop offset="1" stop-color="${shade}"/></linearGradient></defs><rect width="400" height="500" fill="url(#g)"/><g fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">${lines}</g></svg>`
  );
const BOTANICAL = art(
  "#e9c9b0",
  "#b98a6e",
  "#2b2a33",
  '<path d="M200 430Q250 300 205 90"/><path d="M205 170Q95 130 140 230Q180 240 205 170"/><path d="M212 250Q315 185 292 295Q250 322 212 250"/><path d="M198 325Q104 275 124 372Q162 388 198 325"/>'
);
const GEOMETRIC = art(
  "#d8b79c",
  "#8f6a55",
  "#1f1f27",
  '<path d="M200 90L290 240L200 400L110 240Z"/><path d="M200 90V400"/><path d="M110 240H290"/><path d="M155 165L245 165L290 240L245 320L155 320L110 240Z"/><circle cx="200" cy="240" r="34"/>'
);
const WAVES = art(
  "#c9a48c",
  "#6f5246",
  "#23232b",
  '<path d="M60 300Q120 220 180 300T300 300T380 280"/><path d="M40 350Q110 280 180 350T320 350T390 330"/><path d="M90 250Q150 180 210 250T330 250"/><circle cx="285" cy="150" r="42"/>'
);

const SIZES = ["Tiny", "Small", "Medium", "Large"] as const;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/**
 * Every kit component in every state, on the live wallpaper. For looking at the kit and for
 * screenshots on each wallpaper: it is mounted by the practice preview only, never by an app route.
 * It runs on a router kept in memory, as the practice walkthrough does, so the screens, Back and
 * sheets by address shown here are working in the same conditions.
 */
export function FlowKitGallery() {
  const [location] = useState(() => memoryLocation({ path: "/kit" }));
  return (
    <Router hook={location.hook} searchHook={location.searchHook}>
      <NavProvider home="/kit">
        <Switch>
          <Route path="/kit" component={KitHome} />
          <Route path="/kit/money">
            <KitInnerScreen />
          </Route>
          <Route path="/kit/money/payouts">
            <KitInnerScreen deeper />
          </Route>
        </Switch>
        <SheetHost />
      </NavProvider>
      <ToastHost />
    </Router>
  );
}

function KitHome() {
  const [cents, setCents] = useState(20680);
  const [size, setSize] = useState<(typeof SIZES)[number] | null>("Medium");
  const [slot, setSlot] = useState<string | null>("thu");
  const [days, setDays] = useState<Array<(typeof DAYS)[number]>>([
    "Wed",
    "Thu",
    "Fri",
  ]);
  const [reminders, setReminders] = useState(true);
  const [quiet, setQuiet] = useState(false);
  const [agreed, setAgreed] = useState(true);
  const [later, setLater] = useState(false);
  const [sittings, setSittings] = useState(3);
  const [name, setName] = useState("Hana Sato");
  const [note, setNote] = useState("");
  const [handle, setHandle] = useState("hartley ink");
  const [step, setStep] = useState(2);

  return (
    <FlowScreen name="kit" tourTitle="Flow kit">
      <TopBar
        right={
          <>
            <IconButton icon="search" label="Search" />
            <IconButton icon="message" label="Messages" glass badge={3} />
            <AvatarOrb name="Jess Hartley" hue={285} />
          </>
        }
      />

      <Figure
        caption={
          <>
            The one big thin figure, with its caption.{" "}
            <button
              type="button"
              className="tf-btn tf-btn--quiet tf-btn--small"
              onClick={() => setCents(c => (c === 20680 ? 62040 : 20680))}
            >
              Roll it
            </button>
          </>
        }
      >
        <Money cents={cents} />
      </Figure>
      <Figure
        as="h2"
        small
        caption="A small figure, and a long one that steps down"
      >
        1 h 20 m
      </Figure>
      <Figure as="h2">Wednesday 14 January</Figure>

      <section className="tf-kit-section">
        <Card>
          <WallpaperPicker />
        </Card>
      </section>

      <InteractiveDemos />

      <section className="tf-kit-section">
        <SectionLabel trail="default, tight, strong, tappable">
          Cards
        </SectionLabel>
        <Card>
          <p className="tf-h">A card</p>
          <p className="tf-sub">
            Secondary words sit at 14 px in the second ink.
          </p>
          <p className="tf-cap">Captions are 12.5 px.</p>
        </Card>
        <div className="tf-line">
          <Card tight className="tf-grow">
            <p className="tf-over">Tight</p>
            <p>12 px padding</p>
          </Card>
          <Card tight strong className="tf-grow">
            <p className="tf-over">Strong</p>
            <p>A step brighter</p>
          </Card>
        </div>
        <Card
          onClick={() => setStep(s => (s + 1) % 5)}
          aria-label="Move the tracker on a step"
        >
          <Row
            lead={<AvatarOrb name="Hana Sato" hue={190} />}
            title="A card that is a button"
            sub="Tap to move the tracker below"
            chevron
          />
        </Card>
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Buttons</SectionLabel>
        <Card className="tf-stack">
          <Button kind="primary" big icon="check">
            Arrived
          </Button>
          <Button kind="white" big icon="wallet">
            Pay $206.80
          </Button>
          <Button big>Glass, 56 px</Button>
          <div className="tf-wrap">
            <Button kind="primary">Primary</Button>
            <Button kind="white">Solid</Button>
            <Button>Glass</Button>
            <Button kind="quiet">Quiet</Button>
          </div>
          <div className="tf-wrap">
            <Button small icon="edit">
              Small
            </Button>
            <Button kind="primary" disabled>
              Disabled
            </Button>
            <Button disabled>Disabled</Button>
            <CopyButton text="https://tattoi.app/hartley-ink">
              Copy link
            </CopyButton>
          </div>
          <div className="tf-line">
            <IconButton icon="calendar" label="Calendar" glass />
            <IconButton icon="bell" label="Notifications" glass badge={12} />
            <IconButton icon="more" label="More" />
            <IconButton icon="close" label="Close" glass disabled />
          </div>
        </Card>
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Chips</SectionLabel>
        <Card className="tf-stack">
          <Chips
            label="Size"
            options={SIZES}
            value={size}
            onChange={setSize}
            allowNone
          />
          <Chips
            label="Time"
            value={slot}
            onChange={setSlot}
            options={[
              { value: "thu", label: "Thu 17 Dec", sub: "10:00 am" },
              { value: "fri", label: "Fri 18 Dec", sub: "1:30 pm" },
              {
                value: "sat",
                label: "Sat 19 Dec",
                sub: "Full",
                disabled: true,
              },
            ]}
          />
          <Chips
            label="Working days"
            multi
            scroll
            options={DAYS}
            values={days}
            onChange={setDays}
          />
          <div className="tf-wrap">
            <Chip>Half sleeve</Chip>
            <Chip icon="clock">Within a month</Chip>
            <Chip tone="attention">Latex allergy</Chip>
            <Chip on>Chosen fact</Chip>
          </div>
        </Card>
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Status</SectionLabel>
        <Card className="tf-stack">
          <div className="tf-wrap">
            <StatusLine tone="paid">Deposit paid</StatusLine>
            <StatusLine tone="waiting">Waiting for forms</StatusLine>
            <StatusLine tone="attention">Not arrived</StatusLine>
            <StatusLine>Not started</StatusLine>
          </div>
          <div className="tf-wrap">
            <StatusChip tone="paid">Paid in full</StatusChip>
            <StatusChip tone="waiting">Balance due</StatusChip>
            <StatusChip tone="attention">Needs you</StatusChip>
            <StatusChip>Draft</StatusChip>
          </div>
          <p className="tf-line tf-sub">
            <StatusDot tone="accent" /> Accent dot
            <StatusDot ring /> Hollow dot
          </p>
        </Card>
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Switches, ticks and steppers</SectionLabel>
        <Card>
          <Row
            title={<span id="kit-reminders">Reminders</span>}
            sub="The day before each sitting"
            trail={
              <Toggle
                checked={reminders}
                labelledBy="kit-reminders"
                onChange={setReminders}
              />
            }
          />
          <Row
            title="Quiet hours"
            trail={
              <Toggle checked={quiet} label="Quiet hours" onChange={setQuiet} />
            }
          />
          <Row
            title="Locked on this plan"
            trail={
              <Toggle
                checked={false}
                label="Locked on this plan"
                onChange={() => {}}
                disabled
              />
            }
          />
          <Row
            lead={
              <Check
                checked={agreed}
                label="Aftercare read"
                onChange={setAgreed}
              />
            }
            title="Aftercare read"
          />
          <Row
            lead={
              <Check
                checked={later}
                label="Remind me later"
                onChange={setLater}
              />
            }
            title="Remind me later"
          />
          <Row
            title="Sittings"
            sub="Between 1 and 6"
            trail={
              <Stepper
                value={sittings}
                min={1}
                max={6}
                label="sittings"
                onChange={setSittings}
              />
            }
          />
        </Card>
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Text fields</SectionLabel>
        <Card className="tf-stack">
          <TextField
            label="Name"
            value={name}
            onChange={setName}
            autoComplete="name"
          />
          <TextField
            label="Note for the client"
            multiline
            value={note}
            onChange={setNote}
            placeholder="Anything they should know before the day"
            maxLength={280}
            counter={`${note.length} of 280`}
            hint="Shown with the quote"
          />
          <TextField
            label="Page address"
            value={handle}
            onChange={setHandle}
            tone={/\s/.test(handle) ? "bad" : "good"}
            hint={
              /\s/.test(handle)
                ? "Use letters, numbers and dashes only"
                : "That address is free"
            }
          />
          <TextField
            label="Search people"
            hideLabel
            value=""
            onChange={() => {}}
            placeholder="Search people"
            type="search"
          />
        </Card>
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Rings</SectionLabel>
        <Card className="tf-line tf-line--between">
          <Ring
            value={0.25}
            size={76}
            title="Chair today"
            label="1.5 of 6 h"
            sub="Chair"
          />
          <Ring
            value={0.5}
            size={76}
            tone="paid"
            title="Deposit"
            label="25%"
            sub="Deposit"
            second={0.8}
          />
          <Ring
            value={1}
            size={76}
            tone="attention"
            title="Needs you"
            label="3"
            sub="Needs you"
          />
          <Ring value={0.66} size={76} tone="waiting" title="Forms">
            <Icon name="sign" size={24} />
          </Ring>
        </Card>
        <Card className="tf-line tf-line--between">
          <Ring value={0} size={56} title="Nothing yet" label="0" />
          <Ring value={0.7} size={56} tone="white" title="Week" label="70%" />
          <AvatarOrb name="Hana Sato" hue={190} size={58} ring={0.5} />
          <AvatarOrb
            name="Kenji Mori"
            hue={40}
            size={58}
            ring={{
              value: 0.75,
              second: 0.4,
              tone: "paid",
              label: "3 of 4 sittings done",
            }}
          />
        </Card>
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Avatar orbs</SectionLabel>
        <Card className="tf-stack">
          <div className="tf-line tf-line--between">
            <AvatarOrb name="Hana Sato" hue={190} />
            <AvatarOrb name="Kenji Mori" hue={40} />
            <AvatarOrb name="Theo Marsh" hue={285} />
            <AvatarOrb name="Rory Byrne" hue={350} />
            <AvatarOrb name="Sofia Reyes" hue={225} />
            <AvatarOrb name="Callum Reid" hue={95} />
          </div>
          <div className="tf-line">
            <AvatarOrb name="Ines Duarte" size={64} />
            <AvatarOrb name="Photo of work" src={GEOMETRIC} size={64} />
            <AvatarOrb
              name="Broken photo"
              src="data:image/png;base64,AAAA"
              size={64}
            />
            <AvatarOrb name={null} size={32} />
          </div>
        </Card>
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Split bar</SectionLabel>
        <Card className="tf-stack">
          <SplitBar
            label="Sitting total"
            parts={[
              { value: 200, tone: "paid", label: "Paid", amount: "$200" },
              {
                value: 200,
                tone: "accent",
                label: "Paying now",
                amount: "$200",
              },
              {
                value: 400,
                tone: "hatch",
                label: "On the day",
                amount: "$400",
              },
            ]}
          />
          <SplitBar
            height={10}
            parts={[
              { value: 6, tone: "white", label: "Booked", amount: "6 h" },
              { value: 2, tone: "dim", label: "Held", amount: "2 h" },
              {
                value: 0,
                tone: "accent",
                label: "Offered",
                amount: "0 h",
                always: true,
              },
            ]}
          />
          <SplitBar
            legend={false}
            label="Week"
            parts={[{ value: 3, tone: "accent" }, { value: 5 }]}
          />
        </Card>
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Tracker and notification</SectionLabel>
        <Card>
          <Steps
            label="Booking progress"
            labels={[
              "Send your idea",
              "Jess quotes",
              "Pay the deposit",
              "Date held",
            ]}
            current={step}
            fresh={step}
          />
        </Card>
        <Card>
          <Steps
            labels={["Deposit", "Sitting 1", "Sitting 2", "Balance"]}
            subs={["$200", "14 Jan", "11 Feb", "$600"]}
            current={1}
          />
        </Card>
        <Card>
          <Steps
            labels={["Requested", "Quoted", "Booked", "Paid"]}
            current={4}
          />
        </Card>
        <Notif
          title="Hartley Ink"
          time="8:00 am"
          body="Your balance of $620.40 is ready to pay for today."
        />
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Rows and money lines</SectionLabel>
        <Card>
          <Row
            lead={<AvatarOrb name="Theo Marsh" hue={285} />}
            title="Theo Marsh"
            sub="Half sleeve, sitting 1 of 3"
            trail="Thu"
            chevron
            onClick={() => {}}
          />
          <Row
            lead={<Icon name="wallet" />}
            title="Payouts"
            sub="Next on Friday"
            trail={<StatusLine tone="paid">On</StatusLine>}
          />
          <Row title="A plain row" />
        </Card>
        <Card>
          <KV label="Sitting" value="$800.00" />
          <KV label="Deposit, 25%" value="$200.00" />
          <KV label="Booking fee" value="$6.80" />
          <KV label="Total today" value={<Money cents={cents} />} total />
        </Card>
      </section>

      <section className="tf-kit-section">
        <SectionLabel trail="photo, idea, mini, lapsed">Postcards</SectionLabel>
        <div className="tf-hscroll">
          <Postcard
            src={BOTANICAL}
            name="Rory"
            sub="Medium, within a month"
            tag="New"
            tagRight="2 h ago"
            onClick={() => {}}
          />
          <Postcard
            hue={205}
            idea="A heron standing in reeds, fine line, about the size of my hand"
            name="Sofia"
            sub="Tiny, as soon as possible"
            tagRight="12 h ago"
            onClick={() => {}}
          />
          <Postcard
            src={WAVES}
            name="Callum"
            sub="Request lapsed"
            lapsed
            mini
          />
          <Postcard hue={20} idea="Two swallows, old school" name="Ines" mini />
        </div>
        <Postcard
          src={GEOMETRIC}
          name="Hana Sato"
          sub="Geometric forearm piece"
          wide
        />
      </section>

      <section className="tf-kit-section">
        <SectionLabel trail="40 px an hour">Sitting blocks</SectionLabel>
        <SittingBlock
          src={GEOMETRIC}
          name="Hana"
          sub="2 of 4, 10:00 am"
          minutes={240}
          state="confirmed"
          pay="deposit_paid"
          label="Hana Sato, sitting 2 of 4, 10:00 am"
          onClick={() => {}}
        />
        <SittingBlock
          src={WAVES}
          name="Kenji"
          sub="3:00 pm"
          minutes={90}
          state="completed"
          pay="deposit_paid"
        />
        <SittingBlock
          src={BOTANICAL}
          name="Rory"
          sub="1 of 2, 4:30 pm"
          minutes={120}
          state="pending"
          pay="pending_deposit"
        />
        <SittingBlock
          hue={150}
          name="Theo"
          sub="No photo yet, 6:30 pm"
          minutes={60}
          state="completed"
          pay="fully_paid"
        />
        <div className="tf-line tf-line--top">
          <div style={{ width: 150, flex: "none" }}>
            <SittingBlock
              src={GEOMETRIC}
              name="Hana"
              sub="10:00 am"
              minutes={120}
              state="confirmed"
              pay="deposit_paid"
            />
          </div>
          <div className="tf-grow">
            <FreeBlock
              minutes={120}
              sub="2:00 pm to 4:00 pm"
              action="Fill"
              onClick={() => {}}
            >
              <b>$320 open</b>, 2 h free
            </FreeBlock>
          </div>
        </div>
        <FreeBlock minutes={60}>
          <b>1 h free</b>
        </FreeBlock>
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Photo</SectionLabel>
        <div className="tf-line tf-line--top">
          <div className="tf-grow">
            <Photo
              src={BOTANICAL}
              alt="Botanical line drawing on a forearm"
              eager
            />
          </div>
          <div className="tf-grow">
            <Photo
              src={WAVES}
              alt="Waves and a sun on a shoulder"
              tint
              ratio="4 / 5"
            />
          </div>
          <div className="tf-grow">
            <Photo src={null} alt="No photo yet" />
          </div>
        </div>
      </section>

      <section className="tf-kit-section">
        <SectionLabel trail={`${ICON_NAMES.length} icons`}>Icons</SectionLabel>
        <Card>
          <div className="tf-kit-icons">
            {ICON_NAMES.map(n => (
              <span key={n} title={n}>
                <Icon name={n} />
              </span>
            ))}
          </div>
        </Card>
      </section>

      <section className="tf-kit-section">
        <SectionLabel>Type</SectionLabel>
        <Card className="tf-stack tf-stack--tight">
          <p className="tf-title">Title, 28 px light</p>
          <p className="tf-h">Heading, 20 px semibold</p>
          <p>Body, 16 px</p>
          <p className="tf-sub">Sub, 14 px in the second ink</p>
          <p className="tf-cap">Caption, 12.5 px</p>
          <p className="tf-over">Overline</p>
          <p>
            <span className="tf-strike tf-num">$800.00</span>{" "}
            <span className="tf-num">$720.00</span>
          </p>
          <hr className="tf-divider" />
          <p className="tf-clamp" style={{ ["--lines" as string]: 2 }}>
            Clamped to two lines: a long note from a client about where the
            piece sits, how it should wrap around the arm and what it should
            leave room for later on.
          </p>
        </Card>
      </section>
    </FlowScreen>
  );
}
