/**
 * Business Task Generator Service
 *
 * Implements the Revenue Protection Algorithm for generating
 * prioritized business tasks based on real data.
 */

import * as schema from "../../drizzle/schema";
import { getBankDetailLabels } from "../../shared/utils/bankDetails";
import { requestType } from "../../shared/requestDetails";
import {
  formatLocalTime,
  getBusinessTimezone,
} from "../../shared/utils/timezone";

/** Extract first name from a full name string */
function firstName(name: string | null | undefined): string {
  if (!name) return "there";
  return name.split(/\s+/)[0];
}
import {
  eq,
  and,
  desc,
  asc,
  gte,
  lt,
  lte,
  isNull,
  or,
  sql,
  ne,
} from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";

// ==========================================
// TYPES
// ==========================================

export type TaskTier = "tier1" | "tier2" | "tier3" | "tier4";
export type PriorityLevel = "critical" | "high" | "medium" | "low";
export type ActionType = "in_app" | "sms" | "email" | "external";

export interface BusinessTask {
  taskType: string;
  taskTier: TaskTier;
  title: string;
  context: string;
  priorityScore: number;
  priorityLevel: PriorityLevel;
  relatedEntityType: string | null;
  relatedEntityId: string | null;
  clientId: string | null;
  clientName: string | null;
  actionType: ActionType;
  smsNumber: string | null;
  smsBody: string | null;
  emailRecipient: string | null;
  emailSubject: string | null;
  emailBody: string | null;
  deepLink: string | null;
  conversationId: number | null;
  dueAt: Date | null;
  expiresAt: Date | null;
}

// ==========================================
// CONSTANTS & BENCHMARKS
// ==========================================

const BENCHMARKS = {
  // Response time benchmarks (in seconds)
  ELITE_RESPONSE_TIME: 15 * 60, // 15 minutes
  EXCELLENT_RESPONSE_TIME: 60 * 60, // 1 hour
  GOOD_RESPONSE_TIME: 4 * 60 * 60, // 4 hours
  AVERAGE_RESPONSE_TIME: 24 * 60 * 60, // 24 hours

  // Task completion benchmarks
  ELITE_COMPLETION_RATE: 90,
  EXCELLENT_COMPLETION_RATE: 80,
  GOOD_COMPLETION_RATE: 70,
  AVERAGE_COMPLETION_RATE: 65,

  // Follow-up benchmarks
  ELITE_FOLLOWUP_RATE: 100,
  EXCELLENT_FOLLOWUP_RATE: 90,
  GOOD_FOLLOWUP_RATE: 75,
  AVERAGE_FOLLOWUP_RATE: 60,
};

// ==========================================
// SCORING HELPERS
// ==========================================

function getPriorityLevel(score: number): PriorityLevel {
  if (score >= 800) return "critical";
  if (score >= 500) return "high";
  if (score >= 300) return "medium";
  return "low";
}

function getTimeMultiplier(hoursUntilDeadline: number): number {
  if (hoursUntilDeadline < 0) return 0.5; // Overdue
  if (hoursUntilDeadline < 6) return 2.0; // Critical window
  if (hoursUntilDeadline < 24) return 1.5; // Same day
  if (hoursUntilDeadline < 48) return 1.2; // Tomorrow
  if (hoursUntilDeadline < 72) return 1.0; // Within 3 days
  return 0.8; // Future
}

function hoursSince(date: Date | string): number {
  const d = typeof date === "string" ? new Date(date) : date;
  return (Date.now() - d.getTime()) / (1000 * 60 * 60);
}

function hoursUntil(date: Date | string): number {
  const d = typeof date === "string" ? new Date(date) : date;
  return (d.getTime() - Date.now()) / (1000 * 60 * 60);
}

function daysSince(date: Date | string): number {
  return hoursSince(date) / 24;
}

function daysUntil(date: Date | string): number {
  return hoursUntil(date) / 24;
}

function isJanuary(): boolean {
  return new Date().getMonth() === 0;
}

// ==========================================
// TASK GENERATORS
// ==========================================

/**
 * TIER 1: New Lead from Funnel
 * Leads from the public funnel get highest priority
 */
async function generateNewLeadTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  const newLeads = await db.query.leads.findMany({
    where: and(
      eq(schema.leads.artistId, artistId),
      eq(schema.leads.status, "new")
    ),
    orderBy: [desc(schema.leads.priorityScore), asc(schema.leads.createdAt)],
  });

  for (const lead of newLeads) {
    const hours = hoursSince(lead.createdAt!);
    let baseScore: number;

    // New leads from funnel are critical - they've already shown high intent
    if (hours < 1)
      baseScore = 980; // Just submitted
    else if (hours < 4)
      baseScore = 900; // Very fresh
    else if (hours < 24)
      baseScore = 750; // Same day
    else if (hours < 48)
      baseScore = 550; // Yesterday
    else baseScore = Math.max(200, 400 - hours * 3);

    // Boost based on lead's own priority score
    const leadPriorityBoost = Math.min(100, (lead.priorityScore || 0) / 10);
    baseScore += leadPriorityBoost;

    // Parse derived tags for display
    const tags = (
      lead.derivedTags ? (JSON.parse(lead.derivedTags) as string[]) : []
    ).filter(tag => requestType(tag));
    const tagPreview = tags.slice(0, 3).join(" • ");

    const timeLabel =
      hours < 1
        ? "Just now"
        : hours < 24
          ? `${Math.floor(hours)}h ago`
          : `${Math.floor(hours / 24)}d ago`;

    tasks.push({
      taskType: "new_lead",
      taskTier: "tier1",
      title: `New request: ${lead.clientName}`,
      context: `${requestType(lead.projectType)?.replace(/-/g, " ") || "Tattoo request"} • ${tagPreview} • ${timeLabel}`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "lead",
      relatedEntityId: String(lead.id),
      clientId: null,
      clientName: lead.clientName,
      actionType: "in_app",
      smsNumber: lead.clientPhone || null,
      smsBody: null,
      emailRecipient: lead.clientEmail || null,
      emailSubject: null,
      emailBody: null,
      deepLink: `/conversations?leadId=${lead.id}`,
      conversationId: null,
      dueAt: new Date(new Date(lead.createdAt!).getTime() + 60 * 60 * 1000), // 1 hour after creation
      expiresAt: new Date(
        new Date(lead.createdAt!).getTime() + 14 * 24 * 60 * 60 * 1000
      ), // Hard expiry at 14 days
    });
  }

  return tasks;
}

