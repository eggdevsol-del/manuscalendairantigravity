import { useId } from "react";
import { formatInTimeZone } from "date-fns-tz";
import type { ClientGlance, GlanceStage } from "@shared/clientGlance";
import type { ConversationSummary } from "@shared/conversationSummary";
import { StatusDot, type Tone } from "../controls";
import { formatAudShort } from "../money";
import { scheduleZone, whenLabel } from "../scheduling";

/* The client card's At a glance strip: the stored facts of where things stand with this client,
   each line shown only when the records have something true to say. The facts' words are fixed and
   come from projects.clientWorkspace (shared/clientGlance). Above them, when there is one, sits the
   AI's summary of the conversation (projects.clientConversationSummary, read on its own so the card
   never waits for it): it takes the place of their quoted first words, and never says money, dates
   or status, which stay with the facts. */

const STAGE: Record<GlanceStage, { words: string; tone: Tone | "accent" }> = {
  request: { words: "Request", tone: "waiting" },
  quoted: { words: "Quoted", tone: "waiting" },
  lapsed: { words: "Quote lapsed", tone: "attention" },
  deposit: { words: "Deposit paid", tone: "paid" },
  booked: { words: "Booked", tone: "paid" },
  done: { words: "Last sitting not marked finished", tone: "attention" },
  finished: { words: "Finished", tone: "accent" },
};

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** "Today", "Tomorrow" or "Yesterday" in lower case, for the middle of a sentence. */
const mid = (words: string) =>
  words.replace(/^(Today|Tomorrow|Yesterday)\b/, w => w.toLowerCase());

/** "just now", "5 minutes ago", "3 hours ago", "yesterday", "2 days ago", "3 weeks ago", else a date:
 *  "14 Oct", with the year when it is not this year's ("14 Oct 2025"). */
export function agoWords(at: number, now: number, timeZone: string): string {
  const gap = Math.max(0, now - at);
  if (gap < MIN) return "just now";
  if (gap < HOUR) return `${plural(Math.floor(gap / MIN), "minute")} ago`;
  if (gap < DAY) return `${plural(Math.floor(gap / HOUR), "hour")} ago`;
  const days = Math.floor(gap / DAY);
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  const zone = scheduleZone(timeZone);
  const year = (t: number) => formatInTimeZone(new Date(t), zone, "yyyy");
  return formatInTimeZone(
    new Date(at),
    zone,
    year(at) === year(now) ? "d MMM" : "d MMM yyyy"
  );
}

/** What is still to pay on the next sitting, as the Sitting sheet says it; nothing without a price. */
function owedWords(next: NonNullable<ClientGlance["next"]>): string | null {
  if (next.remainingCents > 0)
    return `${formatAudShort(next.remainingCents)} still to pay`;
  if (next.paidCents > 0) return "Paid in full";
  return null;
}

export interface GlanceLine {
  key: "idea" | "stage" | "next" | "waiting" | "contact";
  label: string;
  /** One or more lines of plain words. */
  lines: string[];
  /** Quieter lines under them: their own words, what is still owed. */
  quiet?: string[];
  tone?: Tone | "accent";
}

/** The strip's lines in words; a line the facts cannot fill is left out. */
export function glanceLines(
  glance: ClientGlance,
  {
    now,
    firstName,
    timeZone,
    shownNextId = null,
    summarised = false,
  }: {
    now: number;
    firstName: string;
    timeZone: string;
    /** The sitting the card's own Next sitting row already shows: the strip does not repeat it. */
    shownNextId?: number | null;
    /** The AI summary says what they want: their quoted first words give way to it. */
    summarised?: boolean;
  }
): GlanceLine[] {
  const zone = glance.timeZone || glance.next?.timeZone || timeZone;
  const out: GlanceLine[] = [];
  const idea = glance.idea;
  if (idea) {
    const facts = [idea.style, idea.size, idea.placement]
      .filter((v): v is string => !!v)
      .map((v, i) => (i === 0 ? v.charAt(0).toUpperCase() + v.slice(1) : v));
    const lines = facts.length ? [facts.join(" · ")] : [];
    const quiet = idea.firstLine && !summarised ? [`“${idea.firstLine}”`] : [];
    if (lines.length || quiet.length)
      out.push({
        key: "idea",
        // beside the summary, what is left is what their request form says
        label: summarised ? "Their request" : "The idea",
        lines,
        quiet,
      });
  }
  if (glance.stage) {
    const s = STAGE[glance.stage.kind];
    const held =
      glance.stage.kind === "quoted" && glance.stage.heldUntil
        ? `, held until ${mid(whenLabel(glance.stage.heldUntil, zone, now))}`
        : "";
    const owing =
      glance.stage.kind === "finished" ? glance.stage.owingCents || 0 : 0;
    out.push({
      key: "stage",
      label: "Where it stands",
      lines: [
        owing > 0
          ? `${s.words}, ${formatAudShort(owing)} still to pay`
          : `${s.words}${held}`,
      ],
      tone: owing > 0 ? "attention" : s.tone,
    });
  }
  if (glance.next && glance.next.appointmentId !== shownNextId) {
    const owed = owedWords(glance.next);
    // an older server sends no confirmed flag: its next sitting was a booked one
    const unconfirmed = glance.next.confirmed === false;
    out.push({
      key: "next",
      label: "Next sitting",
      lines: [
        whenLabel(glance.next.startsAt, glance.next.timeZone || zone, now),
      ],
      quiet: [unconfirmed ? "Not confirmed yet" : null, owed].filter(
        (v): v is string => !!v
      ),
    });
  }
  const w = glance.waiting;
  const waiting: string[] = [];
  if (w.unsignedForms > 0)
    waiting.push(`${plural(w.unsignedForms, "form")} to sign`);
  if (w.openLink) {
    const tracked = [
      w.openLink.sentAt
        ? `sent ${agoWords(Date.parse(w.openLink.sentAt), now, zone)}`
        : null,
      w.openLink.seenAt
        ? `seen ${agoWords(Date.parse(w.openLink.seenAt), now, zone)}`
        : w.openLink.sentAt
          ? "not opened yet"
          : null,
    ].filter(Boolean);
    waiting.push(
      `Payment link for ${formatAudShort(w.openLink.amountCents)}, not paid yet` +
        (tracked.length ? ` (${tracked.join(", ")})` : "")
    );
  }
  if (w.moveAsked)
    waiting.push(
      `${firstName} asked to move a sitting to ${mid(whenLabel(w.moveAsked.startsAt, zone, now))}`
    );
  if (waiting.length)
    out.push({ key: "waiting", label: "Waiting on", lines: waiting });
  if (glance.lastContact) {
    const who = glance.lastContact.from === "client" ? firstName : "You";
    out.push({
      key: "contact",
      label: "Last contact",
      lines: [
        `${who} wrote last, ${agoWords(Date.parse(glance.lastContact.at), now, zone)}`,
      ],
    });
  }
  return out;
}

