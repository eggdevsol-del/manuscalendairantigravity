import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button, Chips, StatusLine, TextField } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icons";
import { FlowSheet } from "../Sheet";
import { readableError } from "../useConfirmed";
import {
  CHECK_INS,
  careArcs,
  careOf,
  steps,
  useCheckIn,
  type Care,
} from "./aftercare";
import { artistWord, capital } from "./bookingView";
import "./client.css";

/** The healing ring: one arc per phase of the artist's template, filled up to today, a dot on today. */
export function CareRing({ care, size = 232 }: { care: Care; size?: number }) {
  const sw = Math.max(8, Math.round(size * 0.052));
  const { arcs, marker } = careArcs(care, size, sw);
  const phase = care.phases[care.index];
  return (
    <div
      className="tf-mb-care-ring"
      role="img"
      style={{ width: size, height: size }}
      aria-label={
        care.upcoming
          ? `A ${care.totalDays}-day plan, starting on the day of the sitting`
          : care.healed
            ? `All ${care.totalDays} days done`
            : `Day ${care.day} of ${care.totalDays}${phase ? `, ${phase.label}` : ""}`
      }
    >
      <svg
        viewBox={`0 0 ${size} ${size}`}
        width={size}
        height={size}
        aria-hidden="true"
      >
        {arcs.map((a, i) => (
          <path
            key={`t${i}`}
            d={a.d}
            className={cx("tf-mb-care-track", a.now && "is-now")}
            strokeWidth={sw}
          />
        ))}
        {arcs.map((a, i) =>
          a.fillD ? (
            <path
              key={`f${i}`}
              d={a.fillD}
              className="tf-mb-care-fill"
              strokeWidth={sw}
            />
          ) : null
        )}
        {marker ? (
          <circle
            cx={marker[0].toFixed(2)}
            cy={marker[1].toFixed(2)}
            r={sw * 0.75}
            className="tf-mb-care-mark"
          />
        ) : null}
      </svg>
      <div className="tf-mb-care-in" aria-hidden="true">
        <span className="tf-mb-care-day">
          {care.upcoming
            ? `${care.totalDays} days`
            : care.healed
              ? "Healed"
              : `Day ${care.day}`}
        </span>
        <span className="tf-mb-care-of">
          {care.upcoming
            ? "from your sitting"
            : care.healed
              ? `${care.totalDays} days done`
              : `of ${care.totalDays}${phase ? `, ${phase.label.toLowerCase()}` : ""}`}
        </span>
      </div>
    </div>
  );
}

export interface AftercareSheetProps {
  open: boolean;
  onClose: () => void;
  appointmentId: number | null;
  conversationId: number | null;
  artistName?: string | null;
  /** "Dotwork mandala forearm, Tue 8 Dec". */
  caption?: string | null;
  /** Open the conversation with the artist. */
  onMessage?: () => void;
}

/**
 * The Aftercare sheet: the artist's own aftercare plan, today's place in it and a daily check-in kept
 * with the booking. Before a confirmed sitting it shows the plan ahead, with no day and no check-in.
 */
export function AftercareSheet({
  open,
  onClose,
  appointmentId,
  conversationId,
  artistName,
  caption,
  onMessage,
}: AftercareSheetProps) {
  const query = trpc.aftercare.getForBooking.useQuery(
    { appointmentId: appointmentId ?? 0 },
    { enabled: open && !!appointmentId }
  );
  return (
    <FlowSheet open={open} onClose={onClose} title="Aftercare" tall>
      {query.isLoading ? (
        <p className="tf-sub" role="status">
          Opening your aftercare…
        </p>
      ) : query.error ? (
        <div className="tf-stack" role="alert">
          <p className="tf-sub">
            Your aftercare could not be opened. Check your connection and try
            again.
          </p>
          <Button onClick={() => void query.refetch()}>Try again</Button>
        </div>
      ) : !query.data?.template ? (
        <p className="tf-sub">
          Your aftercare plan appears here once {artistWord(artistName)} marks
          your sitting as finished.
        </p>
      ) : (
        <AftercareBody
          // a new healing day (the plan read again past local midnight) starts the day afresh
          key={`${appointmentId ?? 0}:${query.data.upcoming ? "ahead" : query.data.daysSince}`}
          care={careOf({
            phases: query.data.template.phases,
            totalDays: query.data.totalDays,
            daysSince: query.data.daysSince,
            isHealed: query.data.isHealed,
            upcoming: query.data.upcoming,
          })}
          name={query.data.template.name}
          appointmentId={appointmentId!}
          conversationId={conversationId}
          artist={artistWord(artistName)}
          caption={caption}
          onMessage={onMessage}
          onClose={onClose}
        />
      )}
    </FlowSheet>
  );
}