/**
 * TIER 2: Lead Follow-up (contacted but not qualified)
 */
async function generateLeadFollowUpTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  const contactedLeads = await db.query.leads.findMany({
    where: and(
      eq(schema.leads.artistId, artistId),
      eq(schema.leads.status, "contacted")
    ),
    orderBy: [desc(schema.leads.priorityScore)],
  });

  for (const lead of contactedLeads) {
    const daysSinceContact = lead.lastContactedAt
      ? daysSince(lead.lastContactedAt)
      : daysSince(lead.createdAt!);

    // Only create follow-up task if it's between 2 and 30 days since contact
    if (daysSinceContact < 2 || daysSinceContact > 30) continue;

    // TIME GROWTH LOGIC:
    // Base 400. Increases by 40 points every day it's left unanswered.
    // Cap at 900 (Critical).

    const daysOverdue = Math.max(0, daysSinceContact - 2);
    let baseScore = 400 + daysOverdue * 40;
    baseScore = Math.min(900, baseScore); // Cap

    // Boost based on estimated value
    if (lead.estimatedValue && lead.estimatedValue > 500000) {
      // $5000+
      baseScore += 100;
    } else if (lead.estimatedValue && lead.estimatedValue > 200000) {
      // $2000+
      baseScore += 50;
    }

    const followUpMessage = `Hi ${firstName(lead.clientName)}, just following up on your ${requestType(lead.projectType)?.replace(/-/g, " ") || "tattoo"} request. Let me know if you have any questions or would like to go ahead with booking.`;

    const contactDate = lead.lastContactedAt
      ? new Date(lead.lastContactedAt)
      : new Date(lead.createdAt!);

    tasks.push({
      taskType: "lead_follow_up",
      taskTier: "tier2",
      title: `Follow up: ${lead.clientName}`,
      context: `Contacted ${Math.floor(daysSinceContact)} days ago - needs reply`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "lead",
      relatedEntityId: String(lead.id),
      clientId: null,
      clientName: lead.clientName,
      actionType: lead.clientPhone ? "sms" : "email",
      smsNumber: lead.clientPhone || null,
      smsBody: lead.clientPhone ? followUpMessage : null,
      emailRecipient: lead.clientEmail || null,
      emailSubject: lead.clientPhone
        ? null
        : `Following up on your tattoo request`,
      emailBody: lead.clientPhone ? null : followUpMessage,
      deepLink: `/conversations?leadId=${lead.id}`,
      conversationId: null,
      dueAt: null,
      expiresAt: new Date(contactDate.getTime() + 30 * 24 * 60 * 60 * 1000), // Hard expiry at 30 days
    });
  }

  return tasks;
}

/**
 * TIER 1: New Consultation Request
 */
async function generateNewConsultationTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  const pendingConsultations = await db.query.consultations.findMany({
    where: and(
      eq(schema.consultations.artistId, artistId),
      eq(schema.consultations.status, "pending")
    ),
    with: {
      client: true,
    },
    orderBy: asc(schema.consultations.createdAt),
  });

  for (const consult of pendingConsultations) {
    const hours = hoursSince(consult.createdAt!);
    let baseScore: number;

    if (hours < 1) baseScore = 950;
    else if (hours < 4) baseScore = 850;
    else if (hours < 24) baseScore = 650;
    else if (hours < 48) baseScore = 450;
    else baseScore = Math.max(100, 300 - hours * 2);

    const isViewed = consult.viewed === 1;
    if (isViewed && hours > 2) {
      // Viewed but not responded - still high priority if new, but distinct
      baseScore = Math.min(baseScore, 700);
    }

    const timeLabel =
      hours < 1
        ? "Just now"
        : hours < 24
          ? `${Math.floor(hours)}h ago`
          : `${Math.floor(hours / 24)}d ago`;

    tasks.push({
      taskType: "new_consultation",
      taskTier: "tier1",
      title: isViewed
        ? `Respond to ${consult.client?.name || "Client"}`
        : "New request",
      context: `${consult.client?.name || "Client"}: ${consult.subject} • ${timeLabel}`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "consultation",
      relatedEntityId: String(consult.id),
      clientId: consult.clientId,
      clientName: consult.client?.name || null,
      actionType: "in_app",
      smsNumber: consult.client?.phone || null,
      smsBody: consult.client?.phone
        ? `Hey ${firstName(consult.client?.name)}, thanks for reaching out! I'll take a look and get back to you shortly.`
        : null,
      emailRecipient: null,
      emailSubject: null,
      emailBody: null,
      deepLink: `/conversations?consultationId=${consult.id}`,
      conversationId: consult.conversationId ?? null,
      dueAt: new Date(new Date(consult.createdAt!).getTime() + 60 * 60 * 1000), // 1 hour after creation
      expiresAt: new Date(
        new Date(consult.createdAt!).getTime() + 14 * 24 * 60 * 60 * 1000
      ), // 14-day expiry
    });
  }

  return tasks;
}