/** The AI's summary of the conversation, labelled as written by AI and when. */
export function SummaryBlock({
  summary,
  now,
  timeZone,
}: {
  summary: ConversationSummary;
  now: number;
  timeZone: string;
}) {
  const id = useId();
  const written = Date.parse(summary.writtenAt);
  return (
    <section className="tf-ppl-sum" aria-labelledby={id}>
      <h4 id={id} className="tf-ppl-sum-h">
        Summary of the conversation
      </h4>
      <p className="tf-ppl-sum-idea">{summary.idea}</p>
      {summary.points.length ? (
        <ul className="tf-ppl-sum-points">
          {summary.points.map((point, i) => (
            <li key={i}>{point}</li>
          ))}
        </ul>
      ) : null}
      {summary.next ? (
        <p className="tf-ppl-sum-next">
          <span className="tf-ppl-sum-next-k">Next</span>
          <span>{summary.next}</span>
        </p>
      ) : null}
      <p className="tf-ppl-sum-note">
        Written by AI from your messages, check the thread.
        {Number.isFinite(written)
          ? ` Updated ${agoWords(written, now, timeZone)}.`
          : ""}
      </p>
    </section>
  );
}

/** The At a glance strip, or nothing when the records have nothing to say yet. */
export function GlanceStrip({
  glance,
  name,
  timeZone,
  now = Date.now(),
  shownNextId = null,
  summary = null,
  summaryLoading = false,
}: {
  glance: ClientGlance | null | undefined;
  /** The client's name, for "Mia wrote last". */
  name: string;
  /** The artist's zone when there is no next sitting to carry it. */
  timeZone: string;
  now?: number;
  /** The sitting the card's Next sitting row shows, so the strip does not say it twice. */
  shownNextId?: number | null;
  /** The AI's summary of the conversation; null when there is none, so the facts stand alone. */
  summary?: ConversationSummary | null;
  /** The summary is still being read: a quiet line holds its place. */
  summaryLoading?: boolean;
}) {
  const id = useId();
  if (!glance) return null;
  const firstName =
    name && name !== "Client" ? name.trim().split(/\s+/)[0] : "They";
  const zone = glance.timeZone || timeZone;
  const lines = glanceLines(glance, {
    now,
    firstName,
    timeZone,
    shownNextId,
    summarised: !!summary,
  });
  // the summary is only asked for when their details are open: no idea, no wait for one
  const waitingForSummary = summaryLoading && !summary && !!glance.idea;
  if (!lines.length && !summary && !waitingForSummary) return null;
  return (
    <section
      className="tf-card tf-card--tight tf-ppl-glance"
      aria-labelledby={id}
    >
      <h3 id={id} className="tf-over tf-ppl-glance-h">
        At a glance
      </h3>
      {summary ? (
        <SummaryBlock summary={summary} now={now} timeZone={zone} />
      ) : waitingForSummary ? (
        <p className="tf-ppl-sum-wait" role="status">
          Summarising the conversation…
        </p>
      ) : null}
      {lines.length ? (
        <dl className="tf-ppl-glance-list">
          {lines.map(line => (
            <div
              key={line.key}
              className="tf-ppl-glance-row"
              data-line={line.key}
            >
              <dt
                className="tf-ppl-glance-label"
                // the label runs down beside exactly as many values as the line has
                style={{
                  gridRowEnd: `span ${line.lines.length + (line.quiet?.length ?? 0)}`,
                }}
              >
                {line.label}
              </dt>
              {line.lines.map((text, i) => (
                <dd key={i} className="tf-ppl-glance-value">
                  {line.tone && i === 0 ? <StatusDot tone={line.tone} /> : null}
                  {text}
                </dd>
              ))}
              {(line.quiet ?? []).map((text, i) => (
                <dd
                  key={`q${i}`}
                  className="tf-ppl-glance-value tf-ppl-glance-quiet"
                >
                  {text}
                </dd>
              ))}
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}