function AftercareBody({
  care,
  name,
  appointmentId,
  conversationId,
  artist,
  caption,
  onMessage,
  onClose,
}: {
  care: Care;
  name?: string | null;
  appointmentId: number;
  conversationId: number | null;
  artist: string;
  caption?: string | null;
  onMessage?: () => void;
  onClose: () => void;
}) {
  const today = care.index;
  const [pick, setPick] = useState(today);
  const checkIn = useCheckIn(
    appointmentId,
    care.day,
    !care.healed && !care.upcoming
  );
  const check = checkIn.value;
  // the day the server kept the answer against, which is today's even when the plan was read yesterday
  const notedDay = checkIn.savedDay ?? care.day;
  const [worry, setWorry] = useState(
    `Day ${care.day} and I am a bit worried about how my tattoo is healing. Could you take a look?`
  );
  const [sent, setSent] = useState(false);
  const send = trpc.messages.send.useMutation();
  const utils = trpc.useUtils();

  const phase = care.phases[pick];
  const isToday = !care.healed && !care.upcoming && pick === today;
  const message = () => {
    onClose();
    onMessage?.();
  };

  return (
    <div className="tf-mb-care">
      <div className="tf-mb-care-top">
        <CareRing care={care} />
        {caption ? <p className="tf-sub tf-mb-centre">{caption}</p> : null}
      </div>

      {care.phases.length > 1 ? (
        <div
          className="tf-mb-phases"
          role="group"
          aria-label={`The ${care.phases.length} phases`}
        >
          {care.phases.map((p, i) => {
            const past = care.healed || (!care.upcoming && i < today);
            const now = !care.healed && !care.upcoming && i === today;
            return (
              <button
                key={p.id}
                type="button"
                className={cx(
                  "tf-mb-phase",
                  past && "is-past",
                  now && "is-today"
                )}
                aria-pressed={i === pick}
                aria-label={`${p.label}, day ${p.fromDay} to ${p.toDay}${now ? ", today" : past ? ", done" : ""}`}
                onClick={() => setPick(i)}
              >
                <i aria-hidden="true" />
                <span className="tf-mb-phase-name">{p.label}</span>
                <span className="tf-mb-phase-days">
                  {p.fromDay}-{p.toDay}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {phase ? (
        <section className="tf-card tf-mb-tips" aria-live="polite">
          <div className="tf-line tf-line--between">
            <h2 className="tf-over">
              {isToday
                ? `Today, day ${care.day}`
                : `Day ${phase.fromDay} to ${phase.toDay}`}
            </h2>
            {!isToday && !care.healed && !care.upcoming && today >= 0 ? (
              <Button kind="quiet" small onClick={() => setPick(today)}>
                Back to today
              </Button>
            ) : null}
          </div>
          <h3 className="tf-mb-tips-title">{phase.label}</h3>
          <ol className="tf-mb-tips-list">
            {steps(phase.instruction).map((t, i) => (
              <li key={i}>
                <span className="tf-mb-tip-n" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="tf-grow">{t}</span>
              </li>
            ))}
          </ol>
          <p className="tf-cap">
            From {artist}&rsquo;s aftercare plan
            {name && !/^default$/i.test(name.trim()) ? `, ${name}` : ""}.
          </p>
        </section>
      ) : null}

      {care.upcoming ? (
        <div className="tf-mb-why" role="note">
          <span className="tf-mb-ico" aria-hidden="true">
            <Icon name="calendar" size={20} />
          </span>
          <p className="tf-grow">
            This plan starts on the day of your sitting. Daily check-ins open
            once {artist} marks it as finished.
          </p>
        </div>
      ) : !care.healed ? (
        <section
          className="tf-card tf-mb-check"
          aria-labelledby="tf-mb-check-title"
        >
          <h2 className="tf-over" id="tf-mb-check-title">
            How is it today?
          </h2>
          <Chips
            label="How is it today"
            options={CHECK_INS}
            value={check}
            onChange={v => {
              if (v && !checkIn.saving) checkIn.write(v);
            }}
          />
          <p className="tf-cap">
            Saved with your booking, so {artist} can see how it is healing.{" "}
            {capital(artist)} is not notified, so send a message if you need
            them.
          </p>
          {checkIn.error ? (
            <p className="tf-hint tf-hint--bad" role="alert">
              {readableError(checkIn.error)}
            </p>
          ) : checkIn.saving ? (
            <p className="tf-cap" role="status">
              Saving…
            </p>
          ) : null}
          {checkIn.error ? null : check === "All good" ? (
            <div role="status">
              <StatusLine tone="paid">Noted for day {notedDay}.</StatusLine>
            </div>
          ) : check === "A bit red" ? (
            <>
              <div role="status">
                <StatusLine tone="waiting">
                  Noted for day {notedDay}.
                </StatusLine>
              </div>
              <p className="tf-sub">
                If you are unsure about how it looks, ask {artist}.
              </p>
              {onMessage ? (
                <Button icon="message" small onClick={message}>
                  Message {artist}
                </Button>
              ) : null}
            </>
          ) : check === "Worried" ? (
            sent ? (
              <>
                <div role="status">
                  <StatusLine tone="paid">Sent to {artist}.</StatusLine>
                </div>
                <p className="tf-sub">
                  If it is hot, swollen or you feel unwell, see a doctor today.
                </p>
                {onMessage ? (
                  <Button icon="message" small onClick={message}>
                    Open conversation
                  </Button>
                ) : null}
              </>
            ) : conversationId ? (
              <>
                <TextField
                  label={`Message to ${artist}`}
                  multiline
                  rows={3}
                  maxLength={400}
                  value={worry}
                  onChange={setWorry}
                  hint="If it is hot, swollen or you feel unwell, see a doctor today."
                />
                {send.error ? (
                  <p className="tf-hint tf-hint--bad" role="alert">
                    {readableError(send.error)}
                  </p>
                ) : null}
                <Button
                  kind="primary"
                  block
                  icon="send"
                  disabled={!worry.trim() || send.isPending}
                  onClick={() => {
                    if (send.isPending) return;
                    send.mutate(
                      {
                        conversationId,
                        content: worry.trim(),
                        messageType: "text",
                      },
                      {
                        onSuccess: () => {
                          setSent(true);
                          void utils.messages.invalidate();
                          void utils.conversations.invalidate();
                        },
                      }
                    );
                  }}
                >
                  {send.isPending ? "Sending…" : `Send to ${artist}`}
                </Button>
              </>
            ) : (
              <p className="tf-sub">
                If it is hot, swollen or you feel unwell, see a doctor today.
              </p>
            )
          ) : null}
        </section>
      ) : (
        <>
          <div className="tf-mb-why">
            <span className="tf-mb-ico" aria-hidden="true">
              <Icon name="sun" size={20} />
            </span>
            <p className="tf-grow">
              All {care.totalDays} days of {artist}&rsquo;s aftercare plan are
              done.
            </p>
          </div>
          {onMessage ? (
            <Button icon="message" block onClick={message}>
              Message {artist}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