/**
 * TIER 1: Deposit Not Collected
 */
async function generateDepositTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  const now = new Date();
  const twoWeeksFromNow = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

  const appointmentsNeedingDeposit = await db.query.appointments.findMany({
    where: and(
      eq(schema.appointments.artistId, artistId),
      eq(schema.appointments.status, "confirmed"),
      eq(schema.appointments.depositPaid, 0),
      gte(schema.appointments.startTime, now.toISOString()),
      lte(schema.appointments.startTime, twoWeeksFromNow.toISOString())
    ),
    with: {
      client: true,
      conversation: true,
      artist: true,
    },
    orderBy: asc(schema.appointments.startTime),
  });

  for (const appt of appointmentsNeedingDeposit) {
    if (!appt.depositAmount || appt.depositAmount <= 0) continue;

    const hours = hoursUntil(appt.startTime);
    let baseScore: number;

    // HYBRID PRIORITY:
    // 1. Increases as appointment gets closer (Urgency)
    // 2. Increases as booking gets older (Staleness - "Why haven't they paid yet?")

    // Urgency Score (0-600)
    let urgencyScore = 0;
    if (hours < 24) urgencyScore = 600;
    else if (hours < 48) urgencyScore = 500;
    else if (hours < 72) urgencyScore = 400;
    else if (hours < 168)
      urgencyScore = 300; // 1 week
    else urgencyScore = 200;

    // Staleness Score (0-300)
    const hoursSinceBooking = hoursSince(appt.createdAt!);
    const daysSinceBooking = hoursSinceBooking / 24;
    const stalenessScore = Math.min(300, daysSinceBooking * 30); // Max out after 10 days

    baseScore = urgencyScore + stalenessScore;

    // January adjustment (post-Christmas no-show risk)
    if (isJanuary()) {
      baseScore = Math.min(1000, baseScore * 1.2);
    }

    const depositFormatted = `$${(appt.depositAmount / 100).toFixed(0)}`;
    const tz = (appt as any).timeZone || getBusinessTimezone();
    const dateFormatted = formatLocalTime(appt.startTime, tz, "EEE, MMM d");

    const clientFirst = firstName((appt as any).client?.name);
    const smsPayMsg = (appt as any).client?.phone
      ? `Hi ${clientFirst}, just a reminder about the ${depositFormatted} deposit for your appointment on ${dateFormatted}. You can pay here: https://tattoi.com/pay/${appt.id}`
      : null;

    let emailMsgBody = `Hi ${clientFirst},\n\nJust a reminder about the ${depositFormatted} deposit for your upcoming appointment on ${dateFormatted}.\n\nYou can pay securely here: https://tattoi.com/pay/${appt.id}\n\n`;

    const artistSettings = await db.query.artistSettings.findFirst({
      where: eq(schema.artistSettings.userId, appt.artistId),
    });

    const countryCode = artistSettings?.businessCountry || "AU";
    const bsbValue = artistSettings?.bsb;
    const accountValue = artistSettings?.accountNumber;

    // Add bank details if present
    if (bsbValue || accountValue) {
      const labels = getBankDetailLabels(countryCode);
      emailMsgBody += `\nAlternatively, you can bank transfer directly:\n`;
      if (labels.bankCodeLabel && bsbValue)
        emailMsgBody += `${labels.bankCodeLabel}: ${bsbValue}\n`;
      if (accountValue)
        emailMsgBody += `${labels.accountLabel}: ${accountValue}\n`;
    }

    // No sign-off — artist has email signature

    tasks.push({
      taskType: "deposit_collection",
      taskTier: "tier1",
      title: `Collect ${depositFormatted} deposit`,
      context: `${(appt as any).client?.name || "Client"} - ${(appt as any).title} on ${dateFormatted}`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "appointment",
      relatedEntityId: String(appt.id),
      clientId: appt.clientId,
      clientName: (appt as any).client?.name || null,
      actionType: "in_app",
      smsNumber: (appt as any).client?.phone || null,
      smsBody: smsPayMsg,
      emailRecipient: (appt as any).client?.email || null,
      emailSubject: `Deposit reminder — ${(appt as any).title}`,
      emailBody: emailMsgBody,
      deepLink: appt.conversationId
        ? `/chat/${appt.conversationId}`
        : `/conversations`,
      conversationId: appt.conversationId ?? null,
      dueAt: new Date(new Date(appt.startTime).getTime() - 72 * 60 * 60 * 1000), // 72 hours before
      expiresAt: new Date(appt.startTime),
    });
  }

  return tasks;
}

/**
 * TIER 1: Appointment Needs Confirmation
 */
