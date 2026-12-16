import { instant } from "@/features/workspace/bookingPresentation";

/** A sitting as projects.summary lists it, the shape the older screens pass. */
export interface SessionRuleInput {
  id: number;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  status: string;
  remainingCents: number;
  sessionPlanId?: number | null;
  pendingRequest?: {
    id: number;
    amountCents: number;
    expiresAt: string | null;
  } | null;
}

export type SessionActionMode = "finish" | "reschedule" | "cancel" | "no-show";

/**
 * What can be done to a sitting now, the one rule for every screen: finishing and no-show open once a
 * confirmed sitting has started, and nothing changes on a cancelled, no-show or settled one.
 */
export function availableSessionActions(
  s: SessionRuleInput,
  now = new Date()
): SessionActionMode[] {
  return sittingActions(s, now);
}

/** The same rule, reading only what it needs. */
export function sittingActions(
  s: Pick<SessionRuleInput, "startsAt" | "status" | "remainingCents"> & {
    pendingRequest?: unknown;
  },
  now = new Date()
): SessionActionMode[] {
  if (
    ["cancelled", "no-show"].includes(s.status) ||
    (s.status === "completed" && s.remainingCents <= 0)
  )
    return [];
  const canFinish =
    s.status === "completed" ||
    (s.status === "confirmed" && instant(s.startsAt) <= now);
  const actions: SessionActionMode[] = [];
  if (canFinish && (s.status !== "completed" || !s.pendingRequest))
    actions.push("finish");
  if (s.status !== "completed") {
    actions.push("reschedule");
    if (canFinish) actions.push("no-show");
    actions.push("cancel");
  }
  return actions;
}
