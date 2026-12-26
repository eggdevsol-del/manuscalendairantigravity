import { TourHelp } from "@/components/tooltip-tour/TourHelp";
import { useReadReceipts } from "@/features/chat/hooks/useReadReceipts";
import { hasReadMessage } from "@/features/chat/readReceipt";
import {
  ConversationOfferCard,
  activeThreadOffer,
  offerStatusLabel,
  offerThreadStatus,
  useOfferClock,
  type ThreadOffer,
} from "../components/ConversationOffer";
import { nextProjectSitting } from "../data/projectProgress";
import { MESSAGING_BLOCKED } from "@shared/safety";
import { EditBookingModal } from "@/components/modals/EditBookingModal";
import { ConversationContext } from "../design/ConversationContext";
import { ClientPromotion } from "../components/ClientPromotion";
import { QuoteSheetHost, openQuote, type QuoteOpen } from "../flow/quote";
import { openSitting } from "../flow/sitting";
import { ClientCard } from "../flow/people";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useChatController } from "@/features/chat/useChatController";
import { BookingWizardContent } from "@/features/booking/BookingWizardContent";
import { trpc } from "@/lib/trpc";
import { SessionPlanCheckoutSheet } from "./Checkout";
import { money } from "@/features/workspace/bookingPresentation";
import {
  conversationMedia,
  messageText,
  objectFromJson,
} from "../data/messagePresentation";
import {
  AvatarOrb,
  Button,
  FlowSheet,
  Icon,
  IconButton,
  StatusDot,
  TopBar,
} from "../flow";
import {
  CardFrame,
  Composer,
  FormsReminderLine,
  InfoSheet,
  MovedLine,
  WaitlistOfferCard,
  InviteCard,
  LegacyBookingCard,
  PaymentRequestCard,
  PhotoMessage,
  PhotoSet,
  Pill,
  PlanCard,
  ReportSheet,
  RequestCard,
  RescheduleCard,
  RescheduleDepositCard,
  clockTime,
  firstName,
  isOwnMessage,
  isWritten,
  kindOf,
  layoutStream,
  offerLineKind,
  pinnedLine,
  quickReplies,
  when,
  type MessageKind,
  type ReportChoice,
  type RequestSummary,
} from "../flow/thread";

/**
 * One conversation, for the artist and the client alike: a frosted header with the next thing that
 * matters, the stream (words, photos, every booking and payment card the server writes), quick words
 * and the message box. Also shown inside a booking's Messages tab.
 */