async function generateConfirmationTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  const now = new Date();
  const twoDaysFromNow = new Date(now.getTime() + 48 * 60 * 60 * 1000);

  const appointmentsNeedingConfirmation = await db.query.appointments.findMany({
    where: and(
      eq(schema.appointments.artistId, artistId),
      eq(schema.appointments.status, "confirmed"),
      eq(schema.appointments.confirmationSent, 0),
      gte(schema.appointments.startTime, now.toISOString()),
      lte(schema.appointments.startTime, twoDaysFromNow.toISOString())
    ),
    with: {
      client: true,
      conversation: true,
    },
    orderBy: asc(schema.appointments.startTime),
  });

  for (const appt of appointmentsNeedingConfirmation) {
    const hours = hoursUntil(appt.startTime);
    let baseScore: number;

    if (hours < 12) baseScore = 980;
    else if (hours < 24) baseScore = 880;
    else baseScore = 680;

    const tz = (appt as any).timeZone || getBusinessTimezone();
    const timeFormatted = formatLocalTime(appt.startTime, tz, "h:mm a");

    const confirmationMessage = `Hi ${firstName(appt.client?.name)}, confirming your appointment tomorrow at ${timeFormatted}. See you then.`;

    tasks.push({
      taskType: "appointment_confirmation",
      taskTier: "tier1",
      title:
        hours < 24
          ? "Confirm tomorrow's appointment"
          : "Send appointment confirmation",
      context: `${appt.client?.name || "Client"} - ${timeFormatted}`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "appointment",
      relatedEntityId: String(appt.id),
      clientId: appt.clientId,
      clientName: appt.client?.name || null,
      actionType: "sms",
      smsNumber: appt.client?.phone || null,
      smsBody: confirmationMessage,
      emailRecipient: appt.client?.email || null,
      emailSubject: `Confirming your appointment — ${timeFormatted}`,
      emailBody: `Hi ${firstName(appt.client?.name)},\n\nJust confirming your appointment tomorrow at ${timeFormatted}.\n\nPlease let me know if anything changes.`,
      deepLink: appt.conversationId
        ? `/chat/${appt.conversationId}`
        : `/conversations`,
      conversationId: appt.conversationId ?? null,
      dueAt: new Date(new Date(appt.startTime).getTime() - 24 * 60 * 60 * 1000), // 24 hours before
      expiresAt: new Date(appt.startTime),
    });
  }

  return tasks;
}

/**
 * TIER 2: Consultation Responded But Not Scheduled
 */
async function generateFollowUpTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  const respondedConsultations = await db.query.consultations.findMany({
    where: and(
      eq(schema.consultations.artistId, artistId),
      eq(schema.consultations.status, "responded")
    ),
    with: {
      client: true,
      conversation: true,
    },
  });

  // Get all conversations for this artist to lookup by clientId if needed
  const allConversations = await db.query.conversations.findMany({
    where: eq(schema.conversations.artistId, artistId),
  });
  const conversationsByClient = new Map(
    allConversations.map(c => [c.clientId, c.id])
  );

  for (const consult of respondedConsultations) {
    const days = daysSince(consult.updatedAt!);
    if (days < 1 || days > 21) continue; // Skip if too soon or past 21 days

    let baseScore: number;

    // TIME GROWTH LOGIC:
    // Base 400. Increases by 50 points per day.
    // Cap at 950 (Critical).

    const daysOverdue = Math.max(0, days - 2);
    baseScore = 400 + daysOverdue * 50;
    baseScore = Math.min(950, baseScore);

    const daysLabel = Math.floor(days);

    // Try to find conversation: first from consultation, then by clientId lookup
    let conversationId = consult.conversationId;
    if (!conversationId && consult.clientId) {
      conversationId = conversationsByClient.get(consult.clientId) || null;
    }

    tasks.push({
      taskType: "follow_up_responded",
      taskTier: "tier2",
      title: `Follow up: ${consult.client?.name || "Client"}`,
      context: `Responded ${daysLabel} day${daysLabel !== 1 ? "s" : ""} ago - needs reply`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "consultation",
      relatedEntityId: String(consult.id),
      clientId: consult.clientId,
      clientName: consult.client?.name || null,
      actionType: "in_app", // Default to in_app, but UI shows secondary actions
      smsNumber: consult.client?.phone || null,
      smsBody: `Hi ${firstName(consult.client?.name)}, following up on your tattoo request. Let me know if you have any questions or would like to go ahead with booking.`,
      emailRecipient: consult.client?.email || null,
      emailSubject: `Following up on your tattoo request`,
      emailBody: `Hi ${firstName(consult.client?.name)},\n\nFollowing up on your tattoo request. Let me know if you have any questions or would like to go ahead with booking.`,
      deepLink: conversationId ? `/chat/${conversationId}` : `/conversations`,
      conversationId: conversationId ?? null,
      dueAt: null,
      expiresAt: new Date(
        new Date(consult.updatedAt!).getTime() + 21 * 24 * 60 * 60 * 1000
      ),
    });
  }

  return tasks;
}

/**
 * TIER 2: Stale Conversation (Artist Sent Last Message)
 */
async function generateStaleConversationTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  // Get conversations where artist sent the last message
  const conversations = await db.query.conversations.findMany({
    where: eq(schema.conversations.artistId, artistId),
    with: {
      client: true,
      messages: {
        orderBy: desc(schema.messages.createdAt),
        limit: 1,
      },
    },
  });

  for (const conv of conversations) {
    if (!conv.messages || conv.messages.length === 0) continue;

    const lastMessage = conv.messages[0];
    if (lastMessage.senderId !== artistId) continue; // Client sent last message

    const days = daysSince(lastMessage.createdAt!);
    if (days < 2 || days > 30) continue; // Skip if too soon or past 30 days

    let baseScore: number;

    // TIME GROWTH LOGIC:
    // Base 300. Increases by 40 points per day.
    // Cap at 900.

    const daysOverdue = Math.max(0, days - 2);
    baseScore = 300 + daysOverdue * 40;
    baseScore = Math.min(900, baseScore);

    const daysLabel = Math.floor(days);

    tasks.push({
      taskType: "stale_conversation",
      taskTier: "tier2",
      title: `Follow up with ${conv.client?.name || "Client"}`,
      context: `No response in ${daysLabel} days`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "conversation",
      relatedEntityId: String(conv.id),
      clientId: conv.clientId,
      clientName: conv.client?.name || null,
      actionType: "in_app",
      smsNumber: conv.client?.phone || null,
      smsBody: `Hi ${firstName(conv.client?.name)}, just checking in — it's been a while since we last spoke. Let me know if you'd still like to move forward.`,
      emailRecipient: conv.client?.email || null,
      emailSubject: `Checking in`,
      emailBody: `Hi ${firstName(conv.client?.name)},\n\nJust checking in — it's been a while since we last spoke. Let me know if you're still interested in moving forward with your project.`,
      deepLink: `/chat/${conv.id}`,
      conversationId: conv.id,
      dueAt: null,
      expiresAt: new Date(
        new Date(lastMessage.createdAt!).getTime() + 30 * 24 * 60 * 60 * 1000
      ),
    });
  }

  return tasks;
}

