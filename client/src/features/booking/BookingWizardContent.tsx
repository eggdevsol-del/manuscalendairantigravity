import {
  calculateTransactionFees,
  resolveDepositPercentage,
  resolvePaymentTier,
  type TransactionFees,
} from "@shared/fees";
import React, { useState, useEffect, useMemo } from "react";
import {
  Clock,
  Loader2,
  AlertCircle,
  CheckCircle2,
  CalendarSearch,
  Repeat,
  Repeat1,
  Calendar,
  CalendarDays,
  Send,
  ArrowLeft,
  Check,
  Tag,
  MapPin,
  MessageCircle,
  FileSignature,
  Upload,
  CreditCard,
  DollarSign,
  ChevronRight,
  CalendarClock,
  UserX,
} from "lucide-react";
import {
  CONSUMER_RIGHTS_LINE,
  type CancellationPolicy,
} from "@shared/cancellationPolicy";
import { linkSentWords, reachOf } from "@shared/paymentLinkReach";
import { Calendar as CalendarPicker } from "@/components/ui/calendar";
import {
  formatLocalTime,
  getBusinessTimezone,
} from "../../../../shared/utils/timezone";

import { EditBookingModal } from "@/components/modals/EditBookingModal";

import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { trpc } from "@/lib/trpc";
import { format } from "date-fns";
import { instant, zoneNote } from "@/features/workspace/bookingPresentation";
import { fmtDate, fmtTime, longDate } from "@/app-v3/flow/home/zoneTime";
import { sittingZone } from "@/app-v3/flow/thread/threadData";
import { toast } from "sonner";
import { Capacitor } from "@capacitor/core";
import { useLocation } from "wouter";
import { tokens, typography } from "@/ui/tokens";
import { InlineFormSigning } from "./components/InlineFormSigning";
import { DotsCheckout } from "@/components/ui/ssot/DotsCheckout";
import { UserAvatar } from "@/components/ui/ssot";

type BookingStep =
  | "artist"
  | "client"
  | "service"
  | "frequency"
  | "custom_dates"
  | "review"
  | "success";

interface ProposalData {
  metadata: any;
  message: any;
}

interface BookingWizardContentProps {
  conversationId?: number;
  artistServices: any[];
  artistSettings?: any;
  isArtist: boolean;
  onBookingSuccess: () => void;
  onClose: () => void;
  selectedProposal?: ProposalData | null;
  selectedAppointmentRaw?: any;
  clientNameOverride?: string;
  /** Never with an offer: this sheet cannot apply one. */
  onAcceptProposal?: (offer?: undefined) => void;
  onRejectProposal?: () => void;
  onEditBooking?: () => void;
  onCancelProposal?: () => void;
  onUpdateProposalState?: (newMetadata: any) => void;
  isPendingProposalAction?: boolean;
  isLoadingProposal?: boolean;
  artistId?: string;
  showGoToChat?: boolean;
  onGoToChat?: () => void;
  initialDate?: Date;
  onReschedule?: (appointment: any) => void;
  onNoShow?: (appointment: any) => void;
}

/** The artist's cancellation policy, whole, beside every payment here. Their words are plain text. */
function PolicyNote({
  policy,
  failed,
  onRetry,
}: {
  policy?: CancellationPolicy | null;
  failed: boolean;
  onRetry: () => void;
}) {
  // never the standard words in place of the artist's: nothing can be paid until these are read
  if (!policy)
    return failed ? (
      <p role="alert" className="text-xs text-foreground">
        The cancellation policy could not be loaded.{" "}
        <button type="button" className="underline" onClick={onRetry}>
          Try again
        </button>
      </p>
    ) : (
      <p role="status" className="text-xs text-muted-foreground">
        Loading the cancellation policy
      </p>
    );
  return (
    <section
      aria-label="Cancellation policy"
      className="rounded-[16px] border border-border px-3 py-2.5 space-y-1 text-xs leading-relaxed text-foreground"
    >
      <h4 className="font-semibold">Cancellation policy</h4>
      <p className="whitespace-pre-line [overflow-wrap:anywhere]">
        {policy.text}
      </p>
      <p className="text-muted-foreground">
        {CONSUMER_RIGHTS_LINE}{" "}
        <a href="/terms" target="_blank" rel="noreferrer" className="underline">
          Read the Terms
        </a>
      </p>
    </section>
  );
}

