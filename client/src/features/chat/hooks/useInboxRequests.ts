import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { useCallback, useMemo } from "react";

export interface InboxRequest {
  type: "lead" | "consultation";
  id: number;
  leadId: number | null;
  name: string;
  subject: string;
  description: string | null;
  date: string | null;
  data: any;
}

/**
 * Hook to fetch and merge all types of inbox requests (Leads, Consultations)
 * Centralizes deduction and sorting logic (SSOT)
 */
/** "full-day" as the request row says it: "Full day". */
const sentence = (value: unknown) => {
  const text = String(value ?? "")
    .replace(/[-_]+/g, " ")
    .trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
};

/** The most new leads read at once: a full page may not be all of them. */
const LEADS_LIMIT = 50;

export function useInboxRequests({
  enabled = true,
  refetchInterval = 10000,
  includeSeen = false,
}: {
  enabled?: boolean;
  refetchInterval?: number;
  /**
   * Keep a signed-in client's request the artist has looked at but not answered: replying or quoting
   * is what answers it. Left out, only unseen ones are listed.
   */
  includeSeen?: boolean;
} = {}) {
  const { user } = useAuth();
  const isArtist = user?.role === "artist" || user?.role === "admin";

  // 1. Fetch Leads
  const {
    data: leadsData,
    isLoading: leadsLoading,
    error: leadsError,
    refetch: refetchLeads,
  } = trpc.funnel.getLeads.useQuery(
    { status: "new", limit: LEADS_LIMIT, offset: 0 },
    {
      enabled: !!user && isArtist && enabled,
      refetchInterval,
    }
  );

  // 2. Fetch Pending Consultations
  const {
    data: consultationsData,
    isLoading: consultationsLoading,
    error: consultationsError,
    refetch: refetchConsultations,
  } = trpc.consultations.list.useQuery(
    { status: "pending" },
    {
      enabled: !!user && isArtist && enabled,
      refetchInterval,
    }
  );

  // 3. Centralized Derivation (SSOT)
  const requestItems = useMemo(() => {
    const items: InboxRequest[] = [];
    if (!isArtist) return items;

    // Add leads
    if (leadsData?.leads) {
      leadsData.leads.forEach(lead => {
        const l = lead as any;
        items.push({
          type: "lead",
          id: l.id,
          leadId: l.id,
          name: l.clientName || "Unknown Client",
          subject: sentence(l.projectType) || "New request",
          description: l.projectDescription || null,
          date: l.createdAt || null,
          data: l,
        });
      });
    }

    // Add consultations (deduplicated)
    if (consultationsData) {
      consultationsData.forEach((consult: any) => {
        // A viewed one also has its place in the conversation list. One saved with a lead is waiting only
        // while its lead is, and the lead is listed for it.
        // One quoted since it was sent is answered, even if it was never marked so.
        if (
          consult.viewed &&
          (!includeSeen || consult.leadId || consult.quotedSince)
        )
          return;

        // The public form saves a lead and its consultation together, and the lead says whether the
        // request is still new: one already quoted or archived does not come back as its consultation.
        const leadsRead = leadsData?.leads;
        if (
          consult.leadId &&
          (leadsRead ? leadsRead.length < LEADS_LIMIT : leadsLoading)
        ) {
          if (!leadsRead?.some(lead => (lead as any).id === consult.leadId))
            return;
        }

        // Check if any lead already in items points to this consultation
        const isDuplicate = items.some(
          item =>
            item.type === "lead" &&
            ((item.data as any).consultationId === consult.id ||
              (!!consult.leadId && item.id === consult.leadId))
        );

        if (!isDuplicate) {
          items.push({
            type: "consultation",
            id: consult.id,
            leadId: consult.leadId || null,
            name: consult.client?.name || "Unknown Client",
            subject: consult.subject || "New request",
            description: consult.description || null,
            date: consult.createdAt || null,
            data: consult,
          });
        }
      });
    }

    // Sort by date (newest first)
    return items.sort((a, b) => {
      const dateA = a.date ? new Date(a.date).getTime() : 0;
      const dateB = b.date ? new Date(b.date).getTime() : 0;
      return dateB - dateA;
    });
  }, [leadsData, leadsLoading, consultationsData, isArtist, includeSeen]);

  const refetch = useCallback(async () => {
    if (isArtist) await Promise.all([refetchLeads(), refetchConsultations()]);
  }, [isArtist, refetchLeads, refetchConsultations]);

  const value = useMemo(
    () => ({
      requestItems,
      isLoading: leadsLoading || consultationsLoading,
      isArtist,
      error: isArtist ? leadsError || consultationsError : null,
      /** One of the two lists has never loaded, so a request may be missing. */
      missing:
        isArtist &&
        ((!!leadsError && !leadsData) ||
          (!!consultationsError && !consultationsData)),
      refetch,
    }),
    [
      requestItems,
      leadsLoading,
      consultationsLoading,
      isArtist,
      leadsError,
      consultationsError,
      leadsData,
      consultationsData,
      refetch,
    ]
  );

  return value;
}