/**
 * TIER 3: Birthday Outreach
 */
async function generateBirthdayTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  const now = new Date();
  const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  // Get all clients who have had appointments with this artist
  const clientAppointments = await db.query.appointments.findMany({
    where: eq(schema.appointments.artistId, artistId),
    with: {
      client: true,
    },
  });

  // Get unique clients
  const clientMap = new Map<string, (typeof clientAppointments)[0]["client"]>();
  for (const appt of clientAppointments) {
    if (appt.client && appt.client.birthday) {
      clientMap.set(appt.clientId, appt.client);
    }
  }

  for (const [clientId, client] of Array.from(clientMap)) {
    if (!client?.birthday) continue;

    const birthday = new Date(client.birthday);
    const thisYearBirthday = new Date(
      now.getFullYear(),
      birthday.getMonth(),
      birthday.getDate()
    );

    // Check if birthday is within next 7 days
    const daysUntilBirthday = daysUntil(thisYearBirthday);

    if (daysUntilBirthday < 0 || daysUntilBirthday > 7) continue;

    let baseScore: number;

    if (daysUntilBirthday < 1)
      baseScore = 400; // Today
    else if (daysUntilBirthday < 3) baseScore = 350;
    else baseScore = 280;

    const birthdayFormatted = thisYearBirthday.toLocaleDateString("en-AU", {
      month: "short",
      day: "numeric",
    });

    const clientFirst = firstName(client.name);
    const birthdayMessage = `Happy Birthday ${clientFirst}! Hope you have a great day.`;

    tasks.push({
      taskType: "birthday_outreach",
      taskTier: "tier3",
      title: `Birthday: ${clientFirst}`,
      context: `${birthdayFormatted} - Send wishes or voucher?`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "user",
      relatedEntityId: clientId,
      clientId: clientId,
      clientName: client.name || null,
      actionType: "sms",
      smsNumber: client.phone || null,
      smsBody: birthdayMessage,
      emailRecipient: client.email || null,
      emailSubject: `Happy Birthday ${clientFirst}!`,
      emailBody: `Hi ${clientFirst},\n\nJust wanted to wish you a Happy Birthday! Hope you have a great day.`,
      deepLink: `/conversations`,
      conversationId: null,
      dueAt: thisYearBirthday,
      expiresAt: new Date(thisYearBirthday.getTime() + 24 * 60 * 60 * 1000),
    });
  }

  return tasks;
}

/**
 * TIER 3: Tattoo Anniversary
 */
async function generateAnniversaryTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  const now = new Date();
  const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  // Get completed appointments from previous years
  const completedAppointments = await db.query.appointments.findMany({
    where: and(
      eq(schema.appointments.artistId, artistId),
      eq(schema.appointments.status, "completed")
    ),
    with: {
      client: true,
    },
  });

  for (const appt of completedAppointments) {
    const apptDate = new Date(appt.startTime);
    const yearsAgo = now.getFullYear() - apptDate.getFullYear();

    if (yearsAgo < 1) continue; // Not an anniversary yet

    // Calculate this year's anniversary
    const anniversaryDate = new Date(
      now.getFullYear(),
      apptDate.getMonth(),
      apptDate.getDate()
    );
    const daysUntilAnniversary = daysUntil(anniversaryDate);

    if (daysUntilAnniversary < 0 || daysUntilAnniversary > 7) continue;

    let baseScore: number;

    if (yearsAgo === 1)
      baseScore = 420; // 1 year anniversary is most significant
    else baseScore = 320;

    const clientFirst = firstName(appt.client?.name);
    const anniversaryMessage = `Hi ${clientFirst}, it's been ${yearsAgo} year${yearsAgo > 1 ? "s" : ""} since your ${appt.title}. Hope it's still looking great. Would love to see how it's healed.`;

    tasks.push({
      taskType: "tattoo_anniversary",
      taskTier: "tier3",
      title: `Tattoo anniversary: ${clientFirst}`,
      context: `${yearsAgo} year${yearsAgo > 1 ? "s" : ""} since ${appt.title}`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "appointment",
      relatedEntityId: String(appt.id),
      clientId: appt.clientId,
      clientName: appt.client?.name || null,
      actionType: "sms",
      smsNumber: appt.client?.phone || null,
      smsBody: anniversaryMessage,
      emailRecipient: appt.client?.email || null,
      emailSubject: `${yearsAgo} Year Tattoo Anniversary`,
      emailBody: `Hi ${clientFirst},\n\nIt's been ${yearsAgo} year${yearsAgo > 1 ? "s" : ""} since your ${appt.title}. Hope it's still looking great — would love to see how it's healed.`,
      deepLink: `/conversations`,
      conversationId: appt.conversationId ?? null,
      dueAt: anniversaryDate,
      expiresAt: new Date(anniversaryDate.getTime() + 24 * 60 * 60 * 1000),
    });
  }

  return tasks;
}

/**
 * TIER 3: Healed Photo Request
 */
