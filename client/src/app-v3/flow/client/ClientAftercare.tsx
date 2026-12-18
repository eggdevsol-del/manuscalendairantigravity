import { useState } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "../controls";
import { Ring } from "../Ring";
import { AftercareSheet } from "./AftercareSheet";
import { careOf } from "./aftercare";
import { artistWord } from "./bookingView";
import "./client.css";

/**
 * The client's aftercare on a project page: today's place in the artist's plan, with the Aftercare
 * sheet behind it. Before a confirmed sitting it shows the plan ahead; for any other sitting not yet
 * finished it shows nothing. With `openOnArrival` (an aftercare check-in's link, ?action=aftercare)
 * the sheet starts open.
 */
export function ClientAftercare({
  appointmentId,
  conversationId,
  artistName,
  caption,
  openOnArrival = false,
}: {
  appointmentId: number;
  conversationId: number | null;
  artistName?: string | null;
  caption?: string | null;
  openOnArrival?: boolean;
}) {
  const [open, setOpen] = useState(openOnArrival);
  const [, go] = useLocation();
  const query = trpc.aftercare.getForBooking.useQuery({ appointmentId });
  if (query.error)
    return (
      <div className="tf-root">
        <div className="tf-card tf-stack" role="alert">
          <p className="tf-sub">Your aftercare could not be loaded.</p>
          <Button small onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      </div>
    );
  if (!query.data?.template) return null;
  const care = careOf({
    phases: query.data.template.phases,
    totalDays: query.data.totalDays,
    daysSince: query.data.daysSince,
    isHealed: query.data.isHealed,
    upcoming: query.data.upcoming,
  });
  const phase = care.phases[care.index];
  return (
    <div className="tf-root">
      <section
        className="tf-card tf-mb-care-card"
        aria-labelledby="tf-mb-care-card"
      >
        <h2 className="tf-over" id="tf-mb-care-card">
          Your aftercare
        </h2>
        <div className="tf-line">
          <Ring
            value={
              care.upcoming ? 0 : care.healed ? 1 : care.day / care.totalDays
            }
            size={60}
            tone="paid"
            label={
              care.upcoming ? "Ahead" : care.healed ? "Done" : `Day ${care.day}`
            }
            title="Healing"
          />
          <div className="tf-grow">
            <div className="tf-mb-strong">
              {care.upcoming
                ? `A ${care.totalDays}-day plan, from the day of your sitting`
                : care.healed
                  ? `All ${care.totalDays} days done`
                  : `Day ${care.day} of ${care.totalDays}${phase ? `, ${phase.label.toLowerCase()}` : ""}`}
            </div>
            {care.upcoming ? (
              <div className="tf-sub">
                Read it before the day, so you know what the first days ask.
              </div>
            ) : phase && !care.healed ? (
              <div className="tf-sub">{phase.instruction}</div>
            ) : null}
          </div>
        </div>
        <Button block onClick={() => setOpen(true)}>
          {care.healed || care.upcoming
            ? "See the aftercare plan"
            : "Today's aftercare"}
        </Button>
      </section>
      <AftercareSheet
        open={open}
        onClose={() => setOpen(false)}
        appointmentId={appointmentId}
        conversationId={conversationId}
        artistName={artistName?.trim() ? artistWord(artistName) : null}
        caption={caption}
        onMessage={
          conversationId ? () => go(`/chat/${conversationId}`) : undefined
        }
      />
    </div>
  );
}