export function Thread({
  id,
  initialDraft = "",
}: {
  id: number;
  initialDraft?: string;
}) {
  const c = useChatController(id);
  useReadReceipts(id, c.user?.id, c.messages);
  const [, go] = useLocation();
  const utils = trpc.useUtils();
  const side = c.isArtist ? "artist" : "client";
  const merchant = c.user?.role === "merchant";
  const other = c.conversation?.otherUser;
  const name = c.otherUserName;
  const first = firstName(name);

  /* ---------------------------------------------------------------- offers */
  const offerQuery = trpc.offers.conversation.useQuery(
    { conversationId: id },
    {
      enabled: id > 0 && ["artist", "client"].includes(c.user?.role || ""),
      refetchInterval: 3000,
    }
  );
  const now = useOfferClock();
  const offers: ThreadOffer[] = offerQuery.data?.offers || [];
  const activeOffer = activeThreadOffer(offers, now);
  const [offerSheet, setOfferSheet] = useState<ThreadOffer | null>(null);
  const [confirmOfferDecline, setConfirmOfferDecline] = useState(false);
  const [offerCheckout, setOfferCheckout] = useState<number | null>(null);
  const [offerScrolled, setOfferScrolled] = useState(false);
  const offerTop = useRef<HTMLDivElement>(null);
  const declineOffer = trpc.offers.declineConversation.useMutation({
    onSuccess: () => {
      setOfferSheet(null);
      refresh();
    },
  });
  useEffect(() => {
    const root = c.viewportRef.current;
    const target = offerTop.current;
    if (
      !root ||
      !target ||
      !activeOffer ||
      typeof IntersectionObserver === "undefined"
    ) {
      setOfferScrolled(false);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) =>
        setOfferScrolled(
          !entry.isIntersecting &&
            entry.boundingClientRect.bottom <= (entry.rootBounds?.top || 0)
        ),
      { root }
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [activeOffer?.id, c.messagesLoading]);
  function bookWithOffer(offer: ThreadOffer) {
    setOfferSheet(null);
    setInfoOpen(false);
    c.setSelectedProposal(null);
    openQuote({ conversationId: id, offer });
  }
  function offerCard(offer: ThreadOffer) {
    return (
      <CardFrame label="Offer">
        <ConversationOfferCard
          offer={offer}
          now={now}
          isArtist={c.isArtist}
          busy={declineOffer.isPending}
          onBook={() => bookWithOffer(offer)}
          onReview={() => {
            if (offer.planId) {
              setOfferSheet(null);
              setOfferCheckout(offer.planId);
            }
          }}
          onDecline={() => {
            setConfirmOfferDecline(true);
            setOfferSheet(offer);
          }}
          timeZone={artistZone}
        />
      </CardFrame>
    );
  }

  /* ---------------------------------------------------------------- the booking behind the conversation */
  const project = trpc.projects.summary.useQuery(
    { conversationId: id },
    { enabled: id > 0 && !!c.user && !merchant }
  );
  /** The artist's saved zone: their own clock here, and an offer's deadline for both people. */
  const artistZone = project.data?.artistTimeZone;
  const sessions = project.data?.sessions || [];
  const plans = project.data?.plans || [];
  const next = nextProjectSitting(sessions, now);
  const nowDate = new Date(now);
  const pin = pinnedLine({
    side,
    sessions,
    plans,
    next,
    offerName: activeOffer?.rules.name,
    clientName: name,
    artistZone,
    now: nowDate,
  });

  const appliedDraft = useRef("");
  useEffect(() => {
    if (initialDraft && appliedDraft.current !== initialDraft) {
      appliedDraft.current = initialDraft;
      c.setMessageText(current =>
        current ? `${current}\n${initialDraft}` : initialDraft
      );
    }
  }, [initialDraft, c.setMessageText]);

  /* ---------------------------------------------------------------- sheets and tools */
  const [notesDraft, setNotesDraft] = useState("");
  const [infoOpen, setInfoOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [promoOpen, setPromoOpen] = useState(false);
  const [booking, setBooking] = useState(false);
  const [editingAppointment, setEditingAppointment] = useState<any>(null);
  const [proposalError, setProposalError] = useState("");
  const [loadingEdit, setLoadingEdit] = useState(false);
  const [reportRun, setReportRun] = useState<ReportChoice[] | null>(null);
  const declineLegacy = trpc.messages.declineProposal.useMutation({
    onSuccess: () => {
      refresh();
      c.setSelectedProposal(null);
      setBooking(false);
    },
  });
  async function editLegacyBooking() {
    if (loadingEdit) return;
    setLoadingEdit(true);
    setProposalError("");
    try {
      const rows = await utils.appointments.getByConversation.fetch(id);
      const meta = c.selectedProposal?.metadata;
      const ids = Array.isArray(meta?.appointmentIds)
        ? meta.appointmentIds
        : [meta?.appointmentId || meta?.id];
      const appointment = rows.find(row => ids.includes(row.id));
      if (!appointment) {
        setProposalError(
          "This quote has no sitting to edit. Withdraw it and send a new quote from Book."
        );
        return;
      }
      setBooking(false);
      setEditingAppointment(appointment);
    } catch (error) {
      setProposalError(
        error instanceof Error
          ? error.message
          : "Couldn’t load the booking. Try again."
      );
    } finally {
      setLoadingEdit(false);
    }
  }

  /* ---------------------------------------------------------------- blocking */
  const safety = trpc.safety.conversationStatus.useQuery(
    { conversationId: id },
    { enabled: id > 0 && !!c.user }
  );
  const blockedByMe = !!safety.data?.blockedByMe;
  const messagingBlocked = !!safety.data?.messagingBlocked;
  const [showBlocked, setShowBlocked] = useState(false);
  const unblock = trpc.safety.unblock.useMutation({
    onSuccess: () => void safety.refetch(),
  });

  const sendError = c.sendMessageMutation.error;
  const sharedMedia = conversationMedia(c.messages || []);
  const refresh = () => {
    void utils.offers.conversation.invalidate({ conversationId: id });
    void utils.sessionPlans.getByConversation.invalidate({
      conversationId: id,
    });
    void utils.messages.list.invalidate({ conversationId: id });
    void utils.projects.summary.invalidate({ conversationId: id });
    void utils.appointments.getByConversation.invalidate(id);
  };

  /* ---------------------------------------------------------------- the stream */
  const messages = c.messages || [];
  // a signed-out request nobody has claimed yet: replies are emailed as a link, not pushed
  const linkUnopened =
    c.isArtist &&
    !!c.conversation &&
    !c.conversation.clientId &&
    !!c.conversation.leadId;
  const told = trpc.sessionPlans.clientNotEmailed.useQuery(
    { conversationId: id },
    { enabled: id > 0 && linkUnopened, retry: false }
  );
  // asked again once anything new is saved here: a message, a photo, a quote or a reminder
  const lastSaved = messages.reduce((last, m) => Math.max(last, m.id), 0);
  const refetchTold = told.refetch;
  useEffect(() => {
    if (linkUnopened && lastSaved > 0) void refetchTold();
  }, [linkUnopened, lastSaved, refetchTold]);
  // a signed-in client's request is their own message: drawn as its card, except while the artist has
  // it folded away with the rest of what someone they blocked wrote
  const clientId =
    side === "artist" && blockedByMe && !showBlocked
      ? null
      : c.conversation?.clientId;
  const kinds = useMemo(
    () => new Map(messages.map(m => [m.id, kindOf(m, { clientId })] as const)),
    [messages, clientId]
  );
  const kindFor = (m: (typeof messages)[number]): MessageKind =>
    kinds.get(m.id) || kindOf(m, { clientId });
  const entries = layoutStream(messages, nowDate, m => isWritten(kindFor(m)));
  // only the newest balance request for a sitting can be paid from the thread
  const latestRequest = new Map<number, number>();
  for (const m of messages) {
    const k = kindFor(m);
    if (k.kind === "payreq") latestRequest.set(k.bookingId, m.id);
  }
  const canQuote = side === "artist" && !messagingBlocked && !!project.data;
  /** The quotes made after a message: an earlier one answered something else. */
  const quotesSince = (m: (typeof messages)[number]) => {
    const asked = when(m.createdAt)?.getTime() ?? 0;
    return plans.filter(p => (when(p.createdAt)?.getTime() ?? 0) >= asked);
  };
  /** Quote one request: its own words, and the lead or signed-in request the quote answers. */
  const quoteRequest = (
    m: (typeof messages)[number],
    summary: RequestSummary
  ): QuoteOpen => {
    const meta = objectFromJson(m.metadata);
    const consultationId = Number(meta.consultationId) || null;
    const leadId =
      Number(meta.leadId) ||
      (consultationId ? null : c.conversation?.leadId) ||
      null;
    const fact = (label: string) =>
      summary.facts.find(f => f.label === label)?.value;
    return {
      conversationId: id,
      leadId,
      consultationId: leadId ? null : consultationId,
      request: {
        projectDescription: summary.idea,
        estimatedSize: fact("Size"),
        placement: fact("Placement"),
      },
    };
  };
  /** Quote from the top bar or the tools: for their newest request, unless it was already booked. */
  const quoteThem = () => {
    c.setSelectedProposal(null);
    for (const m of [...messages].reverse()) {
      const k = kindFor(m);
      if (k.kind === "legacy") break;
      if (k.kind !== "request") continue;
      if (quotesSince(m).some(p => ["accepted", "refunded"].includes(p.status)))
        break;
      openQuote(quoteRequest(m, k.summary));
      return;
    }
    openQuote({ conversationId: id });
  };
  const replies = merchant
    ? []
    : quickReplies({
        side,
        next,
        pendingQuote: plans.some(
          p => p.status === "pending" && p.requiresDeposit
        ),
        balanceDue: pin.text.startsWith("Balance due"),
        artistZone,
        now: nowDate,
      });

  function body(m: (typeof messages)[number], k: MessageKind, own: boolean) {
    const metadata = objectFromJson(m.metadata);
    const text = m.messageType === "text" ? m.content : messageText(m.content);
    // waitlist lines with cards of their own (kindOf reads them as pills)
    const line = offerLineKind(m);
    if (line?.kind === "waitoffer")
      return (
        <WaitlistOfferCard metadata={metadata} side={side} onChange={refresh} />
      );
    if (line?.kind === "moved")
      return <MovedLine text={text} metadata={metadata} conversationId={id} />;
    switch (k.kind) {
      case "reschedule":
        return <RescheduleCard id={k.requestId} onChange={refresh} />;
      case "plan":
        return (
          <PlanCard
            id={k.planId}
            conversationId={id}
            side={side}
            otherName={name}
          />
        );
      case "promo": {
        const offer = offers.find(o => o.id === k.offerId);
        return offer && offer.id !== activeOffer?.id ? (
          offerCard(offer)
        ) : (
          <Pill text={text} />
        );
      }
      case "invite":
        return <InviteCard metadata={metadata} own={own} onChange={refresh} />;
      case "legacy":
        return (
          <LegacyBookingCard
            conversationId={id}
            metadata={metadata}
            side={side}
            onReview={() => {
              c.handleViewProposal(m, metadata);
              setBooking(true);
            }}
          />
        );
      case "payreq":
        return (
          <PaymentRequestCard
            conversationId={id}
            metadata={metadata}
            readBy={m.readBy}
            side={side}
            clientId={c.conversation?.clientId}
            otherName={name}
            current={latestRequest.get(k.bookingId) === m.id}
          />
        );
      case "resdeposit":
        return (
          <RescheduleDepositCard
            conversationId={id}
            metadata={metadata}
            text={text}
          />
        );
      case "request":
        return (
          <RequestCard
            summary={k.summary}
            side={side}
            clientName={side === "artist" ? name : c.user?.name || ""}
            onQuote={
              canQuote && !quotesSince(m).length
                ? () => openQuote(quoteRequest(m, k.summary))
                : undefined
            }
          />
        );
      case "grid":
        return <PhotoSet urls={k.urls} label={k.label} />;
      case "photo":
        return (
          <PhotoMessage
            url={k.url}
            caption={k.caption}
            label={
              own
                ? "Your photo, open full size"
                : `Photo from ${first}, open full size`
            }
          />
        );
      case "pill":
        return <Pill text={text} />;
      case "forms":
        return (
          <FormsReminderLine
            text={text}
            metadata={metadata}
            side={side}
            conversationId={id}
          />
        );
      default:
        return (
          <div className="tf-thr-bubble">
            {m.messageType === "image" ? "This image is unavailable." : text}
          </div>
        );
    }
  }

  function preview(m: (typeof messages)[number]): string {
    const k = kindFor(m);
    if (k.kind === "photo") return "Photo";
    if (k.kind === "grid") return k.label;
    const t = m.content.replace(/\s+/g, " ").trim();
    return t.length > 44 ? `${t.slice(0, 42)}…` : t || "Message";
  }

  const head = (
    <div className="tf-thr-head">
      <TopBar
        back="/conversations"
        right={
          <>
            {side === "artist" && !messagingBlocked && !merchant ? (
              <Button
                kind="primary"
                small
                className="tf-thr-quote"
                aria-label={`Quote ${first}`}
                onClick={quoteThem}
              >
                Quote
              </Button>
            ) : null}
            {c.conversation ? (
              <IconButton
                icon="info"
                glass
                label="Conversation tools"
                onClick={() => setInfoOpen(true)}
              />
            ) : null}
            <TourHelp />
          </>
        }
      />
      {merchant ? (
        <div className="tf-thr-who">
          <AvatarOrb name={name} src={other?.avatar} size={40} />
          <span className="tf-thr-who-main">
            <span className="tf-thr-who-name tf-clip">{name}</span>
          </span>
        </div>
      ) : (
        <button
          type="button"
          className="tf-thr-who"
          aria-label={`${name}, ${pin.text}. ${side === "client" ? "Open my booking" : pin.sessionId ? "Open the sitting" : "Open the project"}`}
          onClick={() => {
            if (side === "artist" && pin.sessionId) {
              const s = sessions.find(x => x.id === pin.sessionId);
              openSitting({
                appointmentId: pin.sessionId,
                conversationId: id,
                startsAt: s?.startsAt,
              });
            } else
              go(
                `/projects/${id}${pin.sessionId ? `?session=${pin.sessionId}` : ""}`
              );
          }}
        >
          <AvatarOrb name={name} src={other?.avatar} size={40} />
          <span className="tf-thr-who-main">
            <span className="tf-thr-who-name tf-clip">{name}</span>
            <span className="tf-thr-who-pin">
              {pin.tone ? (
                <StatusDot tone={pin.tone} />
              ) : pin.calendar ? (
                <Icon name="calendar" size={14} />
              ) : null}
              <span>{pin.text}</span>
            </span>
          </span>
          <span className="tf-thr-who-go" aria-hidden="true">
            <Icon name="forward" size={18} />
          </span>
        </button>
      )}
      {activeOffer && offerScrolled ? (
        <button
          type="button"
          className="tf-thr-offer-strip"
          aria-label={`View the ${activeOffer.rules.name} offer`}
          onClick={() => {
            setConfirmOfferDecline(false);
            setOfferSheet(activeOffer);
          }}
        >
          <Icon name="tag" size={18} />
          <span className="tf-grow">
            <b>
              {activeOffer.rules.name},{" "}
              {activeOffer.rules.valueType === "percentage"
                ? `${activeOffer.rules.value}% off`
                : money(activeOffer.remainingValue, activeOffer.rules.currency)}
            </b>
            <small>
              {offerStatusLabel(offerThreadStatus(activeOffer, now))}
            </small>
          </span>
          <Icon name="forward" size={18} />
        </button>
      ) : null}
    </div>
  );

  const loading = c.messagesLoading || c.convLoading;
  const loadError = c.conversationError || c.messagesError;
  const stream = (
    <div
      className="tf-thr-stream"
      ref={c.viewportRef}
      onScroll={c.handleScroll}
      role="log"
      aria-label="Messages"
      tabIndex={0}
    >
      {/* the inner column is what useMessageScroll watches grow (photos and cards load late) */}
      <div className="v3-message-stream tf-thr-flow">
        {loading ? (
          <p className="tf-thr-start" role="status">
            Loading the conversation…
          </p>
        ) : null}
        {loadError ? (
          <div className="tf-thr-pill" role="alert">
            <span>This conversation couldn’t load.</span>
            <button
              type="button"
              className="tf-thr-link"
              onClick={() => {
                refresh();
                void utils.conversations.getById.invalidate(id);
              }}
            >
              Try again
            </button>
          </div>
        ) : null}
        {activeOffer ? (
          <div ref={offerTop} className="tf-thr-msg tf-thr-msg--card">
            {offerCard(activeOffer)}
          </div>
        ) : null}
        {offerQuery.error ? (
          <div className="tf-thr-pill" role="alert">
            <span>Offer details couldn’t load.</span>
            <button
              type="button"
              className="tf-thr-link"
              onClick={() => void offerQuery.refetch()}
            >
              Try again
            </button>
          </div>
        ) : null}
        {c.hasOlderMessages ? (
          <Button
            small
            kind="quiet"
            className="tf-thr-older"
            disabled={c.loadingOlderMessages}
            onClick={() => {
              c.setScrollIntent("USER_READING_HISTORY");
              void c.loadOlderMessages();
            }}
          >
            {c.loadingOlderMessages
              ? "Loading older messages…"
              : "Load older messages"}
          </Button>
        ) : !loading && !loadError && messages.length ? (
          <p className="tf-thr-start">Your conversation with {name}</p>
        ) : null}
        {c.olderMessagesError ? (
          <p className="tf-thr-pill" role="alert">
            {c.olderMessagesError}
          </p>
        ) : null}
        {!loading && !loadError && !messages.length ? (
          <div className="tf-thr-pill">
            <span>
              Nothing here yet. Say hello. Your booking details stay together
              with your messages.
            </span>
          </div>
        ) : null}
        {entries.map(entry => {
          if (entry.kind === "day")
            return (
              <div key={entry.key} className="tf-thr-day">
                {entry.label}
              </div>
            );
          const m = entry.message;
          const k = kindFor(m);
          const own = isOwnMessage(k, m.senderId, c.user?.id, side);
          const written = isWritten(k);
          const folded = written && !own && blockedByMe && !showBlocked;
          const last = entry.run[entry.run.length - 1];
          const at = last ? when(last.createdAt) : null;
          const foot = entry.endsRun ? (
            <div className={own ? "tf-thr-time is-mine" : "tf-thr-time"}>
              {at ? <span>{clockTime(at)}</span> : null}
              {own ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {last.id <= 0
                      ? "Sending…"
                      : hasReadMessage(last.readBy, c.otherUserId)
                        ? "Read"
                        : "Sent"}
                  </span>
                </>
              ) : !folded && entry.run.some(r => r.id > 0) ? (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    className="tf-thr-report-link"
                    aria-label={
                      entry.run.length > 1
                        ? "Report one of these messages"
                        : "Report this message"
                    }
                    onClick={() =>
                      setReportRun(
                        entry.run
                          .filter(r => r.id > 0)
                          .map(r => ({ messageId: r.id, text: preview(r) }))
                      )
                    }
                  >
                    Report
                  </button>
                </>
              ) : null}
            </div>
          ) : null;
          if (folded) {
            if (!entry.endsRun) return null;
            return (
              <div key={entry.key} className="tf-thr-msg">
                <div className="tf-thr-bubble tf-thr-bubble--hidden">
                  Hidden because you blocked {name}.{" "}
                  <button
                    type="button"
                    className="tf-thr-link"
                    onClick={() => setShowBlocked(true)}
                  >
                    Show messages
                  </button>
                </div>
                {foot}
              </div>
            );
          }
          const promoCard =
            k.kind === "promo" &&
            k.offerId !== activeOffer?.id &&
            offers.some(o => o.id === k.offerId);
          const offerLine = offerLineKind(m)?.kind;
          const pill =
            offerLine !== "waitoffer" &&
            (k.kind === "pill" ||
              k.kind === "forms" ||
              (k.kind === "promo" && !promoCard));
          const card = !written && !pill;
          return (
            <Fragment key={entry.key}>
              <div
                className={[
                  "tf-thr-msg",
                  card && "tf-thr-msg--card",
                  pill && "tf-thr-msg--pill",
                  own ? "is-mine" : "is-theirs",
                ]
                  .filter(Boolean)
                  .join(" ")}
                data-message-id={m.id}
              >
                {body(m, k, own)}
              </div>
              {foot}
            </Fragment>
          );
        })}
      </div>
    </div>
  );

  const sendErrorText =
    sendError && !messagingBlocked
      ? sendError.message === MESSAGING_BLOCKED
        ? MESSAGING_BLOCKED
        : (sendError.data as { code?: string } | null | undefined)?.code ===
            "PRECONDITION_FAILED"
          ? sendError.message
          : c.sendMessageMutation.variables?.messageType === "image"
            ? "Couldn’t send the photo. Choose it again to retry."
            : "Couldn’t send. Your message is still here, try again."
      : null;

  return (
    <div
      data-tour-surface="Message thread"
      className={`tf-root tf-thread ${c.isArtist && c.conversation?.clientId ? "tf-thread--context" : ""}`}
    >
      <div className="tf-thr-main">
        {head}
        {stream}
        {linkUnopened ? (
          <p
            className="tf-thr-fine"
            role="note"
            style={{ padding: "8px 16px 0" }}
          >
            {told.data?.emailOff ? (
              <>
                {first === "them" ? "They haven’t" : `${first} hasn’t`} opened
                their link yet. You can still reply or send a quote, but Tattoi
                can’t send email right now, so contact them yourself.
              </>
            ) : told.data?.notEmailed ? (
              <>
                Your last message or quote is saved, but we could not email them
                about it: their address has had all the emails we send it in a
                day. Contact them yourself.
              </>
            ) : (
              <>
                {first === "them" ? "They haven’t" : `${first} hasn’t`} opened
                their link yet. You can still reply or send a quote, and we’ll
                email them a link to read it.
              </>
            )}
          </p>
        ) : null}
        <Composer
          id={id}
          name={first === "them" ? name : first}
          value={c.messageText}
          onChange={c.setMessageText}
          onSend={() => {
            if (!c.sendMessageMutation.isPending) c.handleSendMessage();
          }}
          sending={c.sendMessageMutation.isPending}
          onPhoto={c.handleImageUpload}
          onSendPhoto={c.handleSendPhoto}
          uploading={c.uploadingImage}
          replies={replies}
          messagingBlocked={messagingBlocked}
          blockedByMe={blockedByMe}
          onUnblock={
            c.otherUserId && !unblock.isPending
              ? () => unblock.mutate({ userId: c.otherUserId! })
              : undefined
          }
          error={sendErrorText}
        />
      </div>
      {c.isArtist && c.conversation?.clientId ? (
        <div className="tf-thr-context">
          <ConversationContext
            id={id}
            clientId={c.conversation.clientId}
            draft={notesDraft}
            onDraftChange={setNotesDraft}
            media={sharedMedia}
          />
        </div>
      ) : null}

      <FlowSheet
        open={!!c.confirmDialog}
        onClose={() => c.handleConfirmDialogCancel()}
        title={c.confirmDialog?.title || "Confirm change"}
      >
        {c.confirmDialog ? (
          <div className="tf-stack">
            <p className="tf-sub">{c.confirmDialog.body}</p>
            <Button
              kind="primary"
              big
              block
              onClick={c.handleConfirmDialogAccept}
            >
              Confirm
            </Button>
            <Button kind="quiet" block onClick={c.handleConfirmDialogCancel}>
              Go back
            </Button>
          </div>
        ) : null}
      </FlowSheet>

      <FlowSheet
        open={booking}
        onClose={() => setBooking(false)}
        tall
        title={c.selectedProposal ? "Review booking" : "New booking"}
        className="tf-thr-legacy-sheet"
      >
        {proposalError || declineLegacy.error ? (
          <p className="tf-thr-fine tf-thr-bad" role="alert">
            {proposalError || declineLegacy.error?.message}
          </p>
        ) : null}
        {loadingEdit ? <p role="status">Loading booking…</p> : null}
        {c.selectedProposal ? (
          <BookingWizardContent
            onRejectProposal={() =>
              c.selectedProposal &&
              declineLegacy.mutate({
                messageId: c.selectedProposal.message.id,
              })
            }
            onEditBooking={() => void editLegacyBooking()}
            isPendingProposalAction={declineLegacy.isPending || loadingEdit}
            conversationId={id}
            artistServices={c.availableServices}
            artistSettings={c.artistSettings}
            isArtist={c.isArtist}
            artistId={c.conversation?.artistId}
            selectedProposal={c.selectedProposal}
            onClose={() => setBooking(false)}
            onBookingSuccess={() => {
              refresh();
              setBooking(false);
            }}
            onAcceptProposal={() =>
              c.handleClientAcceptProposal(c.selectedProposal?.message)
            }
            onCancelProposal={() =>
              c.selectedProposal &&
              c.handleCancelProposal(
                c.selectedProposal.message,
                c.selectedProposal.metadata
              )
            }
            onUpdateProposalState={metadata =>
              c.setSelectedProposal(
                c.selectedProposal ? { ...c.selectedProposal, metadata } : null
              )
            }
          />
        ) : null}
      </FlowSheet>
      {c.isArtist ? <QuoteSheetHost /> : null}
      {editingAppointment ? (
        <EditBookingModal
          key={editingAppointment.id}
          isOpen
          onClose={() => setEditingAppointment(null)}
          appointment={editingAppointment}
          client={c.conversation?.otherUser}
          onSuccess={() => {
            setEditingAppointment(null);
            refresh();
          }}
        />
      ) : null}

      <InfoSheet
        open={infoOpen && !!c.conversation}
        onClose={() => setInfoOpen(false)}
        conversationId={id}
        side={side}
        name={name}
        avatar={other?.avatar}
        otherUserId={c.otherUserId}
        pin={pin}
        bookingHref={merchant ? null : `/projects/${id}`}
        blockedByMe={blockedByMe}
        messagingBlocked={messagingBlocked}
        onBlockChange={() => void safety.refetch()}
        onClientCard={
          c.isArtist && c.conversation?.clientId
            ? () => {
                setInfoOpen(false);
                setCardOpen(true);
              }
            : null
        }
        onSitting={
          c.isArtist && next
            ? () => {
                setInfoOpen(false);
                openSitting({
                  appointmentId: next.id,
                  conversationId: id,
                  startsAt: next.startsAt,
                });
              }
            : null
        }
        tools={
          c.isArtist
            ? {
                onQuote: () => {
                  setInfoOpen(false);
                  quoteThem();
                },
                onPromo: c.conversation?.clientId
                  ? () => {
                      setInfoOpen(false);
                      setPromoOpen(true);
                    }
                  : undefined,
                offer: activeOffer
                  ? {
                      label: `${activeOffer.status === "discussing" ? "Book with" : "Review"} ${activeOffer.rules.name}`,
                      disabled:
                        messagingBlocked && activeOffer.status === "discussing",
                      onClick: () => {
                        if (activeOffer.status === "discussing")
                          bookWithOffer(activeOffer);
                        else if (activeOffer.planId) {
                          setInfoOpen(false);
                          setOfferCheckout(activeOffer.planId);
                        }
                      },
                    }
                  : null,
              }
            : null
        }
      />
      {c.isArtist ? (
        <ClientCard
          clientId={c.conversation?.clientId || null}
          open={cardOpen}
          onClose={() => setCardOpen(false)}
          name={name}
        />
      ) : null}
      <ReportSheet
        conversationId={id}
        choices={reportRun}
        onClose={() => setReportRun(null)}
      />

      <FlowSheet
        open={!!offerSheet}
        onClose={() => setOfferSheet(null)}
        title="Offer details"
      >
        {offerSheet ? (
          <div className="tf-stack">
            {confirmOfferDecline ? (
              <>
                <h3 className="tf-thr-info-h">
                  Decline {offerSheet.rules.name}?
                </h3>
                <p className="tf-sub">
                  This removes the offer from the conversation. Any unpaid
                  quote made with it will be cancelled.
                </p>
                <div className="tf-thr-card-actions tf-thr-card-actions--fill">
                  <Button
                    kind="quiet"
                    disabled={declineOffer.isPending}
                    onClick={() => setConfirmOfferDecline(false)}
                  >
                    Keep offer
                  </Button>
                  <Button
                    className="tf-thr-danger"
                    disabled={
                      declineOffer.isPending ||
                      !["discussing", "awaiting_deposit"].includes(
                        offerSheet.status
                      )
                    }
                    onClick={() =>
                      declineOffer.mutate({
                        conversationId: id,
                        offerId: offerSheet.id,
                      })
                    }
                  >
                    {declineOffer.isPending ? "Declining…" : "Decline offer"}
                  </Button>
                </div>
              </>
            ) : (
              offerCard(offers.find(o => o.id === offerSheet.id) || offerSheet)
            )}
            {declineOffer.error ? (
              <p className="tf-thr-fine tf-thr-bad" role="alert">
                {declineOffer.error.message}
              </p>
            ) : null}
          </div>
        ) : null}
      </FlowSheet>
      {offerCheckout ? (
        c.isArtist ? (
          <FlowSheet
            open
            onClose={() => setOfferCheckout(null)}
            title="Quote"
          >
            <PlanCard
              id={offerCheckout}
              conversationId={id}
              side="artist"
              otherName={name}
            />
          </FlowSheet>
        ) : (
          <SessionPlanCheckoutSheet
            sessionPlanId={offerCheckout}
            conversationId={id}
            onClose={() => {
              setOfferCheckout(null);
              refresh();
            }}
          />
        )
      ) : null}
      <FlowSheet
        open={promoOpen}
        onClose={() => setPromoOpen(false)}
        tall
        title="Create promo"
      >
        {promoOpen && c.isArtist && c.conversation?.clientId ? (
          <ClientPromotion
            clientId={c.conversation.clientId}
            clientName={name}
            onDone={() => {
              setPromoOpen(false);
              refresh();
            }}
          />
        ) : null}
      </FlowSheet>
    </div>
  );
}
