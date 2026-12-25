import { useEffect, useState } from "react";
import { MESSAGING_BLOCKED } from "@shared/safety";
import { trpc } from "@/lib/trpc";
import { useArtistWallpaper } from "../../design/wallpaper";
import { Button, Card, Row, StatusDot } from "../controls";
import { Icon, type IconName } from "../icons";
import { AvatarOrb } from "../Ring";
import { FlowSheet } from "../Sheet";
import { undoPill } from "../Toast";
import { ReportForm, useMyReports } from "./ReportForm";
import { firstName, type Pin, type Side } from "./threadData";

export interface ArtistTools {
  /** Opens the Quote sheet for this person. */
  onQuote: () => void;
  /** Opens Create promo. Left out when the person is not a client of the artist. */
  onPromo?: () => void;
  /** An offer the client asked about: book with it, or review the quote made with it. */
  offer?: { label: string; onClick: () => void; disabled?: boolean } | null;
}

export interface InfoSheetProps {
  open: boolean;
  onClose: () => void;
  conversationId: number;
  side: Side;
  name: string;
  avatar?: string | null;
  otherUserId?: string | null;
  pin: Pin;
  /** The way to the booking: My booking for the client, the project page for the artist. */
  bookingHref?: string | null;
  blockedByMe: boolean;
  messagingBlocked: boolean;
  /** Ask the thread to read the block state again. */
  onBlockChange: () => void;
  /** The artist's own tools; left out for a client. */
  tools?: ArtistTools | null;
  /** Rows of their own for the artist: the client card and the next sitting. */
  onClientCard?: (() => void) | null;
  onSitting?: (() => void) | null;
}

function Lead({ icon }: { icon: IconName }) {
  return (
    <span className="tf-thr-info-icon" aria-hidden="true">
      <Icon name={icon} size={20} />
    </span>
  );
}

/**
 * The artist's wallpaper while a client has this sheet open, only when the artist shares it
 * (artistSettings.getPublicByArtistId answers null otherwise); the client's own comes back on close.
 */
function ArtistWallpaper({ artistId }: { artistId: string }) {
  const settings = trpc.artistSettings.getPublicByArtistId.useQuery(
    { artistId },
    { staleTime: 60_000 }
  );
  useArtistWallpaper(settings.data?.wallpaper);
  return null;
}

/**
 * About this conversation: who it is with, the way to their booking, the artist's tools, and Report
 * and Block. The words about blocking are the app's own: they never say who blocked whom, and they
 * say what a block does not touch (bookings, payments, this conversation).
 */