async function generateHealedPhotoTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  const now = new Date();
  const twentyEightDaysAgo = new Date(now.getTime() - 28 * 24 * 60 * 60 * 1000);
  const twentyOneDaysAgo = new Date(now.getTime() - 21 * 24 * 60 * 60 * 1000);

  const recentlyCompletedAppointments = await db.query.appointments.findMany({
    where: and(
      eq(schema.appointments.artistId, artistId),
      eq(schema.appointments.status, "completed"),
      gte(schema.appointments.endTime, twentyEightDaysAgo.toISOString()),
      lte(schema.appointments.endTime, twentyOneDaysAgo.toISOString()),
      eq(schema.appointments.followUpSent, 0)
    ),
    with: {
      client: true,
      conversation: true,
    },
  });

  for (const appt of recentlyCompletedAppointments) {
    const days = daysSince(appt.endTime!);
    // Score peaks around day 28
    const baseScore = days >= 26 ? 400 : 350;

    const healedPhotoMessage = `Hi ${firstName(appt.client?.name)}, your ${appt.title} should be nicely healed by now. Would love to see how it turned out if you get a chance to send a photo.`;

    tasks.push({
      taskType: "healed_photo_request",
      taskTier: "tier3",
      title: "Request healed photo",
      context: `${appt.client?.name}'s ${appt.title} should be healed (~${Math.floor(days)} days)`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "appointment",
      relatedEntityId: String(appt.id),
      clientId: appt.clientId,
      clientName: appt.client?.name || null,
      actionType: "sms",
      smsNumber: appt.client?.phone || null,
      smsBody: healedPhotoMessage,
      emailRecipient: null,
      emailSubject: null,
      emailBody: null,
      deepLink: appt.conversationId
        ? `/chat/${appt.conversationId}`
        : `/conversations`,
      conversationId: appt.conversationId ?? null,
      dueAt: null,
      expiresAt: new Date(
        new Date(appt.endTime!).getTime() + 35 * 24 * 60 * 60 * 1000
      ), // Expires 35 days after session
    });
  }

  return tasks;
}

/**
 * TIER 4: Thank You / Review Request
 */
async function generateThankYouTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  );
  const endOfToday = new Date(startOfToday.getTime() + 24 * 60 * 60 * 1000);

  const todayCompletedAppointments = await db.query.appointments.findMany({
    where: and(
      eq(schema.appointments.artistId, artistId),
      eq(schema.appointments.status, "completed"),
      gte(schema.appointments.endTime, startOfToday.toISOString()),
      lt(schema.appointments.endTime, endOfToday.toISOString())
    ),
    with: {
      client: true,
      conversation: true,
    },
  });

  // Fetch artist's googlePlaceId for review link
  const artistSettings = await db.query.artistSettings.findFirst({
    where: eq(schema.artistSettings.userId, artistId),
  });
  const googlePlaceId = artistSettings?.googlePlaceId;
  const reviewUrl = googlePlaceId
    ? `https://search.google.com/local/writereview?placeid=${googlePlaceId}`
    : null;

  for (const appt of todayCompletedAppointments) {
    let thankYouMessage = `Hi ${firstName(appt.client?.name)}, thank you for coming in today. Take care of your ${appt.title} while it heals and reach out if you need anything.`;
    if (reviewUrl) {
      thankYouMessage += ` If you have a moment, I'd really appreciate a review: ${reviewUrl}`;
    }

    tasks.push({
      taskType: "post_appointment_thankyou",
      taskTier: "tier3",
      title: `Thank ${appt.client?.name}`,
      context: reviewUrl
        ? "Session completed today - send thank you + review link"
        : "Session completed today - send thank you",
      priorityScore: 400,
      priorityLevel: "medium",
      relatedEntityType: "appointment",
      relatedEntityId: String(appt.id),
      clientId: appt.clientId,
      clientName: appt.client?.name || null,
      actionType: "sms",
      smsNumber: appt.client?.phone || null,
      smsBody: thankYouMessage,
      emailRecipient: null,
      emailSubject: null,
      emailBody: null,
      deepLink: appt.conversationId
        ? `/chat/${appt.conversationId}`
        : `/conversations`,
      conversationId: appt.conversationId ?? null,
      dueAt: null,
      expiresAt: new Date(endOfToday),
    });
  }

  return tasks;
}

/**
 * TIER 1/2: Upcoming Appointment Warning (7 Days Local, 28 Days Non-Local)
 */
async function generateUpcomingWarningTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  const now = new Date();
  const fourWeeksFromNow = new Date(now.getTime() + 28 * 24 * 60 * 60 * 1000);

  const artistSettings = await db.query.artistSettings.findFirst({
    where: eq(schema.artistSettings.userId, artistId),
  });

  const artistCountry =
    artistSettings?.businessCountry?.trim().toLowerCase() || "au";

  const upcomingAppointments = await db.query.appointments.findMany({
    where: and(
      eq(schema.appointments.artistId, artistId),
      eq(schema.appointments.status, "confirmed"),
      gte(schema.appointments.startTime, now.toISOString()),
      lte(schema.appointments.startTime, fourWeeksFromNow.toISOString())
    ),
    with: { client: true, conversation: true },
    orderBy: asc(schema.appointments.startTime),
  });

  for (const appt of upcomingAppointments) {
    if (!appt.client) continue;

    const clientCountry = appt.client.country?.trim().toLowerCase();

    // Core logical assertion: Flag foreign clients 28 days out.
    const isOverseas = clientCountry && clientCountry !== artistCountry;

    const days = daysUntil(appt.startTime);

    // Threshold calculation natively overriding 7 to 28 based on foreign flag natively
    const threshold = isOverseas ? 28 : 7;

    if (days > threshold) continue;
    if (days < 2) continue; // Skip if it's within 48 hours (Confirmation Tasks handles this)

    // Overseas clients immediately score high enough to crack Tier 1
    let baseScore = isOverseas ? 650 : 450;
    baseScore += Math.max(0, (threshold - days) * 5); // Add urgency points natively

    const daysLabel = Math.floor(days);

    tasks.push({
      taskType: isOverseas ? "upcoming_overseas" : "upcoming_local",
      taskTier: isOverseas ? "tier1" : "tier2",
      title: isOverseas
        ? `Overseas Client: ${appt.client.name}`
        : `Upcoming: ${appt.client.name}`,
      context: `Arriving in ${daysLabel} days for ${appt.title}`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "appointment",
      relatedEntityId: String(appt.id),
      clientId: appt.clientId,
      clientName: appt.client.name || null,
      actionType: "in_app",
      smsNumber: appt.client.phone || null,
      smsBody: null, // Allow artist to click and message directly
      emailRecipient: null,
      emailSubject: null,
      emailBody: null,
      deepLink: appt.conversationId
        ? `/chat/${appt.conversationId}`
        : `/conversations`,
      conversationId: appt.conversationId ?? null,
      dueAt: null,
      expiresAt: new Date(appt.startTime),
    });
  }

  return tasks;
}