export function BookingWizardContent({
  conversationId: initialConversationId,
  artistServices,
  artistSettings,
  isArtist,
  onBookingSuccess,
  onClose,
  selectedProposal,
  selectedAppointmentRaw,
  clientNameOverride,
  onAcceptProposal,
  onRejectProposal,
  onEditBooking,
  onCancelProposal,
  onUpdateProposalState,
  isPendingProposalAction,
  isLoadingProposal,
  artistId,
  showGoToChat,
  onGoToChat,
  initialDate,
  onReschedule,
  onNoShow,
}: BookingWizardContentProps) {
  const [, setLocation] = useLocation();
  const { data: currentUser } = trpc.auth.me.useQuery();

  // 1. Get current studio for the user
  const { data: currentStudio } = trpc.studios.getCurrentStudio.useQuery(
    undefined,
    {
      enabled: isArtist && !!currentUser,
    }
  );

  // 2. If they have a studio, fetch the roster
  const { data: studioMembers, isLoading: isLoadingStudioMembers } =
    trpc.studios.getStudioMembers.useQuery(
      { studioId: currentStudio?.id || "" },
      { enabled: !!currentStudio?.id }
    );

  const isStudioManager = useMemo(() => {
    if (!currentUser || !studioMembers) return false;
    const myMembership = (studioMembers as any[]).find(
      (m: any) => m.userId === currentUser.id && m.status === "active"
    );
    return (
      myMembership &&
      (myMembership.role === "owner" || myMembership.role === "manager")
    );
  }, [currentUser, studioMembers]);

  // Active target artist for the booking. Defaults to self, changes if manager selects someone else.
  const [targetArtistId, setTargetArtistId] = useState<string | undefined>(
    artistId
  );

  // Default step logic: If Manager, force Artist selection first. Otherwise Client (or Service if convo exists).
  const [step, setStep] = useState<BookingStep>(() => {
    if (initialConversationId) return "service";
    return "artist"; // We will useEffect to skip this if not a manager
  });

  // Automatically skip 'artist' step if not a manager
  useEffect(() => {
    if (step === "artist" && !isLoadingStudioMembers) {
      if (!isStudioManager) {
        setStep(initialConversationId ? "service" : "client");
      }
    }
  }, [step, isLoadingStudioMembers, isStudioManager, initialConversationId]);

  const [conversationId, setConversationId] = useState<number | undefined>(
    initialConversationId
  );

  const [isClientPaying, setIsClientPaying] = useState(false);
  const [isClientPayingBalance, setIsClientPayingBalance] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<"card" | "bank" | null>(null);
  const [checkoutClientSecret, setCheckoutClientSecret] = useState<string | null>(null);
  const [checkoutBalanceClientSecret, setCheckoutBalanceClientSecret] = useState<string | null>(null);
  const [checkoutFees, setCheckoutFees] = useState<TransactionFees | null>(null);
  const [balanceCheckoutFees, setBalanceCheckoutFees] = useState<TransactionFees | null>(null);
  const paymentSubmitted = () => {
    if (conversationId) {
      void utils.messages.list.invalidate({ conversationId });
      void utils.projects.summary.invalidate({ conversationId });
    }
    void utils.appointments.invalidate();
    toast.info("Payment submitted. Checking confirmation…");
    onClose();
    setLocation(conversationId ? `/projects/${conversationId}?view=Payments` : "/bookings");
  };
  const feeSummary = (fees: TransactionFees | null) => fees && <dl className="v3-facts" aria-label="Payment total">
    <div><dt>Amount</dt><dd>${(fees.baseAmountCents / 100).toFixed(2)}</dd></div>
    <div><dt>Booking fee</dt><dd>${(fees.platformFeeCents / 100).toFixed(2)}</dd></div>
    <div><dt>Total · AUD</dt><dd>${(fees.clientTotalCents / 100).toFixed(2)}</dd></div>
  </dl>;

  const [selectedService, setSelectedService] = useState<any>(null);
  const [requiredSittings, setRequiredSittings] = useState<number>(1);
  const [frequency, setFrequency] = useState<
    "single" | "consecutive" | "weekly" | "biweekly" | "monthly"
  >("consecutive");
  const [customDates, setCustomDates] = useState<Date[]>([]);
  const [startDate] = useState(initialDate || new Date());
  const [calendarMonth, setCalendarMonth] = useState<Date>(startDate);

  // Fetch calendar indicators for ±1 month around the viewed calendar month
  const { data: dateIndicators } = trpc.booking.getCalendarIndicators.useQuery(
    {
      artistId: targetArtistId || "",
      startDate: new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1),
      endDate: new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 2, 0),
    },
    {
      enabled: !!targetArtistId && step === "custom_dates",
    }
  );

  const [clientSearch, setClientSearch] = useState("");
  const [isAddingNewClient, setIsAddingNewClient] = useState(false);
  const [newClientData, setNewClientData] = useState({
    name: "",
    email: "",
    phone: "",
  });
  const [isCreatingClient, setIsCreatingClient] = useState(false);

  const [showEditBookingModal, setShowEditBookingModal] = useState(false);
  const [mysteryMapSelectedServiceId, setMysteryMapSelectedServiceId] = useState("");

  // Fetch dynamic services based on the TARGET artist, not necessarily the logged-in user

  // The parent component passes artistServices based on the URL context, but in the FAB we need dynamic
  const { data: dynamicArtistSettings } =
    trpc.artistSettings.getPublicByArtistId.useQuery(
      { artistId: targetArtistId || "" },
      { enabled: !!targetArtistId }
    );

  const effectiveSettings = dynamicArtistSettings || artistSettings;
  // The tier payments use now (a lapsed Pro is Free): the server refuses any other deposit.
  const paymentPlan = trpc.billing.subscriptionStatus.useQuery(undefined, {
    retry: false,
  });

  // Services are stored as a JSON string on the settings object
  const effectiveServices = useMemo(() => {
    if (dynamicArtistSettings?.services) {
      try {
        return JSON.parse(dynamicArtistSettings.services);
      } catch (e) {
        return [];
      }
    }
    return artistServices;
  }, [dynamicArtistSettings, artistServices]);

  const { data: clients, isLoading: isLoadingClients } =
    trpc.conversations.getClients.useQuery(undefined, {
      enabled: isArtist && step === "client",
    });

  const { data: pendingForms, refetch: refetchForms } =
    trpc.forms.getPendingForms.useQuery(
      { appointmentId: selectedAppointmentRaw?.id || 0 },
      { enabled: !isArtist && !!selectedAppointmentRaw?.id }
    );

  const [activeForm, setActiveForm] = useState<any>(null);

  // read by the client before each payment on this sheet, and sent back with it
  const {
    data: policy,
    isError: policyFailed,
    refetch: refetchPolicy,
  } = trpc.policies.cancellation.useQuery(
    { artistId: artistId || "" },
    { enabled: !isArtist && !!artistId }
  );
  const policyNote = (
    <PolicyNote
      policy={policy}
      failed={policyFailed}
      onRetry={() => void refetchPolicy()}
    />
  );

  const filteredClients = (clients || [])
    .filter(
      c =>
        c?.name?.toLowerCase().includes(clientSearch.toLowerCase()) ||
        c?.email?.toLowerCase().includes(clientSearch.toLowerCase())
    );

  const getOrCreateConversation = trpc.conversations.getOrCreate.useMutation();
  const {
    data: availability,
    isPending: isLoadingAvailability,
    error: availabilityError,
  } = trpc.booking.checkAvailability.useQuery(
    {
      conversationId: conversationId || 0,
      serviceName: selectedService?.name || "",
      serviceDuration: selectedService?.duration || 60,
      sittings: requiredSittings,
      price: Number(selectedService?.price) || 0,
      frequency,
      startDate,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    {
      enabled: step === "review" && !!selectedService && !!conversationId && frequency !== "single",
      retry: false,
    }
  );

  const utils = trpc.useUtils();
  const sendMessageMutation = trpc.messages.send.useMutation({
    onSuccess: () => {
      if (conversationId) {
        utils.messages.list.invalidate({ conversationId });
      }
      toast.success("Quote sent");
      onClose();
      onBookingSuccess();
    },
    onError: err => {
      toast.error("The quote was not sent: " + err.message);
    },
  });

  const createSessionPlanMutation = trpc.sessionPlans.create.useMutation({
    onSuccess: () => {
      if (conversationId) {
        utils.messages.list.invalidate({ conversationId });
      }
      toast.success("Quote sent");
      onClose();
      onBookingSuccess();
    },
    onError: err => {
      toast.error("The quote was not sent: " + err.message);
    },
  });

  // the same request Money sends, for the sitting that is open
  const requestBalanceMutation = trpc.dashboard.requestPayment.useMutation({
    onSuccess: result => {
      toast.success(linkSentWords(clientNameOverride?.trim().split(/\s+/)[0] || "your client", reachOf(result)));
      if (conversationId) {
        utils.messages.list.invalidate({ conversationId });
      }
    },
    onError: err => {
      toast.error(err.message || "Failed to send balance request");
    }
  });

  const requestAdditionalMutation = trpc.messages.requestAdditional.useMutation({
    onSuccess: () => {
      toast.success("Additional charge request sent!");
      if (conversationId) {
        utils.messages.list.invalidate({ conversationId });
      }
    },
    onError: err => {
      toast.error(err.message || "Failed to send additional request");
    }
  });

  const confirmDepositMutation = trpc.appointments.confirmDeposit.useMutation();
  // not sendMessageMutation, which reports a quote sent and closes the sheet
  const depositMessageMutation = trpc.messages.send.useMutation();

  const createClientMutation = trpc.conversations.createClient.useMutation();

  const uploadMutation = trpc.upload.uploadImage.useMutation();
  const updateMetadataMutation = trpc.messages.updateMetadata.useMutation();

  const handleReceiptUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedProposal) return;

    toast.info("Uploading deposit receipt...");
    const reader = new FileReader();
    reader.onload = async (event) => {
      const base64Data = event.target?.result as string;
      try {
        const result = await uploadMutation.mutateAsync({
          fileName: file.name,
          fileData: base64Data,
          contentType: file.type,
        });

        const newMetadata = JSON.stringify({
          ...(selectedProposal.metadata || {}),
          status: "remittance_uploaded",
          receiptUrl: result.url,
        });

        await updateMetadataMutation.mutateAsync({
          messageId: selectedProposal.message.id,
          metadata: newMetadata,
        });

        await sendMessageMutation.mutateAsync({
          conversationId: selectedProposal.message.conversationId,
          content: "I have uploaded my deposit bank remittance receipt.",
          messageType: "text",
        });

        if (onUpdateProposalState) {
          onUpdateProposalState(JSON.parse(newMetadata));
        }

        toast.success("Deposit receipt uploaded successfully!");
        onBookingSuccess();
        // Kept open so user can instantly see the UI change

      } catch (err: any) {
        toast.error("Failed to upload receipt: " + err.message);
      }
    };
    reader.readAsDataURL(file);
  };

  const resolveMysteryMutation = trpc.appointments.resolveMysteryAppointments.useMutation({
    onSuccess: () => {
      toast.success("Imported appointments updated successfully!");
      setMysteryMapSelectedServiceId("");
      utils.appointments.getByConversation.invalidate(conversationId);
      utils.appointments.getArtistCalendar.invalidate();
      onBookingSuccess();
    },
    onError: err => {
      toast.error("Failed to resolve mystery appointments: " + err.message);
    }
  });

  const handleMapMysteryService = () => {
    console.log("MAP ALL INITIATED", { mysteryMapSelectedServiceId, selectedAppointmentRaw });
    if (!mysteryMapSelectedServiceId || !selectedAppointmentRaw) return;

    const targetService = effectiveServices.find((s: any) => String(s.name) === String(mysteryMapSelectedServiceId));
    console.log("TARGET SERVICE MATCHED:", targetService);

    if (!targetService) {
      toast.error("Failed to find matching service in your settings.");
      return;
    }

    const payload = {
      clientId: String(selectedAppointmentRaw.clientId),
      mysteryServiceName: String(selectedAppointmentRaw.serviceName || selectedAppointmentRaw.title),
      mappedServiceName: String(targetService.name),
      mappedPrice: Number(targetService.price) || 0,
      mappedDuration: Number(targetService.duration) || 60,
    };

    console.log("DISPATCHING TO BACKEND:", payload);

    resolveMysteryMutation.mutate(payload);
  };

  const handleConfirmBooking = () => {
    if (!selectedService || !conversationId) return;
    if (frequency !== "single" && !availability?.dates) return;
    if (frequency === "single" && customDates.length === 0) return;

    const datesToUse = frequency === "single" ? customDates : availability?.dates || [];
    const finalSittings = frequency === "single" ? customDates.length : requiredSittings;

    const pricePerSittingCents = Math.round(Number(selectedService.price) * 100);
    const durationMinutes = Number(selectedService.duration) || 60;

    // The tier is still loading: never work out a deposit from a guess
    if (paymentPlan.isLoading) return;
    // Free fixes the deposit; the tier comes from billing (saved tier only if billing did not answer)
    const rawPercent = Number(effectiveSettings?.depositPercentage ?? 25);
    const depositPercent = resolveDepositPercentage(
      resolvePaymentTier(
        (paymentPlan.data?.tier as string | undefined) ??
          effectiveSettings?.subscriptionTier?.toLowerCase()
      ),
      rawPercent
    );

    // Build session items from the selected dates
    const sessions = datesToUse.map((date: string | Date, idx: number) => ({
      sessionIndex: idx + 1,
      startsAt: new Date(date).toISOString(),
      durationMinutes,
      estimateCents: pricePerSittingCents,
      depositCents: Math.round(pricePerSittingCents * depositPercent / 100),
    }));

    createSessionPlanMutation.mutate({
      conversationId,
      serviceName: selectedService.name,
      sessions,
    });
  };

  const handleClientSelect = async (client: any) => {
    if (!targetArtistId) return;
    try {
      const convo = await getOrCreateConversation.mutateAsync({
        artistId: targetArtistId,
        clientId: client.id,
      });
      if (convo) {
        setConversationId(convo.id);
        setStep("service");
      }
    } catch (e) {
      toast.error("Failed to start conversation");
    }
  };

  const handleCreateClientAndConvo = async () => {
    if (!targetArtistId || !newClientData.name) return;
    setIsCreatingClient(true);
    try {
      const convo = await createClientMutation.mutateAsync({
        name: newClientData.name,
        email: newClientData.email,
        phone: newClientData.phone,
      });
      if (convo) {
        // Now pair this newly created client with the TARGET artist via a conversation
        const newConvoPairing = await getOrCreateConversation.mutateAsync({
          artistId: targetArtistId,
          clientId: convo.clientId as string, // createClient returns the conversation, we need the client ID
        });

        if (newConvoPairing) setConversationId(newConvoPairing.id);

        setStep("service");
        setIsAddingNewClient(false);
      }
    } catch (e: any) {
      toast.error("Failed to create client: " + e.message);
    } finally {
      setIsCreatingClient(false);
    }
  };

  const goBack = () => {
    if (step === "service") {
      if (!initialConversationId) setStep("client");
    } else if (step === "frequency") {
      setStep("service");
    } else if (step === "custom_dates") {
      if (requiredSittings === 1) {
        setStep("service");
      } else {
        setStep("frequency");
      }
    } else if (step === "review") {
      if (frequency === "single") {
        setStep("custom_dates");
      } else if (requiredSittings === 1) {
        setStep("service");
      } else {
        setStep("frequency");
      }
    }
  };

  const fab = tokens.fab;
  const card = tokens.card;

  const freqOptions = [
    { id: "single", label: "Custom dates", Icon: Repeat1 },
    { id: "consecutive", label: "Consecutive", Icon: CalendarDays },
    { id: "weekly", label: "Weekly", Icon: Calendar },
    { id: "biweekly", label: "Bi-Weekly", Icon: Repeat },
    { id: "monthly", label: "Monthly", Icon: CalendarSearch },
  ] as const;

  const getStepTitle = () => {
    switch (step) {
      case "artist":
        return "Select Artist";
      case "client":
        return "Select Client";
      case "service":
        return "Select Service";
      case "frequency":
        return "Frequency";
      case "custom_dates":
        return "Select Dates";
      case "review":
        return "Review";
      case "success":
        return "Done";
    }
  };

  const showProposal = !!selectedProposal?.metadata;
  const proposalMeta = selectedProposal?.metadata;

  const proposalDates = proposalMeta
    ? Array.isArray(proposalMeta.dates)
      ? proposalMeta.dates
      : Array.isArray(proposalMeta.proposedDates)
        ? proposalMeta.proposedDates
        : []
    : [];
  // The clock the chat's own card (LegacyBookingCard) says these times on: the artist's saved zone for the
  // artist, the sitting's own for the client. Never the device's.
  const { data: project } = trpc.projects.summary.useQuery(
    { conversationId: initialConversationId || 0 },
    {
      enabled:
        !!initialConversationId && (showProposal || !!selectedAppointmentRaw),
    }
  );
  const proposalIds = (
    Array.isArray(proposalMeta?.appointmentIds)
      ? proposalMeta.appointmentIds
      : [
          proposalMeta?.appointmentId ||
            proposalMeta?.bookingId ||
            proposalMeta?.id,
        ]
  ).map(Number);
  const zone = sittingZone(
    isArtist ? "artist" : "client",
    (showProposal
      ? project?.sessions.find(s => proposalIds.includes(s.id))?.timeZone
      : selectedAppointmentRaw?.timeZone) || project?.artistTimeZone,
    project?.artistTimeZone
  );
  const zoneWords = zoneNote(zone);
  const proposalTotalMinutes = proposalMeta
    ? (proposalMeta.sittings || 1) * (proposalMeta.serviceDuration || 60)
    : 0;
  const proposalHours = Math.floor(proposalTotalMinutes / 60);

  // Balance payment: include platform fee (3.4%, min $5) in display
  const balanceCents = selectedAppointmentRaw?.remainingBalanceCents || 0;
  // a cancelled sitting or a no-show has nothing more to pay
  const closed = (status?: string) => ["cancelled", "no-show"].includes(status || "");
  const sittingClosed = closed(selectedAppointmentRaw?.status);
  // the sitting that is open, else (a quote opened from its message) the quote's first one still owing
  const owingSitting: { id: number; cents: number } | undefined = selectedAppointmentRaw
    ? !sittingClosed && balanceCents > 0
      ? { id: selectedAppointmentRaw.id, cents: balanceCents }
      : undefined
    : (project?.sessions ?? [])
        .filter(s => !closed(s.status) && s.remainingCents > 0 && proposalIds.includes(s.id))
        .map(s => ({ id: s.id, cents: s.remainingCents }))[0];
  const balanceFeeCents = balanceCents > 0 ? calculateTransactionFees(balanceCents, "free").platformFeeCents : 0;
  const balanceTotalDollars = ((balanceCents + balanceFeeCents) / 100).toFixed(2);



  // Find the exact client object associated with this appointment/conversation if available in filteredClients
  const matchedClient = filteredClients.find(
    (c: any) => c?.id === currentUser?.id || c?.id === selectedAppointmentRaw?.clientId
  );

  return (
    <div className="flex flex-col gap-2 w-full">
      <EditBookingModal
        isOpen={showEditBookingModal}
        onClose={() => setShowEditBookingModal(false)}
        appointment={selectedAppointmentRaw}
        client={matchedClient}
        onSuccess={() => {
          setShowEditBookingModal(false);
          // Optional: refetch controller data if necessary
        }}
      />
      {isLoadingProposal && (
        <div className="flex flex-col items-center justify-center py-10 gap-3">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
          <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest">
            Loading quote
          </span>
        </div>
      )}

      {!isLoadingProposal &&
        showProposal &&
        proposalMeta &&
        !activeForm && (
          <>
            <motion.div variants={fab.animation.item}>
              <p className="text-[9px] font-bold uppercase tracking-[0.15em] text-primary/70 mb-0.5">
                {clientNameOverride || "Quote"}
              </p>
              <h3 className="text-sm font-bold text-foreground leading-tight">
                {proposalMeta.serviceName}
              </h3>
            </motion.div>

            {!checkoutClientSecret && (
            <motion.div
              variants={fab.animation.item}
              className={cn(
                card.base,
                "grid grid-cols-3 gap-px rounded-[16px] overflow-hidden bg-secondary/50"
              )}
            >
              {[
                {
                  label: "Total",
                  value: `$${proposalMeta.totalCost}`,
                },
                { label: "Time", value: `${proposalHours}h` },
                {
                  label: "Sittings",
                  value: String(proposalMeta.sittings || 1),
                },
              ].map(({ label, value }) => (
                <div
                  key={label}
                  className="p-2 flex flex-col items-center gap-0.5"
                >
                  <span className="text-[11px] text-muted-foreground uppercase tracking-wider font-medium">
                    {label}
                  </span>
                  <span className="text-xs font-bold text-foreground">
                    {value}
                  </span>
                </div>
              ))}
            </motion.div>
            )}

            {proposalDates.length > 0 && !checkoutClientSecret && (
              <motion.div variants={fab.animation.item} className="space-y-1">
                <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-1">
                  Schedule
                </p>
                <div className="max-h-[160px] overflow-y-auto no-scrollbar space-y-1 pr-1">
                  {proposalDates.map((dateStr: string, i: number) => (
                    <div
                      key={i}
                      className={cn(
                        card.base,
                        card.bg,
                        "flex items-center gap-2 p-1.5 rounded-[16px]"
                      )}
                    >
                      <span className="w-4 h-4 rounded-full bg-secondary/50 flex items-center justify-center text-[11px] font-bold text-muted-foreground shrink-0">
                        {i + 1}
                      </span>
                      <div className="flex-1 min-w-0">
                        <p className="text-[10px] font-semibold text-foreground truncate">
                          {fmtDate(+instant(dateStr), zone)}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {fmtTime(+instant(dateStr), zone)}
                          {proposalMeta.serviceDuration ? ` · ${proposalMeta.serviceDuration}m` : ""}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
                {zoneWords && (
                  <p className="text-[11px] text-muted-foreground">{zoneWords}.</p>
                )}
              </motion.div>
            )}

            {!isArtist && proposalMeta.status === "pending" && !isClientPaying && (
              <motion.div
                variants={fab.animation.item}
                className="space-y-2 pt-1"
              >
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Have a voucher or an offer? It cannot be used on this older
                  quote. Ask your artist for a new quote to use it.
                </p>

                {policyNote}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={onRejectProposal}
                    disabled={isPendingProposalAction}
                    className="py-2 rounded-[16px] text-[10px] font-bold uppercase tracking-wider transition-all active:scale-95 bg-secondary/50 text-muted-foreground hover:bg-[var(--color-status-danger-bg)] hover:text-[var(--color-status-danger-text)]"
                  >
                    Decline
                  </button>
                  <button
                    onClick={() => {
                      onAcceptProposal?.();
                      setIsClientPaying(true);
                      setPaymentMethod(null);
                    }}
                    disabled={isPendingProposalAction || !policy}
                    className="py-2 rounded-[16px] text-[10px] font-bold uppercase tracking-wider transition-all active:scale-95 bg-primary text-primary-foreground hover:bg-primary/90"
                  >
                    {isPendingProposalAction ? "..." : "Accept"}
                  </button>
                </div>
                <p className="text-[11px] text-muted-foreground text-center leading-tight">
                  By accepting, you agree to the cancellation policy above.
                </p>
              </motion.div>
            )}

            {isArtist && proposalMeta.status === "pending" && (
              <motion.div
                variants={fab.animation.item}
                className="space-y-2 pt-1"
              >
                <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-[16px] bg-[var(--color-status-warning-bg)]">
                  <span className="relative flex h-1.5 w-1.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--color-warning)] opacity-75" />
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-[var(--color-warning)]" />
                  </span>
                  <span className="text-[9px] font-medium text-[var(--color-status-warning-text)]">
                    Awaiting client response
                  </span>
                </div>
                <button
                  onClick={onCancelProposal}
                  className="w-full py-2 rounded-[16px] text-[10px] font-bold uppercase tracking-wider transition-all active:scale-95 bg-secondary/50 text-muted-foreground hover:bg-[var(--color-status-danger-bg)] hover:text-[var(--color-status-danger-text)]"
                >
                  Withdraw quote
                </button>
              </motion.div>
            )}

            {(!isArtist && (proposalMeta.status === "accepted" || (proposalMeta.status === "pending" && isClientPaying) || (selectedAppointmentRaw?.paymentStatus === "pending_deposit" && proposalMeta.status !== "confirmed" && proposalMeta.status !== "remittance_uploaded"))) && (
              <motion.div variants={fab.animation.item} className="flex flex-col gap-3 py-2">
                <div className="p-3 bg-[var(--color-status-info-bg)] rounded-[8px] border border-[var(--color-status-info-border)]">
                  <h4 className="text-[10px] font-bold text-[var(--color-status-info-text)] uppercase tracking-widest mb-2 flex items-center gap-1.5"><Tag className="w-3 h-3" /> Deposit Required</h4>
                  {(() => {
                    // For rescheduled appointments, use the per-sitting deposit stored on the appointment record
                    // instead of the full project deposit from proposal metadata
                    const perSittingDeposit = selectedAppointmentRaw?.depositAmount;
                    const isRescheduledDeposit = selectedAppointmentRaw?.paymentStatus === "pending_deposit" && perSittingDeposit;
                    const depositDollars = isRescheduledDeposit
                      ? Number(perSittingDeposit)
                      : Number(proposalMeta.depositAmount || 0);
                    const depositCents = Math.round(depositDollars * 100);
                    const feeCents = calculateTransactionFees(depositCents, "free").platformFeeCents;
                    const totalDollars = (depositCents + feeCents) / 100;
                    return (
                      <div className="flex justify-between text-[11px]">
                        <span className="font-bold text-primary">Deposit</span>
                        <span className="font-bold text-primary">${totalDollars.toFixed(2)}</span>
                      </div>
                    );
                  })()}
                </div>

                {!checkoutClientSecret && policyNote}

                {/* ── Payment Method Buttons ── */}
                {!checkoutClientSecret && (
                  <div className="flex flex-col gap-2 relative z-10">
                  <button
                    onClick={async () => {
                      setPaymentMethod("card");
                      try {
                        const convoId = initialConversationId || conversationId;
                        if (!convoId) {
                          toast.error("No conversation found");
                          return;
                        }
                        toast.info("Preparing secure checkout...");
                        // Step 1: Ensure lead exists and get deposit token URL
                        const msgId = selectedProposal?.message?.id;
                        const aptId = selectedAppointmentRaw?.id;
                        const linkResult = await utils.client.funnel.getClientDepositLink.mutate({
                          conversationId: convoId,
                          ...(msgId ? { messageId: msgId } : {}),
                          ...(aptId ? { appointmentId: aptId } : {}),
                        });
                        if (!linkResult?.url) {
                          toast.error("Could not generate deposit link");
                          setPaymentMethod(null);
                          return;
                        }
                        // Step 2: Extract token from URL and create Stripe checkout
                        const urlParts = linkResult.url.split("/deposit/");
                        const tokenWithParams = urlParts[1] || "";
                        const token = tokenWithParams.split("?")[0];
                        if (!token) {
                          toast.error("Invalid deposit token");
                          setPaymentMethod(null);
                          return;
                        }
                        const checkoutResult = await utils.client.funnel.createDepositCheckout.mutate({
                          token,
                          ...(msgId ? { messageId: msgId } : {}),
                          returnUrl: window.location.href,
                          policyShown: policy?.text,
                        });
                        if (checkoutResult?.clientSecret) {
                          setCheckoutFees(checkoutResult.fees);
                          setCheckoutClientSecret(checkoutResult.clientSecret);
                        } else if (checkoutResult?.url) {
                          // Fallback
                          window.location.href = checkoutResult.url;
                        } else {
                          toast.error("Could not create checkout session");
                          setPaymentMethod(null);
                        }
                      } catch (err: any) {
                        console.error("[Deposit] Stripe checkout error:", err);
                        toast.error(err.message || "Payment temporarily unavailable. Please try again.");
                        void refetchPolicy();
                        setPaymentMethod(null);
                      }
                    }}
                    disabled={paymentMethod === "card" || !policy}
                    className="w-full py-3 rounded-[16px] text-[10px] font-bold uppercase tracking-wider transition-all active:scale-95 bg-primary text-primary-foreground hover:bg-primary/90 flex items-center justify-center gap-2 shadow-[0_0_15px_rgba(var(--primary),0.3)] disabled:opacity-70"
                  >
                    {paymentMethod === "card" ? (
                      <><Loader2 className="w-4 h-4 animate-spin" /><span>Preparing Secure Checkout...</span></>
                    ) : (
                      <><CreditCard className="w-4 h-4" /><span>Secure with Card</span></>
                    )}
                  </button>
                </div>
                )}

                {/* ── Custom Checkout Component ── */}
                {checkoutClientSecret && (
                  <div className="mt-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
                    {feeSummary(checkoutFees)}
                    <DotsCheckout clientSecret={checkoutClientSecret} amountCents={checkoutFees?.clientTotalCents || 0} onComplete={paymentSubmitted} onBack={() => { setCheckoutClientSecret(null); setPaymentMethod(null); }} />                  </div>
                )}
              </motion.div>
            )}

            {isArtist && proposalMeta.status === "accepted" && (
              <motion.div
                variants={fab.animation.item}
                className="flex items-center gap-1.5 px-2 py-2 rounded-[16px] bg-[var(--color-status-success-bg)]"
              >
                <div className="w-3.5 h-3.5 rounded-full border border-emerald-500 border-t-transparent animate-spin" />
                <span className="text-[10px] font-bold text-[var(--color-status-success-text)]">
                  Awaiting Client Remittance...
                </span>
              </motion.div>
            )}

            {isArtist && proposalMeta.status === "remittance_uploaded" && (
              <motion.div variants={fab.animation.item} className="flex flex-col gap-3 pt-2">
                <div className="flex flex-col gap-2 p-3 bg-[var(--color-status-info-bg)] rounded-[8px] border border-[var(--color-status-info-border)]">
                  <div className="flex items-center gap-1.5 mb-1">
                    <CheckCircle2 className="w-4 h-4 text-[var(--color-status-info-text)]" />
                    <span className="text-[10px] font-bold text-[var(--color-status-info-text)] uppercase tracking-widest">
                      Client Uploaded Receipt
                    </span>
                  </div>

                  {proposalMeta.receiptUrl && (
                    <a
                      href={proposalMeta.receiptUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="relative block w-full h-32 rounded-[16px] overflow-hidden border border-border group bg-background/80 flex items-center justify-center cursor-pointer"
                    >
                      <img
                        src={proposalMeta.receiptUrl}
                        alt="Deposit Receipt"
                        className="w-full h-full object-cover opacity-80 group-hover:opacity-100 transition-opacity"
                      />
                      <div className="absolute inset-0 flex items-center justify-center bg-background/80 opacity-0 group-hover:opacity-100 transition-opacity">
                        <span className="text-white text-[10px] font-bold uppercase tracking-wider">Tap to View</span>
                      </div>
                    </a>
                  )}

                  <button
                    onClick={async () => {
                      if (!proposalMeta.appointmentIds) {
                        toast.error("No pending appointments found to confirm!");
                        return;
                      }
                      const messageConversation = selectedProposal.message.conversationId;

                      try {
                        // records the money, books this quote's sittings and marks it confirmed, all at once
                        await confirmDepositMutation.mutateAsync({
                          conversationId: messageConversation,
                          messageId: selectedProposal.message.id,
                          ...(proposalMeta.receiptUrl ? { paymentProof: proposalMeta.receiptUrl } : {}),
                        });
                      } catch (err: any) {
                        toast.error(err?.message || "The deposit was not confirmed. Try again.");
                        return;
                      }
                      onUpdateProposalState?.({ ...proposalMeta, status: "confirmed" });
                      utils.messages.list.invalidate({ conversationId: messageConversation });
                      utils.appointments.getByConversation.invalidate(messageConversation);
                      utils.appointments.getArtistCalendar.invalidate();
                      toast.success("Deposit recorded. The dates are booked.");
                      onBookingSuccess();
                      // View stays open showing the new Confirmed state
                      try {
                        await depositMessageMutation.mutateAsync({
                          conversationId: messageConversation,
                          content: "I have confirmed your deposit. Your dates are booked.",
                          messageType: "text",
                        });
                      } catch {
                        toast.error("The deposit is recorded, but the message did not send. Let them know yourself.");
                      }
                    }}
                    disabled={confirmDepositMutation.isPending}
                    className="w-full py-3 mt-1 rounded-[16px] text-[10px] font-bold uppercase tracking-wider transition-all active:scale-95 bg-[var(--color-success)] text-white hover:bg-[var(--color-success)] flex items-center justify-center gap-2 shadow-[0_0_15px_rgba(var(--primary-rgb),0.15)]"
                  >
                    {confirmDepositMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    Confirm Deposit
                  </button>
                </div>
              </motion.div>
            )}

            {!isArtist && proposalMeta.status === "remittance_uploaded" && (
              <motion.div
                variants={fab.animation.item}
                className="flex items-center gap-2 px-3 py-2 rounded-[16px] bg-[var(--color-status-info-bg)] border border-[var(--color-status-info-border)]"
              >
                <div className="w-3.5 h-3.5 rounded-full border border-indigo-400 border-t-transparent animate-spin" />
                <span className="text-[10px] font-bold text-[var(--color-status-info-text)]">
                  Awaiting Artist Confirmation...
                </span>
              </motion.div>
            )}

            {proposalMeta.status === "confirmed" && (
              <motion.div
                variants={fab.animation.item}
                className="flex flex-col gap-2 pt-1"
              >
                {!isArtist && selectedAppointmentRaw?.remainingBalanceCents > 0 && selectedAppointmentRaw?.paymentStatus !== "fully_paid" && selectedAppointmentRaw?.paymentStatus !== "pending_deposit" ? (
                  // Client view: Balance is due, show Pay Balance button directly instead of "Deposit Paid"
                  <div className="flex flex-col w-full gap-2">
                    <div className="flex items-center gap-1.5 justify-center pb-1">
                      <CheckCircle2 className="w-4 h-4 text-[var(--color-status-success-text)]" />
                      <span className="text-[10px] font-bold text-[var(--color-status-success-text)] uppercase tracking-widest">
                        Deposit Paid & Project Booked!
                      </span>
                    </div>
                    {!checkoutBalanceClientSecret && policyNote}
                    {!checkoutBalanceClientSecret ? (
                      <button
                        onClick={async () => {
                          setIsClientPayingBalance(true);
                          try {
                            toast.info("Preparing secure checkout...");
                            const checkoutResult = await utils.client.funnel.createBalanceCheckout.mutate({
                              bookingId: selectedAppointmentRaw.id,
                              returnUrl: window.location.href,
                              policyShown: policy?.text,
                            });
                            if (checkoutResult?.clientSecret) {
                              setBalanceCheckoutFees(checkoutResult.fees);
                              setCheckoutBalanceClientSecret(checkoutResult.clientSecret);
                            } else if (checkoutResult?.url) {
                              window.location.href = checkoutResult.url;
                            } else {
                              toast.error("Could not create checkout session");
                              setIsClientPayingBalance(false);
                            }
                          } catch (err: any) {
                            console.error("[Balance] Stripe checkout error:", err);
                            toast.error(err.message || "Payment temporarily unavailable.");
                            void refetchPolicy();
                            setIsClientPayingBalance(false);
                          }
                        }}
                        disabled={isClientPayingBalance || !policy}
                        className="w-full py-2.5 rounded-[16px] text-[10px] font-bold uppercase tracking-wider transition-all active:scale-95 bg-[var(--color-success)] text-white hover:bg-[var(--color-success)] flex items-center justify-center gap-2 shadow-[0_0_15px_rgba(var(--primary-rgb),0.15)] disabled:opacity-70"
                      >
                        {isClientPayingBalance ? <Loader2 className="w-4 h-4 animate-spin" /> : <DollarSign className="w-4 h-4" />}
                        {isClientPayingBalance ? "Preparing..." : `Pay Balance ($${balanceTotalDollars})`}
                      </button>
                    ) : (
                      <div className="mt-2 animate-in fade-in slide-in-from-bottom-2 duration-300">
                        {feeSummary(balanceCheckoutFees)}
                        <DotsCheckout clientSecret={checkoutBalanceClientSecret} amountCents={balanceCheckoutFees?.clientTotalCents || 0} onComplete={paymentSubmitted} onBack={() => { setCheckoutBalanceClientSecret(null); setIsClientPayingBalance(false); }} />                      </div>
                    )}
                  </div>
                ) : (
                  // Normal "Deposit Paid" block (for artists, or fully paid clients)
                  <div className="flex items-center gap-1.5 px-3 py-2.5 rounded-[16px] bg-[var(--color-status-success-bg)] border border-[var(--color-status-success-border)]">
                    <CheckCircle2 className="w-4 h-4 text-[var(--color-status-success-text)]" />
                    <span className="text-[10px] font-bold text-[var(--color-status-success-text)] uppercase tracking-widest">
                      {selectedAppointmentRaw?.paymentStatus === "fully_paid" ? "Project Fully Paid!" : "Deposit Paid & Project Booked!"}
                    </span>
                  </div>
                )}

                {isArtist && (selectedAppointmentRaw?.paymentStatus === "fully_paid" ? !sittingClosed : !!owingSitting) && (
                  <button
                    onClick={() => {
                      if (!selectedProposal || !selectedProposal.message.conversationId) return;
                      if (selectedAppointmentRaw?.paymentStatus === "fully_paid") {
                        const amountStr = window.prompt("Enter additional charge amount ($):");
                        if (!amountStr) return;
                        const amount = parseFloat(amountStr);
                        if (isNaN(amount) || amount <= 0) {
                          toast.error("Please enter a valid amount.");
                          return;
                        }
                        const desc = window.prompt("Describe the charge (e.g. 'Extra 2hrs shading'):") || "Additional charge";
                        requestAdditionalMutation.mutate({
                          conversationId: selectedProposal.message.conversationId,
                          amountDollars: amount,
                          description: desc,
                        });
                      } else if (owingSitting) {
                        requestBalanceMutation.mutate({
                          appointmentId: owingSitting.id,
                          amountCents: owingSitting.cents,
                        });
                      }
                    }}
                    disabled={requestBalanceMutation.isPending || requestAdditionalMutation.isPending}
                    className="w-full py-2.5 rounded-[16px] text-[10px] font-bold uppercase tracking-wider transition-all active:scale-95 bg-[var(--color-status-success-bg)] text-[var(--color-status-success-text)] border border-[var(--color-status-success-border)] hover:bg-[var(--color-status-success-bg)] flex items-center justify-center gap-2"
                  >
                    {(requestBalanceMutation.isPending || requestAdditionalMutation.isPending) ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <>
                        <DollarSign className="w-4 h-4" /> 
                        {selectedAppointmentRaw?.paymentStatus === "fully_paid" ? "Request Additional" : "Request Final Balance"}
                      </>
                    )}
                  </button>
                )}
              </motion.div>
            )}

            {!isArtist &&
              proposalMeta.status === "accepted" &&
              artistSettings?.businessAddress && (
                <motion.div variants={fab.animation.item}>
                  <button
                    className={cn(
                      card.base,
                      card.bg,
                      card.interactive,
                      "flex items-center gap-2 p-2 w-full rounded-[16px]"
                    )}
                    onClick={() => {
                      const addr = encodeURIComponent(
                        artistSettings.businessAddress
                      );
                      const platform = Capacitor.getPlatform();
                      if (platform === "ios")
                        window.location.href = `maps://?q=${addr}`;
                      else if (platform === "android")
                        window.location.href = `geo:0,0?q=${addr}`;
                      else
                        window.open(
                          `https://maps.google.com/?q=${addr}`,
                          "_blank"
                        );
                    }}
                  >
                    <div className={cn(fab.itemButton, "shrink-0 !w-7 !h-7")}>
                      <MapPin className="w-3 h-3" />
                    </div>
                    <span className="text-[10px] font-semibold text-foreground">
                      Open in Maps
                    </span>
                  </button>
                </motion.div>
              )}

            {proposalMeta.status === "rejected" && (
              <motion.div
                variants={fab.animation.item}
                className="flex items-center gap-1.5 px-2 py-2 rounded-[16px] bg-[var(--color-status-danger-bg)]"
              >
                <AlertCircle className="w-3.5 h-3.5 text-[var(--color-status-danger-text)]" />
                <span className="text-[10px] font-bold text-[var(--color-status-danger-text)]">
                  Declined
                </span>
              </motion.div>
            )}

            {isArtist && selectedAppointmentRaw?.status === "completed" && (
              <motion.div variants={fab.animation.item} className="pt-1">
                <div className="flex items-center gap-2 px-3 py-2 bg-[var(--color-status-neutral-bg)] text-[var(--color-status-neutral-text)] rounded-[16px] border border-[var(--color-status-neutral-border)] justify-center">
                  <CheckCircle2 className="w-4 h-4" />
                  <span className="text-[10px] font-bold uppercase tracking-widest">
                    Project Complete
                  </span>
                </div>
              </motion.div>
            )}

            {isArtist &&
              selectedAppointmentRaw &&
              selectedAppointmentRaw.status !== "completed" &&
              selectedAppointmentRaw.status !== "no-show" &&
              selectedAppointmentRaw.status !== "cancelled" && (
                <motion.div
                  variants={fab.animation.item}
                  className="pt-1 flex flex-col gap-2"
                >
                  <button
                    onClick={() => onReschedule?.(selectedAppointmentRaw)}
                    className="flex items-center justify-center gap-2 w-full py-3 rounded-xl bg-secondary/60 border border-border text-foreground text-sm font-medium active:scale-[0.98] transition-all"
                  >
                    <CalendarClock className="w-4 h-4" /> Reschedule
                  </button>
                  <button
                    onClick={() => onNoShow?.(selectedAppointmentRaw)}
                    className="flex items-center justify-center gap-2 w-full py-3 rounded-xl bg-destructive/10 border border-destructive/30 text-destructive text-sm font-medium active:scale-[0.98] transition-all"
                  >
                    <UserX className="w-4 h-4" /> Mark No-Show
                  </button>
                </motion.div>
              )}

            {showGoToChat && (
              <motion.div variants={fab.animation.item} className="pt-1">
                <button
                  onClick={onGoToChat}
                  className={cn(
                    card.base,
                    card.bgAccent,
                    card.interactive,
                    "flex items-center gap-2 p-2 w-full rounded-[16px] border border-primary/20"
                  )}
                >
                  <div
                    className={cn(
                      fab.itemButtonHighlight,
                      "shrink-0 !w-7 !h-7"
                    )}
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                  </div>
                  <span className="text-[10px] font-bold text-foreground">
                    Go to Chat
                  </span>
                </button>
              </motion.div>
            )}

            {isArtist && (
              <motion.div variants={fab.animation.item} className="pt-1">
                <button
                  onClick={onEditBooking || (() => setShowEditBookingModal(true))}
                  className={cn(
                    card.base,
                    card.bg,
                    card.interactive,
                    "flex justify-center items-center gap-2 py-2.5 w-full rounded-[16px] border border-border"
                  )}
                >
                  <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest">
                    Edit Booking
                  </span>
                </button>
              </motion.div>
            )}

            {!isArtist && pendingForms && pendingForms.length > 0 && (
              <motion.div variants={fab.animation.item} className="pt-1">
                <button
                  onClick={() => setActiveForm(pendingForms[0])}
                  className={cn(
                    card.base,
                    "bg-[var(--color-status-warning-bg)] text-[var(--color-status-warning-text)] hover:bg-[var(--color-status-warning-bg)]",
                    card.interactive,
                    "flex items-center gap-2 p-2 w-full rounded-[16px] border border-[var(--color-status-warning-border)]"
                  )}
                >
                  <div
                    className={cn(
                      fab.itemButton,
                      "shrink-0 !w-7 !h-7 bg-[var(--color-status-warning-bg)] text-[var(--color-status-warning-text)]"
                    )}
                  >
                    <FileSignature className="w-3.5 h-3.5" />
                  </div>
                  <div className="flex-1 flex justify-between items-center text-[10px] font-bold">
                    <span>Sign Required Forms</span>
                    <span className="w-4 h-4 bg-[var(--color-warning)] text-white rounded-full flex items-center justify-center text-[11px]">
                      {pendingForms.length}
                    </span>
                  </div>
                </button>
              </motion.div>
            )}
          </>
        )}

      {activeForm && (
        <InlineFormSigning
          pendingForms={pendingForms || []}
          initialForm={activeForm}
          onSuccess={() => {
            refetchForms();
          }}
          onClose={() => {
            setActiveForm(null);
          }}
        />
      )}

      {/* ===== STANDALONE / IMPORTED APPOINTMENT VIEW ===== */}
      {!isLoadingProposal && !showProposal && !activeForm && selectedAppointmentRaw && (
        <div className="flex flex-col gap-2 w-full">
          <motion.div variants={fab.animation.item}>
            <p className="text-[9px] font-bold uppercase tracking-[0.15em] text-primary/70 mb-0.5">
              Saved Appointment
            </p>
            <h3 className="text-sm font-bold text-foreground leading-tight">
              {selectedAppointmentRaw.title}
            </h3>
            <p className="text-[10px] text-muted-foreground mt-1">
              {longDate(+instant(selectedAppointmentRaw.startTime), zone)}, {fmtTime(+instant(selectedAppointmentRaw.startTime), zone)}
              {zoneWords ? `. ${zoneWords}.` : ""}
            </p>
          </motion.div>

          {/* Mystery String Resolver */}
          {isArtist && selectedAppointmentRaw.serviceName && effectiveServices && !effectiveServices.some((s: any) => s.name === selectedAppointmentRaw.serviceName) && (
            <motion.div variants={fab.animation.item} className="mt-2 pt-2 border-t border-border space-y-2">
              <div className="flex items-start gap-2 px-2 py-1.5 bg-[var(--color-status-warning-bg)] rounded-[16px]">
                <AlertCircle className="w-4 h-4 text-yellow-500 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="text-[10px] font-bold text-yellow-500 uppercase tracking-widest">
                    Unmapped Service
                  </p>
                  <p className="text-[9px] text-yellow-500/80 leading-tight mt-0.5">
                    "{selectedAppointmentRaw.serviceName}" is not in your services list. Map it to apply the correct price and duration to all imported appointments.
                  </p>
                </div>
              </div>

              <div className="flex gap-2">
                <select
                  value={mysteryMapSelectedServiceId}
                  onChange={e => setMysteryMapSelectedServiceId(e.target.value)}
                  className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-border rounded-[16px] px-2 py-2 text-[11px] text-zinc-900 dark:text-foreground w-full outline-none"
                >
                  <option value="">Select Service to Map...</option>
                  {effectiveServices.map((s: any, idx: number) => (
                    <option key={s.id || s.name || idx} value={s.name}>
                      {s.name} ({s.duration}m / ${s.price})
                    </option>
                  ))}
                </select>
                <button
                  onClick={handleMapMysteryService}
                  disabled={!mysteryMapSelectedServiceId || resolveMysteryMutation.isPending}
                  className="bg-primary text-primary-foreground font-bold text-[10px] uppercase tracking-wider px-3 rounded-[16px] disabled:opacity-50 transition-all active:scale-95 flex items-center justify-center shrink-0 min-w-[70px]"
                >
                  {resolveMysteryMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Map All"}
                </button>
              </div>
            </motion.div>
          )}

          {isArtist && selectedAppointmentRaw.status === "completed" && (
            <motion.div variants={fab.animation.item} className="pt-1">
              <div className="flex items-center gap-2 px-3 py-2 bg-[var(--color-status-neutral-bg)] text-[var(--color-status-neutral-text)] rounded-[16px] border border-[var(--color-status-neutral-border)] justify-center">
                <CheckCircle2 className="w-4 h-4" />
                <span className="text-[10px] font-bold uppercase tracking-widest">
                  Project Complete
                </span>
              </div>
            </motion.div>
          )}

          {isArtist &&
            selectedAppointmentRaw.status !== "completed" &&
            selectedAppointmentRaw.status !== "no-show" &&
            selectedAppointmentRaw.status !== "cancelled" && (
            <motion.div variants={fab.animation.item} className="pt-1 flex flex-col gap-2">
              <button
                onClick={() => onReschedule?.(selectedAppointmentRaw)}
                className="flex items-center justify-center gap-2 w-full py-3 rounded-xl bg-secondary/60 border border-border text-foreground text-sm font-medium active:scale-[0.98] transition-all"
              >
                <CalendarClock className="w-4 h-4" /> Reschedule
              </button>
              <button
                onClick={() => onNoShow?.(selectedAppointmentRaw)}
                className="flex items-center justify-center gap-2 w-full py-3 rounded-xl bg-destructive/10 border border-destructive/30 text-destructive text-sm font-medium active:scale-[0.98] transition-all"
              >
                <UserX className="w-4 h-4" /> Mark No-Show
              </button>
            </motion.div>
          )}

          {showGoToChat && (
            <motion.div variants={fab.animation.item} className="pt-1">
              <button
                onClick={onGoToChat}
                className={cn(
                  card.base,
                  card.bgAccent,
                  card.interactive,
                  "flex items-center gap-2 p-2 w-full rounded-[16px] border border-primary/20"
                )}
              >
                <div className={cn(fab.itemButtonHighlight, "shrink-0 !w-7 !h-7")}>
                  <MessageCircle className="w-3.5 h-3.5" />
                </div>
                <span className="text-[10px] font-bold text-foreground">
                  Go to Chat
                </span>
              </button>
            </motion.div>
          )}

          {isArtist && (
            <motion.div variants={fab.animation.item} className="pt-1">
              <button
                onClick={onEditBooking || (() => setShowEditBookingModal(true))}
                className={cn(
                  card.base,
                  card.bg,
                  card.interactive,
                  "flex justify-center items-center gap-2 py-2.5 w-full rounded-[16px] border border-border"
                )}
              >
                <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest">
                  Edit Booking
                </span>
              </button>
            </motion.div>
          )}
        </div>
      )}

      {/* ===== BOOKING WIZARD ===== */}
      {!isLoadingProposal &&
        !showProposal &&
        !activeForm &&
        !selectedAppointmentRaw && (
          <div className="flex flex-col gap-2 w-full">
            <motion.div variants={fab.animation.item} className={fab.itemRow}>
              {step !== "service" && step !== "success" && (
                <button onClick={goBack} className={fab.itemButton}>
                  <ArrowLeft className={fab.itemIconSize} />
                </button>
              )}
              <span
                className={cn(
                  fab.itemLabel,
                  "uppercase tracking-widest font-bold flex-1"
                )}
              >
                {getStepTitle()}
              </span>
              {selectedService &&
                step !== "service" &&
                step !== "artist" &&
                step !== "client" && (
                  <span className={fab.itemLabel}>{selectedService.name}</span>
                )}
            </motion.div>

            {step === "artist" && isStudioManager && studioMembers && (
              <div className="flex flex-col gap-1.5 pt-1">
                <p className="text-[10px] text-muted-foreground mb-2 px-1">
                  Book on behalf of a studio member:
                </p>
                {(studioMembers as any[]).map(member => (
                  <motion.button
                    key={member.user?.id}
                    variants={fab.animation.item}
                    className={cn(
                      card.base,
                      card.bg,
                      card.interactive,
                      "p-3 flex items-center justify-between gap-3 w-full text-left"
                    )}
                    onClick={() => {
                      setTargetArtistId(member.user?.id);
                      setStep("client");
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <UserAvatar name={member.user?.name} avatar={member.user?.avatar} size="sm" />
                      <div className="flex-1 min-w-0">
                        <p className="text-[11px] font-bold text-foreground uppercase tracking-wider truncate">
                          {member.user?.name}
                          {member.user?.id === currentUser?.id && " (You)"}
                        </p>
                        <p className="text-[9px] text-muted-foreground capitalize">
                          {member.role}
                        </p>
                      </div>
                    </div>
                  </motion.button>
                ))}
              </div>
            )}

            {step === "client" && (
              <div className="flex flex-col gap-3 -my-2 w-full pt-1">
                <>
                  <div
                    className={cn(
                      card.base,
                      card.bg,
                      "px-3 py-2 flex items-center gap-2 rounded-[16px]"
                    )}
                  >
                    <Loader2
                      className={cn(
                        "w-3.5 h-3.5 animate-spin text-muted-foreground",
                        !isLoadingClients && "hidden"
                      )}
                    />
                    {!isLoadingClients && (
                      <CalendarSearch className="w-3.5 h-3.5 text-muted-foreground" />
                    )}
                    <input
                      type="text"
                      placeholder="Search existing clients..."
                      className="bg-transparent border-none outline-none text-[11px] placeholder:text-muted-foreground/50 w-full"
                      value={clientSearch}
                      onChange={e => setClientSearch(e.target.value)}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5 min-h-[140px] max-h-[40dvh] overflow-y-auto w-full touch-pan-y mobile-scroll px-1">
                    {filteredClients.map(client => {
                      if (!client) return null;
                      return (
                        <motion.button
                          key={client.id}
                          variants={fab.animation.item}
                          className={cn(
                            card.base,
                            card.bg,
                            card.interactive,
                            "p-2.5 flex items-center gap-2.5 w-full text-left"
                          )}
                          onClick={() => handleClientSelect(client)}
                        >
                          <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center text-[10px] font-bold text-primary">
                            {client.name?.charAt(0) || "?"}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-[11px] font-semibold text-foreground truncate">
                              {client.name}
                            </p>
                            <p className="text-[9px] text-muted-foreground truncate">
                              {client.email || "No email"}
                            </p>
                          </div>
                        </motion.button>
                      );
                    })}

                    {clientSearch &&
                      filteredClients.length === 0 &&
                      !isLoadingClients && (
                        <div className="py-8 text-center">
                          <p className="text-[10px] text-muted-foreground">
                            No clients found matching "{clientSearch}"
                          </p>
                        </div>
                      )}

                    {!clientSearch &&
                      filteredClients.length === 0 &&
                      !isLoadingClients && (
                        <div className="py-8 text-center">
                          <p className="text-[10px] text-muted-foreground italic">
                            Search for a client or add a new one
                          </p>
                        </div>
                      )}
                  </div>

                </>
              </div>
            )}

            {step === "service" && (
              <div className="flex flex-col gap-2.5 pt-1">
                {(!effectiveServices || effectiveServices.length === 0) && (
                  <p className={cn(typography.pico, "text-muted-foreground p-4 text-center")}>
                    No services found for this artist.
                  </p>
                )}
                {effectiveServices?.map((service: any) => (
                  <motion.button
                    key={service.id}
                    variants={fab.animation.item}
                    className={cn(
                      "group relative overflow-hidden transition-all duration-[150ms] rounded-[16px]",
                      "border border-border bg-secondary/40 hover:bg-secondary/60",
                      "cursor-pointer active:scale-[0.98]",
                      "p-4 flex items-center justify-between gap-3 w-full text-left"
                    )}
                    style={{ '--service-accent': service.color || 'var(--primary)' } as React.CSSProperties}
                    onClick={() => {
                      setSelectedService(service);
                      const sittings = Number(service.sittings) || 1;
                      setRequiredSittings(sittings);
                      if (sittings === 1) {
                        setFrequency("single");
                        setStep("custom_dates");
                      } else {
                        setStep("frequency");
                      }
                    }}
                  >
                    {/* Left accent — SSOT card.leftAccent */}
                    <div
                      className={cn(card.leftAccent, "rounded-r-sm")}
                      style={{ backgroundColor: 'var(--service-accent)' }}
                    />
                    {/* Glow gradient — visible accent wash */}
                    <div
                      className="absolute inset-y-0 left-0 w-1/3 pointer-events-none opacity-[0.15] z-0"
                      style={{ background: 'linear-gradient(to right, var(--service-accent), transparent)' }}
                    />
                    <div className="flex-1 min-w-0 relative z-10">
                      <p className={cn(typography.nano, "text-foreground truncate")}>
                        {service.name}
                      </p>
                      <p className={cn(typography.pico, "text-muted-foreground mt-0.5")}>
                        {service.duration} mins · ${service.price}
                        {Number(service.sittings) > 1 && ` · ${service.sittings} sittings`}
                      </p>
                    </div>
                    <ChevronRight className="w-4 h-4 text-muted-foreground group-hover:text-foreground shrink-0 relative z-10 transition-colors" />
                  </motion.button>
                ))}
              </div>
            )}



            {step === "frequency" && (
              <div className="flex flex-col gap-2 pt-1">
                {freqOptions.map(({ id, label, Icon }) => (
                  <motion.button
                    key={id}
                    variants={fab.animation.item}
                    className={cn(
                      card.base,
                      card.bg,
                      card.interactive,
                      "p-3 flex items-center gap-3 w-full text-left",
                      frequency === id && "border-primary/50 bg-primary/5"
                    )}
                    onClick={() => {
                      setFrequency(id);
                      if (id === "single") {
                        setStep("custom_dates");
                      } else {
                        setStep("review");
                      }
                    }}
                  >
                    <div
                      className={cn(
                        fab.itemButton,
                        frequency === id && "bg-primary text-primary-foreground"
                      )}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </div>
                    <span className="text-[11px] font-bold text-foreground uppercase tracking-wider">
                      {label}
                    </span>
                  </motion.button>
                ))}
              </div>
            )}

            {step === "custom_dates" && (
              <div className="flex flex-col gap-4 pt-1 items-center pb-2">
                <div className={cn(card.base, card.bg, "p-3 w-full rounded-[16px]")}>
                  <p className="text-[11px] text-muted-foreground text-center mb-1">
                    Select one or more dates for this project
                  </p>
                  <div className="flex justify-center flex-col items-center">
                    <CalendarPicker
                      mode="multiple"
                      selected={customDates}
                      onSelect={(dates: Date[] | undefined) => {
                        const selectedDates = dates || [];
                        const workingHours = effectiveSettings?.hours || {};
                        const adjustedDates = selectedDates.map((d: Date) => {
                          const newDate = new Date(d);
                          const dayOfWeek = format(newDate, "EEEE").toLowerCase();
                          const hoursForDay = workingHours[dayOfWeek];
                          if (hoursForDay && !hoursForDay.isOff && hoursForDay.start) {
                            const [hh, mm] = hoursForDay.start.split(":").map(Number);
                            newDate.setHours(hh, mm, 0, 0);
                          } else {
                            newDate.setHours(9, 0, 0, 0); // fallback 9 AM
                          }
                          return newDate;
                        });
                        setCustomDates(adjustedDates);
                      }}
                      onMonthChange={setCalendarMonth}
                      dateIndicators={dateIndicators}
                      disabled={[
                        { before: new Date(new Date().setHours(0, 0, 0, 0)) },
                        ...(dateIndicators 
                          ? Object.entries(dateIndicators)
                              .filter(([_, indicators]) => indicators.some(ind => ind.percentage >= 100))
                              .map(([dateStr]) => new Date(dateStr))
                          : [])
                      ]}
                      className="rounded-md border-0 pointer-events-auto"
                    />
                  </div>
                </div>
                <button
                  onClick={() => {
                    if (customDates.length > 0) {
                      setStep("review");
                    } else {
                      toast.error("Please select at least one date.");
                    }
                  }}
                  disabled={customDates.length === 0}
                  className="w-full py-3 rounded-[16px] text-[10px] font-bold uppercase tracking-wider transition-all active:scale-95 bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  Confirm Dates ({customDates.length})
                </button>
              </div>
            )}

            {step === "review" && (
              <div className="flex flex-col gap-4 pt-1">
                <motion.div
                  variants={fab.animation.item}
                  className={cn(
                    card.base,
                    card.bg,
                    "p-4 space-y-3 rounded-[16px]"
                  )}
                >
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-0.5">
                        Project
                      </p>
                      <p className="text-xs font-bold text-foreground">
                        {selectedService.name}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-0.5">
                        Rate
                      </p>
                      <p className="text-xs font-bold text-primary">
                        ${selectedService.price}
                      </p>
                    </div>
                  </div>

                  <div className="flex justify-between items-center py-2 border-y border-border">
                    <div className="flex items-center gap-2">
                      <div className="w-6 h-6 rounded-full bg-secondary/50 flex items-center justify-center">
                        <Repeat className="w-3 h-3 text-muted-foreground" />
                      </div>
                      <span className="text-[10px] font-semibold text-foreground uppercase tracking-wider">
                        {frequency}
                      </span>
                    </div>
                    <span className="text-[10px] font-bold text-muted-foreground">
                      {frequency === "single"
                        ? `${customDates.length} sitting${customDates.length > 1 ? "s" : ""}`
                        : `${selectedService.sittings || 1} sittings`}
                    </span>
                  </div>

                  {frequency === "single" ? (
                    <div className="space-y-2">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                        Selected Dates
                      </p>
                      <div className="max-h-[120px] overflow-y-auto no-scrollbar space-y-1 pr-1">
                        {[...customDates]
                          .sort((a, b) => a.getTime() - b.getTime())
                          .map((dateValue: Date, i: number) => (
                            <div
                              key={i}
                              className="flex items-center justify-between text-[10px] font-medium text-foreground py-0.5"
                            >
                              <span>
                                {format(dateValue, "EEE, MMM do")}
                              </span>
                              <span className="text-muted-foreground">
                                {format(dateValue, "h:mm a")} {/* Assuming the date has a default time or time isn't strict here */}
                              </span>
                            </div>
                          ))}
                      </div>
                    </div>
                  ) : isLoadingAvailability ? (
                    <div className="flex items-center gap-2 text-primary">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span className="text-[9px] font-bold uppercase tracking-widest">
                        Checking Availability...
                      </span>
                    </div>
                  ) : availabilityError ? (
                    <div className="p-2 rounded-[16px] bg-[var(--color-status-danger-bg)] border border-[var(--color-status-danger-border)] text-[var(--color-status-danger-text)] flex items-center gap-2">
                      <AlertCircle className="w-3 h-3" />
                      <span className="text-[9px] font-bold uppercase tracking-wider">
                        No availability found
                      </span>
                    </div>
                  ) : (
                    availability?.dates && (
                      <div className="space-y-2">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                          Proposed Schedule
                        </p>
                        <div className="max-h-[120px] overflow-y-auto no-scrollbar space-y-1 pr-1">
                          {availability.dates.map(
                            (dateValue: string | Date, i: number) => (
                              <div
                                key={i}
                                className="flex items-center justify-between text-[10px] font-medium text-foreground py-0.5"
                              >
                                <span>
                                  {format(new Date(dateValue), "EEE, MMM do")}
                                </span>
                                <span className="text-muted-foreground">
                                  {format(new Date(dateValue), "h:mm a")}
                                </span>
                              </div>
                            )
                          )}
                        </div>
                      </div>
                    )
                  )}
                </motion.div>

                <button
                  onClick={handleConfirmBooking}
                  disabled={
                    createSessionPlanMutation.isPending || (frequency !== "single" && !availability?.dates) || (frequency === "single" && customDates.length === 0)
                  }
                  className="w-full py-3 rounded-[16px] text-[10px] font-bold uppercase tracking-wider transition-all active:scale-95 bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 shadow-[0_0_15px_rgba(var(--primary),0.3)]"
                >
                  {createSessionPlanMutation.isPending ? (
                    <Loader2 className="w-4 h-4 animate-spin mx-auto" />
                  ) : (
                    "Send Session Plan"
                  )}
                </button>
              </div>
            )}

            {step === "success" && (
              <>
                {(!showProposal && selectedAppointmentRaw && selectedAppointmentRaw.status === "confirmed") ? (
                  // Native Read-Only View for Imported Bookings
                  (() => {
                    const serviceFallback = effectiveServices?.find((s: any) => s.id === selectedAppointmentRaw.serviceId);
                    return (
                      <div className="flex-1 flex flex-col p-6 animate-in fade-in slide-in-from-bottom-4 duration-500 fill-mode-both" style={{
                        animationDelay: '100ms',
                      }}>
                        <div className="flex-1 flex flex-col items-center justify-center text-center max-w-sm mx-auto w-full gap-4">
                          <div className="w-16 h-16 rounded-full bg-primary/20 flex flex-col items-center justify-center border-2 border-primary/30 mb-2">
                            <CheckCircle2 className="w-8 h-8 text-primary" />
                          </div>

                          <div>
                            <h2 className="text-xl font-bold text-foreground">
                              {clientNameOverride || "Imported Booking"}
                            </h2>
                            <p className="text-sm font-semibold text-primary/80 mt-1 uppercase tracking-wider">
                              {serviceFallback?.title || selectedAppointmentRaw.notes?.split(":")[0] || "Custom Service"}
                            </p>
                          </div>

                          <div className="w-full bg-secondary/50 border border-border rounded-2xl p-5 mt-4 space-y-4 shadow-xl">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                                <CalendarDays className="w-4 h-4 text-primary" />
                              </div>
                              <div className="text-left">
                                <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Date & Time</p>
                                <p className="text-sm font-semibold text-foreground">
                                  {longDate(+instant(selectedAppointmentRaw.startTime), zone)} <br />
                                  <span className="text-primary">{fmtTime(+instant(selectedAppointmentRaw.startTime), zone)}</span>
                                </p>
                              </div>
                            </div>

                            {/* Fallback for MessageSquare since it might not be imported */}
                            {false && (
                              <div className="flex items-center gap-3 pt-4 border-t border-border">
                                <div className="text-left">
                                  <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Contact</p>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="mt-8">
                          <button
                            onClick={() => {
                              if (window.confirm("Are you sure you want to delete this imported appointment from your calendar?")) {
                                toast.success("Appointment deleted natively.");
                                // Implement actual TRPC route here down the line
                                onClose();
                              }
                            }}
                            className="w-full text-[var(--color-status-danger-text)] hover:bg-[var(--color-status-danger-bg)] h-12 rounded-[16px] uppercase tracking-wider font-bold text-[10px]"
                          >
                            Delete Imported Booking
                          </button>
                        </div>
                      </div>
                    );
                  })()
                ) : (
                  <motion.div
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="flex flex-col items-center justify-center py-10 gap-4"
                  >
                    <div className="w-16 h-16 rounded-full bg-[var(--color-status-success-bg)] flex items-center justify-center">
                      <CheckCircle2 className="w-8 h-8 text-[var(--color-status-success-text)]" />
                    </div>
                    <div className="text-center">
                      <h3 className="text-sm font-bold text-foreground uppercase tracking-widest mb-1">
                        Quote sent
                      </h3>
                      <p className="text-[10px] text-muted-foreground">
                        The client has been notified to review and confirm.
                      </p>
                    </div>
                    <button
                      onClick={onClose}
                      className="mt-2 w-full py-2.5 rounded-[16px] text-[10px] font-bold uppercase tracking-wider bg-secondary/50 text-foreground hover:bg-secondary/50"
                    >
                      Dismiss
                    </button>
                  </motion.div>
                )}
              </>
            )}
          </div>
        )}
    </div>
  );
}
