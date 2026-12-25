import { useState } from "react";
import { useRoute, useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { SheetShell } from "@/components/ui/overlays/sheet-shell";
import { getAssetUrl } from "@/lib/assets";
import { Sparkles } from "lucide-react";
import { LiveStage } from "../design/live";
import { savedKeys } from "../design/calendarDays";
import { useSavedDays } from "../data/useSavedDays";
import { QuoteSheetHost, openQuote } from "../flow/quote";
import { formatAud } from "../flow/money";
import {
  Action,
  Avatar,
  Feedback,
  Panel,
  Row,
  Screen,
  Section,
  Status,
} from "../design/primitives";
export default function Lead() {
  const [, params] = useRoute("/lead/:id");
  const [, go] = useLocation();
  const id = Number(params?.id);
  const query = trpc.funnel.getLead.useQuery(
    { leadId: id },
    { enabled: Number.isSafeInteger(id) && id > 0, retry: false }
  );
  const [archive, setArchive] = useState(false);
  const utils = trpc.useUtils();
  const update = trpc.funnel.updateLeadStatus.useMutation({
    onSuccess: () => {
      void query.refetch();
      void utils.funnel.getLeads.invalidate();
      void utils.dashboard.invalidate();
      setArchive(false);
    },
  });
  const lead = query.data;
  const [checking, setChecking] = useState(false);
  const confirmPaid = trpc.appointments.confirmDeposit.useMutation({
    onSuccess: () => {
      setChecking(false);
      void query.refetch();
      void utils.funnel.getLeads.invalidate();
      void utils.appointments.invalidate();
      void utils.dashboard.invalidate();
    },
  });
  // a request nobody has claimed is answered by email; read again whenever a quote is sent from here
  const told = trpc.sessionPlans.clientNotEmailed.useQuery(
    { conversationId: lead?.conversationId ?? 0 },
    { enabled: !!lead?.conversationId && !lead.clientId, retry: false }
  );
  /** They said they paid by bank or in cash, and the artist has not confirmed it. */
  const reported =
    lead?.status === "deposit_pending" &&
    !lead.depositVerifiedAt &&
    (lead.depositMethod === "bank_transfer" || lead.depositMethod === "cash");
  async function openConversation() {
    if (!lead?.conversationId) return;
    if (lead.status === "new") {
      try {
        await update.mutateAsync({ leadId: lead.id, status: "contacted" });
      } catch {
        return;
      }
    }
    go(`/chat/${lead.conversationId}`);
  }
  return (
    <Screen
      title="Booking request"
      subtitle={lead?.clientName}
      back="/conversations"
      wide
    >
      <Feedback
        loading={query.isLoading}
        error={query.error}
        onRetry={() => query.refetch()}
      />
      {lead && (
        <div className="v3-grid">
          <section className="v3-stack">
            <RequestPostcard lead={lead} />
            <Row
              title={lead.clientName}
              icon={<Avatar name={lead.clientName} />}
              trailing={<Status>{lead.status.replaceAll("_", " ")}</Status>}
            />
            <Panel>
              <h2>{lead.projectType || "Their idea"}</h2>
              <p style={{ whiteSpace: "pre-wrap" }}>
                {lead.projectDescription || "No description supplied."}
              </p>
              <dl className="v3-facts">
                {[
                  ["Placement", lead.placement],
                  ["Size", lead.estimatedSize],
                  ["Styles", lead.stylePreferences.join(", ")],
                  ["Budget", lead.budgetLabel],
                  ["Timeframe", lead.preferredTimeframe],
                ]
                  .filter(([, value]) => value)
                  .map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
              </dl>
            </Panel>
            <Section title="References & placement">
              <div className="v3-file-grid">
                {[...lead.referenceImages, ...lead.bodyPlacementImages].map(
                  (url, index) => (
                    <a
                      key={`${url}-${index}`}
                      href={getAssetUrl(url)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <img
                        src={getAssetUrl(url)}
                        alt={`Client reference ${index + 1}`}
                        loading="lazy"
                      />
                    </a>
                  )
                )}
              </div>
              {!lead.referenceImages.length &&
                !lead.bodyPlacementImages.length && (
                  <p className="v3-muted">No images supplied.</p>
                )}
            </Section>
          </section>
          <section className="v3-stack">
            {lead && reported ? (
              <Panel>
                <h2>Check their deposit</h2>
                <p>
                  {lead.clientName} says they paid
                  {lead.depositAmount
                    ? ` ${formatAud(lead.depositAmount)}`
                    : ""}{" "}
                  {lead.depositMethod === "cash"
                    ? "in cash"
                    : "by bank transfer"}
                  . Once you have the money, mark it paid.
                </p>
                {lead.conversationId ? (
                  <Action onClick={() => setChecking(true)}>
                    Mark deposit paid
                  </Action>
                ) : null}
              </Panel>
            ) : null}
            {lead && told.data?.notEmailed ? (
              <Panel>
                <h2>{lead.clientName} was not emailed</h2>
                <p role="status">
                  Your last message or quote is saved, but we could not email
                  them about it: their address has had all the emails we send it
                  in a day. Contact them yourself with the details below.
                </p>
              </Panel>
            ) : null}
            <Panel>
              <h2>Next step</h2>
              {lead.conversationId ? (
                <>
                  <p>
                    {lead.status === "proposal_sent"
                      ? "A quote is with your client. It holds no dates: they stay free until the deposit is paid."
                      : "Send a quote with dates from your free time, or talk the idea through first."}
                  </p>
                  <Action
                    disabled={update.isPending}
                    onClick={() => openQuote({ leadId: lead.id })}
                  >
                    {lead.status === "proposal_sent"
                      ? "Send another quote"
                      : "Write a quote"}
                  </Action>
                  <Action
                    tone="secondary"
                    disabled={update.isPending}
                    onClick={openConversation}
                  >
                    Open conversation
                  </Action>
                </>
              ) : (
                <p>
                  This older request has no linked conversation, so a quote
                  cannot reach them. Use the supplied contact details to follow
                  up.
                </p>
              )}
              <div className="v3-stack">
                <a
                  className="v3-action v3-action-secondary"
                  href={`mailto:${lead.clientEmail}?subject=${encodeURIComponent("Your tattoo booking request")}`}
                >
                  Email {lead.clientName}
                </a>
                {lead.clientPhone && (
                  <a
                    className="v3-action v3-action-secondary"
                    href={`tel:${lead.clientPhone}`}
                  >
                    Call {lead.clientPhone}
                  </a>
                )}
              </div>
            </Panel>
            {update.error && <p role="alert">{update.error.message}</p>}
            {lead.status !== "archived" && (
              <Action
                tone="quiet"
                disabled={update.isPending}
                onClick={() => setArchive(true)}
              >
                Archive request
              </Action>
            )}
          </section>
        </div>
      )}
      <SheetShell
        isOpen={checking}
        title="Mark this deposit paid?"
        onClose={() => {
          if (!confirmPaid.isPending) setChecking(false);
        }}
      >
        <div className="v3-stack">
          <p>
            Only do this once you have the money. Any dates waiting on a deposit
            in this conversation are confirmed.
          </p>
          {confirmPaid.error && <p role="alert">{confirmPaid.error.message}</p>}
          <Action
            disabled={confirmPaid.isPending || !lead?.conversationId}
            onClick={() =>
              lead?.conversationId &&
              confirmPaid.mutate({ conversationId: lead.conversationId })
            }
          >
            {confirmPaid.isPending ? "Saving…" : "Mark deposit paid"}
          </Action>
        </div>
      </SheetShell>
      <SheetShell
        isOpen={archive}
        title="Archive this request?"
        onClose={() => {
          if (!update.isPending) setArchive(false);
        }}
      >
        <div className="v3-stack">
          <p>
            The request leaves the new-enquiry list. Existing conversations and
            bookings remain available.
          </p>
          {update.error && <p role="alert">{update.error.message}</p>}
          <Action
            disabled={update.isPending || !lead}
            onClick={() =>
              lead && update.mutate({ leadId: lead.id, status: "archived" })
            }
          >
            {update.isPending ? "Archiving…" : "Archive request"}
          </Action>
        </div>
      </SheetShell>
      <QuoteSheetHost />
    </Screen>
  );
}

/** The request as a postcard: their first reference, budget and timing, their words, and any day you saved. */
function RequestPostcard({
  lead,
}: {
  lead: {
    clientName: string;
    clientId?: string | null;
    conversationId?: number | null;
    projectType?: string | null;
    projectDescription?: string | null;
    placement?: string | null;
    budgetLabel?: string | null;
    preferredTimeframe?: string | null;
    referenceImages: string[];
  };
}) {
  const image = lead.referenceImages[0];
  const day = useSavedDays().get(savedKeys(lead.clientId, lead.conversationId));
  return (
    <LiveStage className="iosm-postcard">
      {image ? (
        <img src={getAssetUrl(image)} alt="" />
      ) : (
        <span className="iosm-postcard-blank" aria-hidden="true">
          <Sparkles />
        </span>
      )}
      <span className="iosm-postcard-copy">
        <i>
          {[lead.budgetLabel || "Budget to discuss", lead.preferredTimeframe]
            .filter(Boolean)
            .join(" · ")}
        </i>
        <b>{lead.clientName}</b>
        <q>{lead.projectDescription || "No description yet"}</q>
        <em>
          {(lead.projectType || "Tattoo").replace(/-/g, " ")}
          {lead.placement ? `, ${lead.placement.toLowerCase()}` : ""}
        </em>
        {day && (
          <u>
            Day saved:{" "}
            {new Date(`${day}T12:00`).toLocaleDateString("en-AU", {
              weekday: "short",
              day: "numeric",
              month: "short",
            })}
          </u>
        )}
      </span>
    </LiveStage>
  );
}