// ==========================================
// INVOICE DELIVERED WORK
// ==========================================
// §7: "Invoice delivered work" — Tier 1 task for completed sessions
// with outstanding balances. One task per client.

async function generateInvoiceDeliveredWorkTasks(
  db: MySql2Database<typeof schema>,
  artistId: string
): Promise<BusinessTask[]> {
  const tasks: BusinessTask[] = [];

  // Look back 90 days for completed sessions with remaining balance
  const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

  const completedUnpaid = await db.query.appointments.findMany({
    where: and(
      eq(schema.appointments.artistId, artistId),
      ne(schema.appointments.clientId, artistId), // Self-exclusion
      eq(schema.appointments.status, "completed"),
      lt(schema.appointments.startTime, new Date().toISOString()),
      gte(schema.appointments.startTime, ninetyDaysAgo.toISOString())
    ),
    with: {
      client: true,
      conversation: true,
    },
    orderBy: desc(schema.appointments.startTime),
  });

  // Group by client — one task per client, not per session
  const clientGroups = new Map<
    string,
    {
      clientId: string;
      clientName: string;
      clientEmail: string | null;
      clientPhone: string | null;
      conversationId: number | null;
      sessions: typeof completedUnpaid;
      totalOwed: number;
      totalPaid: number;
      oldestUnpaid: Date;
    }
  >();

  for (const appt of completedUnpaid) {
    const remaining =
      (appt.totalExpectedAmountCents || 0) - (appt.totalPaidAmountCents || 0);
    if (remaining <= 0) continue; // Fully paid

    const cid = appt.clientId!;
    if (!clientGroups.has(cid)) {
      clientGroups.set(cid, {
        clientId: cid,
        clientName: (appt as any).client?.name || "Client",
        clientEmail: (appt as any).client?.email || null,
        clientPhone: (appt as any).client?.phone || null,
        conversationId: appt.conversationId ?? null,
        sessions: [],
        totalOwed: 0,
        totalPaid: 0,
        oldestUnpaid: new Date(appt.startTime),
      });
    }

    const group = clientGroups.get(cid)!;
    group.sessions.push(appt);
    group.totalOwed += remaining;
    group.totalPaid += appt.totalPaidAmountCents || 0;

    const apptDate = new Date(appt.startTime);
    if (apptDate < group.oldestUnpaid) {
      group.oldestUnpaid = apptDate;
    }
  }

  for (const [, group] of clientGroups) {
    const daysSinceOldest = Math.floor(
      (Date.now() - group.oldestUnpaid.getTime()) / (24 * 60 * 60 * 1000)
    );

    // Scoring: base 400 + staleness bonus + amount bonus
    let baseScore = 400;

    // Staleness: +50 per day overdue, capping at 400
    baseScore += Math.min(400, daysSinceOldest * 50);

    // Amount: +1 per $10 owed, capping at 200
    baseScore += Math.min(200, Math.floor(group.totalOwed / 1000));

    const owedFormatted = `$${(group.totalOwed / 100).toFixed(0)}`;
    const sessionCount = group.sessions.length;
    const clientFirst = firstName(group.clientName);

    const emailSubject = `Outstanding balance — ${owedFormatted}`;
    let emailBody = `Hi ${clientFirst},\n\nJust a reminder about the outstanding balance of ${owedFormatted} for ${sessionCount === 1 ? "your recent session" : `your ${sessionCount} recent sessions`}.\n\n`;

    // Add payment link for each session
    for (const s of group.sessions) {
      const remaining =
        (s.totalExpectedAmountCents || 0) - (s.totalPaidAmountCents || 0);
      emailBody += `• ${(s as any).title || "Session"} — $${(remaining / 100).toFixed(0)} remaining: https://tattoi.com/pay/${s.id}\n`;
    }

    tasks.push({
      taskType: "invoice_delivered_work",
      taskTier: "tier1",
      title: `Invoice ${group.clientName} — ${owedFormatted}`,
      context: `${sessionCount} ${sessionCount === 1 ? "session" : "sessions"} completed, ${owedFormatted} not collected`,
      priorityScore: baseScore,
      priorityLevel: getPriorityLevel(baseScore),
      relatedEntityType: "client",
      relatedEntityId: group.clientId,
      clientId: group.clientId,
      clientName: group.clientName,
      actionType: "email",
      smsNumber: group.clientPhone,
      smsBody: group.clientPhone
        ? `Hi ${clientFirst}, just a reminder about the ${owedFormatted} outstanding for your recent session${sessionCount > 1 ? "s" : ""}. You can pay here: https://tattoi.com/pay/${group.sessions[0].id}`
        : null,
      emailRecipient: group.clientEmail,
      emailSubject,
      emailBody,
      deepLink: group.conversationId
        ? `/chat/${group.conversationId}`
        : `/conversations`,
      conversationId: group.conversationId,
      dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // Due tomorrow
      expiresAt: null, // Never expires — money is owed
    });
  }

  return tasks;
}