export function InfoSheet(props: InfoSheetProps) {
  const {
    open,
    onClose,
    conversationId,
    side,
    name,
    avatar,
    otherUserId,
    pin,
    bookingHref,
    blockedByMe,
    messagingBlocked,
    onBlockChange,
    tools,
    onClientCard,
    onSitting,
  } = props;
  const first = firstName(name);
  const [reporting, setReporting] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  // the caller's own reports here, so the Report card remembers them after a reload
  const reports = useMyReports(conversationId, open);
  const whole = reports.find(r => r.messageId == null) || null;
  const reportedNote = whole
    ? `You reported this conversation earlier. ${whole.reviewed ? "We have reviewed your report." : "We review reports within 24 hours."}`
    : reports.length
      ? `You reported a message in this conversation earlier. ${reports[0].reviewed ? "We have reviewed your report." : "We review reports within 24 hours."}`
      : null;
  // the artist's own hold setting decides what a quote does to its dates
  const settings = trpc.artistSettings.get.useQuery(undefined, {
    enabled: open && !!tools,
  });
  const holdHours = (
    settings.data as { quoteHoldHours?: number | null } | undefined
  )?.quoteHoldHours;
  // a promo is offered only where offers are switched on; unread, the server's own refusal is plain
  const offers = trpc.offers.list.useQuery(undefined, {
    enabled: open && !!tools?.onPromo,
  });
  const promos = offers.data ? offers.data.enabled : offers.isError;
  const block = trpc.safety.block.useMutation();
  const unblock = trpc.safety.unblock.useMutation();
  useEffect(() => {
    if (!open) return;
    setReporting(false);
    setConfirmBlock(false);
    block.reset();
    unblock.reset();
  }, [open]);

  const doUnblock = async (quiet?: boolean) => {
    if (!otherUserId) return;
    try {
      await unblock.mutateAsync({ userId: otherUserId });
      onBlockChange();
      return quiet ? undefined : { ok: true };
    } catch {
      onBlockChange();
      return {
        ok: false,
        error: "We couldn’t unblock this person. Please try again.",
      };
    }
  };
  const doBlock = async () => {
    if (!otherUserId) return;
    try {
      await block.mutateAsync({ userId: otherUserId });
      setConfirmBlock(false);
      onBlockChange();
      // blocking can be taken back on the server, so the pill's Undo unblocks
      undoPill(
        `${first} is blocked`,
        () => {
          void doUnblock(true);
        },
        { undone: `${first} is unblocked`, tone: "attention" }
      );
    } catch {
      /* the error is shown on the card */
    }
  };

  return (
    <FlowSheet
      open={open}
      onClose={() => onClose()}
      bare
      label="About this conversation"
    >
      {open && side === "client" && otherUserId ? (
        <ArtistWallpaper artistId={otherUserId} />
      ) : null}
      <div className="tf-thr-info">
        <div className="tf-thr-info-head">
          <AvatarOrb name={name} src={avatar} size={64} />
          <h2 className="tf-title">{name}</h2>
          <p className="tf-sub tf-thr-info-pin">
            {pin.tone ? <StatusDot tone={pin.tone} /> : null}
            {pin.text}
          </p>
        </div>

        {bookingHref || onClientCard || onSitting ? (
          <Card flush className="tf-thr-info-rows">
            {side === "artist" && onClientCard ? (
              <Row
                lead={<Lead icon="user" />}
                title="Client card"
                sub="Spend, notes and sittings"
                chevron
                onClick={onClientCard}
              />
            ) : null}
            {side === "artist" && onSitting ? (
              <Row
                lead={<Lead icon="calendar" />}
                title="Next sitting"
                sub={pin.calendar ? pin.text : undefined}
                chevron
                onClick={onSitting}
              />
            ) : null}
            {bookingHref ? (
              <Row
                lead={<Lead icon={side === "client" ? "home" : "box"} />}
                title={
                  side === "client" ? "My booking" : "Project and payments"
                }
                sub={
                  side === "client" ? pin.text : "Sittings, forms and payments"
                }
                chevron
                href={bookingHref}
              />
            ) : null}
          </Card>
        ) : null}

        {tools ? (
          <Card className="tf-thr-info-card" aria-label="Your tools">
            <h3 className="tf-thr-info-h">Book {first} in</h3>
            {messagingBlocked ? (
              <p className="tf-sub" role="note">
                {blockedByMe
                  ? `Unblock ${first} to book them in${promos ? " or send a promo" : ""}.`
                  : `Booking in${promos ? " and promos are" : " is"} off because messaging is off with this person.`}{" "}
                Existing bookings are kept.
              </p>
            ) : (
              <p className="tf-sub">
                {holdHours
                  ? `A quote holds its dates for ${holdHours} hours. If the deposit is not paid by then, the dates are free again.`
                  : "A quote holds no dates until the deposit is paid."}
              </p>
            )}
            <div className="tf-thr-info-tools">
              {tools.offer ? (
                <Button
                  icon="tag"
                  disabled={tools.offer.disabled}
                  onClick={tools.offer.onClick}
                >
                  {tools.offer.label}
                </Button>
              ) : null}
              <Button
                kind="primary"
                icon="edit"
                disabled={messagingBlocked}
                onClick={tools.onQuote}
              >
                Book in
              </Button>
              {tools.onPromo && promos ? (
                <Button
                  icon="star"
                  disabled={messagingBlocked}
                  onClick={tools.onPromo}
                >
                  Create promo
                </Button>
              ) : null}
            </div>
          </Card>
        ) : null}

        <Card className="tf-thr-info-card">
          {reporting ? (
            <ReportForm
              target={{ conversationId }}
              subject={first}
              onCancel={() => setReporting(false)}
              onDone={() => setReporting(false)}
              autoFocus={false}
            />
          ) : (
            <div className="tf-line tf-line--between tf-thr-info-line">
              <div className="tf-grow">
                <h3 className="tf-thr-info-h">Report {first}</h3>
                <p className="tf-sub">
                  Tell us if something is wrong. To report one message, use
                  Report under it in the conversation.
                </p>
                {reportedNote ? (
                  <p className="tf-thr-fine" role="note">
                    {reportedNote}
                  </p>
                ) : null}
              </div>
              <Button small icon="flag" onClick={() => setReporting(true)}>
                Report
              </Button>
            </div>
          )}
        </Card>

        <Card className="tf-thr-info-card">
          {confirmBlock ? (
            <div className="tf-thr-info-block">
              <h3 className="tf-thr-info-h">Block {first}?</h3>
              <p className="tf-sub">
                You and {first} won’t be able to message each other or send each
                other new requests or quotes. Their messages and photos here are
                hidden from you. They are not told that you blocked them.
              </p>
              <p className="tf-sub">
                Neither of you gets alerts from the other, even when a booking
                is made, moved or cancelled. Those changes still show on the
                booking, so check it here.
                {tools ? " You still get alerts when you are paid." : ""}
              </p>
              <p className="tf-sub">
                Blocking does not cancel or hide existing bookings, payments or
                this conversation. To cancel a booking, do that from the booking
                itself.
              </p>
              {block.error ? (
                <p className="tf-thr-fine tf-thr-bad" role="alert">
                  {block.error.message ||
                    "We couldn’t block this person. Please try again."}
                </p>
              ) : null}
              <div className="tf-thr-card-actions tf-thr-card-actions--fill">
                <Button kind="quiet" onClick={() => setConfirmBlock(false)}>
                  Not now
                </Button>
                <Button
                  className="tf-thr-danger"
                  icon="block"
                  disabled={block.isPending || !otherUserId}
                  onClick={() => void doBlock()}
                >
                  {block.isPending ? "Blocking…" : `Block ${first}`}
                </Button>
              </div>
            </div>
          ) : blockedByMe ? (
            <div className="tf-line tf-line--between tf-thr-info-line">
              <div className="tf-grow">
                <h3 className="tf-thr-info-h">{first} is blocked</h3>
                <p className="tf-sub">
                  Neither of you can send messages here or gets alerts from the
                  other. Bookings and payments stay as they are, and changes
                  still show on the booking.
                </p>
              </div>
              <Button
                small
                kind="primary"
                disabled={unblock.isPending || !otherUserId}
                aria-label={`Unblock ${first}`}
                onClick={() => void doUnblock()}
              >
                {unblock.isPending ? "Unblocking…" : "Unblock"}
              </Button>
            </div>
          ) : (
            <div className="tf-line tf-line--between tf-thr-info-line">
              <div className="tf-grow">
                <h3 className="tf-thr-info-h">Block {first}</h3>
                <p className="tf-sub">
                  {messagingBlocked
                    ? `${MESSAGING_BLOCKED} Bookings and payments already made stay as they are.`
                    : "Stops messages both ways. Bookings and payments already made stay as they are."}
                </p>
              </div>
              <Button
                small
                icon="block"
                disabled={!otherUserId}
                aria-label={`Block ${first}`}
                onClick={() => setConfirmBlock(true)}
              >
                Block
              </Button>
            </div>
          )}
          {unblock.error ? (
            <p className="tf-thr-fine tf-thr-bad" role="alert">
              {unblock.error.message ||
                "We couldn’t unblock this person. Please try again."}
            </p>
          ) : null}
        </Card>
      </div>
    </FlowSheet>
  );
}