// ==========================================
// MAIN GENERATOR FUNCTION
// ==========================================

export async function generateBusinessTasks(
  db: MySql2Database<typeof schema>,
  artistId: string,
  maxTasks: number = 10
): Promise<BusinessTask[]> {
  console.log(
    `[BusinessTaskGenerator] Generating tasks for artist ${artistId}`
  );

  // Get recently completed tasks (last 24 hours) to filter them out
  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  // Format as MySQL DATETIME: YYYY-MM-DD HH:MM:SS
  const oneDayAgoStr = oneDayAgo.toISOString().slice(0, 19).replace("T", " ");
  console.log(
    `[BusinessTaskGenerator] Looking for completions after: ${oneDayAgoStr}`
  );

  const recentCompletions = await db.query.taskCompletions.findMany({
    where: and(
      eq(schema.taskCompletions.artistId, artistId),
      gte(schema.taskCompletions.completedAt, oneDayAgoStr)
    ),
  });

  console.log(
    `[BusinessTaskGenerator] Raw completions found:`,
    recentCompletions.map(c => ({
      taskType: c.taskType,
      relatedEntityId: c.relatedEntityId,
      completedAt: c.completedAt,
    }))
  );

  // Create a set of completed task keys for fast lookup
  const completedTaskKeys = new Set(
    recentCompletions.map(c => `${c.taskType}-${c.relatedEntityId || "none"}`)
  );
  console.log(
    `[BusinessTaskGenerator] Completed task keys:`,
    Array.from(completedTaskKeys)
  );
  console.log(
    `[BusinessTaskGenerator] Found ${completedTaskKeys.size} recently completed tasks`
  );

  // Generate all task types in parallel
  const [
    newLeadTasks,
    leadFollowUpTasks,
    consultationTasks,
    depositTasks,
    confirmationTasks,
    followUpTasks,
    staleConversationTasks,
    birthdayTasks,
    anniversaryTasks,
    healedPhotoTasks,
    thankYouTasks,
    upcomingWarningTasks,
    invoiceTasks,
  ] = await Promise.all([
    generateNewLeadTasks(db, artistId),
    generateLeadFollowUpTasks(db, artistId),
    generateNewConsultationTasks(db, artistId),
    generateDepositTasks(db, artistId),
    generateConfirmationTasks(db, artistId),
    generateFollowUpTasks(db, artistId),
    generateStaleConversationTasks(db, artistId),
    generateBirthdayTasks(db, artistId),
    generateAnniversaryTasks(db, artistId),
    generateHealedPhotoTasks(db, artistId),
    generateThankYouTasks(db, artistId),
    generateUpcomingWarningTasks(db, artistId),
    generateInvoiceDeliveredWorkTasks(db, artistId),
  ]);

  // Combine all tasks
  const allTasks: BusinessTask[] = [
    ...newLeadTasks,
    ...leadFollowUpTasks,
    ...consultationTasks,
    ...depositTasks,
    ...confirmationTasks,
    ...followUpTasks,
    ...staleConversationTasks,
    ...birthdayTasks,
    ...anniversaryTasks,
    ...healedPhotoTasks,
    ...thankYouTasks,
    ...upcomingWarningTasks,
    ...invoiceTasks,
  ];

  console.log(
    `[BusinessTaskGenerator] Generated ${allTasks.length} total tasks`
  );
  console.log(
    `[BusinessTaskGenerator] Generated task keys:`,
    allTasks.map(t => `${t.taskType}-${t.relatedEntityId || "none"}`)
  );

  // Filter out recently completed tasks
  const filteredTasks = allTasks.filter(task => {
    const taskKey = `${task.taskType}-${task.relatedEntityId || "none"}`;
    const isCompleted = completedTaskKeys.has(taskKey);
    if (isCompleted) {
      console.log(
        `[BusinessTaskGenerator] Filtering out completed task: ${taskKey}`
      );
    }
    return !isCompleted;
  });

  // Hard expiry enforcement — drop tasks whose expiresAt is in the past
  const now = new Date();
  const activeTasks = filteredTasks.filter(task => {
    if (task.expiresAt && task.expiresAt < now) return false;
    // Self-exclusion: remove tasks targeting the artist's own client record
    if (task.clientId && task.clientId === artistId) return false;
    return true;
  });

  console.log(
    `[BusinessTaskGenerator] After filtering: ${activeTasks.length} tasks (${allTasks.length} generated, ${allTasks.length - filteredTasks.length} completed, ${filteredTasks.length - activeTasks.length} expired)`
  );

  // Deduplicate: for certain task types, only keep the highest-priority task per client
  const DEDUP_TASK_TYPES = new Set([
    "stale_conversation",
    "upcoming_overseas",
    "upcoming_local",
  ]);
  const deduped: BusinessTask[] = [];
  const seenClientTaskKeys = new Set<string>();

  // Sort first so we keep highest-priority duplicates
  activeTasks.sort((a, b) => b.priorityScore - a.priorityScore);

  for (const task of activeTasks) {
    if (DEDUP_TASK_TYPES.has(task.taskType) && task.clientId) {
      const dedupKey = `${task.taskType}-${task.clientId}`;
      if (seenClientTaskKeys.has(dedupKey)) {
        console.log(
          `[BusinessTaskGenerator] Deduped: ${task.title} (${dedupKey})`
        );
        continue;
      }
      seenClientTaskKeys.add(dedupKey);
    }
    deduped.push(task);
  }

  console.log(
    `[BusinessTaskGenerator] After dedup: ${deduped.length} tasks (removed ${activeTasks.length - deduped.length} duplicates)`
  );

  // Return top N tasks
  return deduped.slice(0, maxTasks);
}

export { BENCHMARKS };
