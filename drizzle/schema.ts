import {
  mysqlTable,
  mysqlSchema,
  AnyMySqlColumn,
  primaryKey,
  int,
  varchar,
  text,
  datetime,
  mysqlEnum,
  timestamp,
  index,
  longtext,
  unique,
  tinyint,
  decimal,
} from "drizzle-orm/mysql-core";
import {
  sql,
  type InferSelectModel,
  type InferInsertModel,
  relations,
} from "drizzle-orm";

export const appointments = mysqlTable(
  "appointments",
  {
    id: int().primaryKey().autoincrement(),
    studioId: varchar({ length: 64 }), // Added later via relations, avoiding circular ref if studios is defined below
    conversationId: int().references(() => conversations.id, {
      onDelete: "cascade",
    }),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: varchar({ length: 255 }).notNull(),
    description: text(),
    startTime: datetime({ mode: "string" }).notNull(),
    endTime: datetime({ mode: "string" }).notNull(),
    timeZone: varchar({ length: 64 }).notNull().default("Australia/Brisbane"),
    status: mysqlEnum([
      "pending",
      "confirmed",
      "cancelled",
      "completed",
      "no-show",
    ])
      .default("pending")
      .notNull(),
    serviceName: varchar({ length: 255 }),
    price: int(),
    depositAmount: int(),
    depositPaid: tinyint().default(0),
    paymentProof: text(),
    confirmationSent: tinyint().default(0),
    reminderSent: tinyint().default(0),
    followUpSent: tinyint().default(0),
    actualStartTime: datetime({ mode: "string" }),
    actualEndTime: datetime({ mode: "string" }),
    clientArrived: tinyint().default(0),
    clientPaid: tinyint().default(0),
    amountPaid: int(),
    paymentMethod: mysqlEnum("payment_method", [
      "stripe",
      "paypal",
      "bank",
      "cash",
    ]),
    // ── Payment Linking (§4.5) ──
    depositPaymentId: varchar({ length: 255 }), // Stripe PaymentIntent ID
    balancePaymentId: varchar({ length: 255 }), // null until balance paid
    openBalancePaymentId: varchar({ length: 255 }), // card balance payment offered to the client and not yet paid or cancelled
    totalExpectedAmountCents: int(), // Artist day rate from settings (SSOT)
    totalPaidAmountCents: int().default(0),
    remainingBalanceCents: int(), // derived: expected - paid
    paymentStatus: mysqlEnum("payment_status", [
      "pending_deposit",
      "deposit_paid",
      "fully_paid",
      "refunded",
    ]).default("pending_deposit"),
    // ── Session Plan Linking ──
    projectName: varchar({ length: 255 }), // LLM-generated, editable by artist
    sessionIndex: int(), // Which session in a multi-session plan (1, 2, 3…)
    sessionTotal: int(), // Total sessions in the plan
    sessionPlanId: int(), // FK to sessionPlans — added as column, relation handled separately
    completedAt: timestamp({ mode: "string" }), // When sitting was marked complete
    aftercareTemplateId: int(), // Artist's aftercare template at time of completion
    // lane b1-people-forms-notify (server/migrations/20261219-forms-reminder.sql): when the client was
    // last reminded to sign this sitting's forms, by the artist's Remind them or the day-before job
    formsRemindedAt: datetime({ mode: "string" }),
    // end lane b1-people-forms-notify
    // lane b5-reminders (server/migrations/20261219-reminders.sql): after a balance link reached nobody,
    // the earliest the job may try this sitting again (UTC). Null: no wait. Kept here, not in memory, so
    // every server instance and a restart keep the same hourly spacing.
    balanceReminderRetryAt: datetime({ mode: "string" }),
    // end lane b5-reminders
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export const appointmentLogs = mysqlTable(
  "appointment_logs",
  {
    id: int().primaryKey().autoincrement(),
    appointmentId: int()
      .notNull()
      .references(() => appointments.id, { onDelete: "cascade" }),
    action: mysqlEnum([
      "created",
      "rescheduled",
      "cancelled",
      "completed",
      "proposal_revoked",
      "no-show",
    ]).notNull(),
    oldValue: text(), // JSON
    newValue: text(), // JSON
    performedBy: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [index("log_appt_idx").on(table.appointmentId)]
);

export type InsertAppointmentLog = InferInsertModel<typeof appointmentLogs>;
export type SelectAppointmentLog = InferSelectModel<typeof appointmentLogs>;

export const artistSettings = mysqlTable(
  "artistSettings",
  {
    id: int().primaryKey().autoincrement(),
    userId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    businessName: text(),
    displayName: varchar({ length: 255 }),
    businessAddress: text(),
    businessEmail: varchar({ length: 320 }),
    bsb: varchar({ length: 10 }),
    accountNumber: varchar({ length: 20 }),
    businessCountry: varchar({ length: 2 }).default("AU").notNull(),
    // IANA zone the artist works in; new bookings and imports are read in this zone.
    timeZone: varchar({ length: 64 }).notNull().default("Australia/Brisbane"),
    depositAmount: int(),
    workSchedule: text().notNull(),
    services: text().notNull(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
    autoSendDepositInfo: tinyint().default(0),
    sendAutomatedReminders: tinyint().default(1),
    // Funnel settings (SSOT for booking link)
    publicSlug: varchar({ length: 50 }),
    funnelEnabled: tinyint().default(0),
    funnelWelcomeMessage: text(),
    funnelTheme: varchar({ length: 10 }).default("light"), // SSOT styling theme toggle
    funnelBannerUrl: text(), // Absolute path to a banner image upload
    styleOptions: text(), // JSON array of style options
    keywords: text(), // Comma-separated or JSON array of keywords
    placementOptions: text(), // JSON array of placement options
    budgetRanges: text(), // JSON array of budget range objects
    licenceNumber: varchar({ length: 100 }),
    consentTemplate: text(),
    medicalTemplate: text(),
    form9Template: text(),
    // Calendar Synchronisation
    googleCalendarToken: text(), // Secure oauth JSON
    appleCalendarUrl: text(), // Secure polling URL
    // Travel Features
    travelDates: text(), // JSON array of { id, location, country, startDate, endDate }
    // Billing & Subscription
    subscriptionTier: mysqlEnum(["basic", "pro", "elite"]).default("basic"),
    stripeCustomerId: varchar({ length: 255 }),
    stripeSubscriptionId: varchar({ length: 255 }),
    subscriptionStatus: mysqlEnum([
      "active",
      "past_due",
      "canceled",
      "trialing",
    ]).default("active"),
    // ── Stripe Connect (§6.1) ──
    stripeConnectAccountId: varchar({ length: 255 }),
    stripeConnectOnboardingComplete: tinyint().default(0),
    stripeConnectPayoutsEnabled: tinyint().default(0),
    stripeConnectAccountType: mysqlEnum("stripe_connect_account_type", [
      "standard",
      "express",
      "custom",
    ]).default("standard"),
    stripeConnectDetailsSubmitted: tinyint().default(0),
    // ── Payment Settings (v2.3 §3) ──
    depositPercentage: int().default(25), // Free=25 fixed, Pro/Top configurable
    allowUpfrontPayment: tinyint().default(0), // Pro only, off by default
    instantPayoutsEnabled: tinyint().default(0), // Opt-in, ~1% fee
    // ── Reschedule Policy ──
    rescheduleNoticePeriodHours: int().default(72), // 24/48/72/168/336/672 hours
    // ── Geo Location ──
    lat: decimal({ precision: 10, scale: 7 }), // Latitude for map pin
    lng: decimal({ precision: 10, scale: 7 }), // Longitude for map pin
    // ── Contact Visibility Toggles ──
    showEmail: tinyint().default(1),
    showPhone: tinyint().default(1),
    showCity: tinyint().default(1),
    showWebsite: tinyint().default(0),
    // lane b7-public-prices (server/migrations/20261221-public-studio-address.sql): 1 shows the studio
    // name and address on the artist's public page and to signed-in strangers; 0 (the default) keeps
    // them for the artist and their clients only
    showStudioAddress: tinyint().notNull().default(0),
    // end lane b7-public-prices
    websiteUrl: text(),
    // ── Notification & Automation Settings ──
    notificationMode: mysqlEnum("notification_mode", [
      "manual",
      "automatic",
    ]).default("manual"),
    googlePlaceId: varchar({ length: 255 }),
    quietHoursEnabled: tinyint().default(0),
    quietHoursStart: int().default(21),
    quietHoursEnd: int().default(7),
    // lane b2-quotes (server/migrations/20261219-quote-lapse.sql): hold quoted dates for 24, 48 or 72
    // hours (NULL: no hold, nothing lapses); remindQuote 1 nudges the client half-way through the hold
    quoteHoldHours: int(),
    remindQuote: tinyint().notNull().default(0),
    // end lane b2-quotes
    // lane b3-public (server/migrations/20261219-public-openings.sql): 1 shows the artist's next openings
    // and pick-a-time on their public page; 0 (the default) keeps their free time private
    publicOpenings: tinyint().notNull().default(0),
    // end lane b3-public
    // lane b5-reminders (server/migrations/20261219-reminders.sql): remindForms 1 reminds a client the
    // day before a sitting whose forms are unsigned; remindAftercare 1 sends a check-in as each aftercare
    // phase begins (both off by default). reminderHour is the local hour (0-23) the morning reminders go
    // out from, in the sitting's zone; 7 keeps today's 7 am. The balance link stays sendAutomatedReminders.
    remindForms: tinyint().notNull().default(0),
    remindAftercare: tinyint().notNull().default(0),
    reminderHour: tinyint().notNull().default(7),
    // end lane b5-reminders
    // lane b9-supplier-fulfilment (server/migrations/20261223-supplier-fulfilment.sql): 1 emails each
    // paid supply order to a supplier without a connected store (its contact email); 0 (the default)
    // keeps today's behaviour, where the artist tells the supplier themselves or taps to send it
    emailSupplierOrders: tinyint().notNull().default(0),
    // end lane b9-supplier-fulfilment
    // lane b10-wallpaper (server/migrations/20261224-artist-wallpaper.sql): the artist's wallpaper, one of
    // WALLPAPER_IDS in shared/wallpapers.ts, synced across their devices (NULL: each device keeps its own
    // choice, as before). shareWallpaper 1 shows it to their clients; 0 (the default) keeps it to themselves
    wallpaper: varchar({ length: 20 }),
    shareWallpaper: tinyint().notNull().default(0),
    // end lane b10-wallpaper
  },
  table => [unique("artistSettings_publicSlug_unique").on(table.publicSlug)]
);

// lane b4-slug-settings (server/migrations/20261219-slug-history.sql): a link name an artist moved
// away from keeps pointing to them, so their old links still reach their page and no other artist
// can take the name.
export const artistSlugHistory = mysqlTable("artist_slug_history", {
  slug: varchar({ length: 50 }).notNull().primaryKey(),
  userId: varchar({ length: 64 })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  retiredAt: timestamp({ mode: "string" }).default(sql`(now())`),
});
export type SelectArtistSlugHistory = InferSelectModel<
  typeof artistSlugHistory
>;
// end lane b4-slug-settings

export const clientContent = mysqlTable(
  "client_content",
  {
    id: int().primaryKey().autoincrement(),
    clientId: varchar("client_id", { length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    artistId: varchar("artist_id", { length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    fileKey: varchar("file_key", { length: 255 }).notNull(),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    fileType: mysqlEnum("file_type", ["image", "video"]).notNull(),
    mimeType: varchar("mime_type", { length: 100 }).notNull(),
    fileSize: int("file_size").notNull(),
    title: varchar({ length: 255 }),
    description: text(),
    createdAt: timestamp("created_at", { mode: "string" }).defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "string" })
      .defaultNow()
      .onUpdateNow(),
  },
  table => [
    index("artist_id").on(table.artistId),
    index("idx_client_artist").on(table.clientId, table.artistId),
    index("idx_file_key").on(table.fileKey),
  ]
);

export const clientNotes = mysqlTable(
  "client_notes",
  {
    id: varchar({ length: 255 }).primaryKey(),
    artistId: varchar("artist_id", { length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: varchar("client_id", { length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    note: text().notNull(),
    createdAt: timestamp("created_at", { mode: "string" }).defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "string" })
      .defaultNow()
      .onUpdateNow(),
  },
  table => [
    index("client_id").on(table.clientId),
    index("idx_artist_client").on(table.artistId, table.clientId),
  ]
);

// lane b5-people (server/migrations/20261219-client-tags.sql): artist-private tags on a client card.
// They can be health facts (a latex allergy), so only the artist who wrote them reads them and no
// client-facing response includes them. The artist's account deletion deletes their tags; a client's
// account is only scrubbed, so tags about them stay with the artist, as client_notes do.
export const clientTags = mysqlTable(
  "client_tags",
  {
    id: int().autoincrement().notNull().primaryKey(),
    artistId: varchar("artist_id", { length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: varchar("client_id", { length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tag: varchar({ length: 40 }).notNull(),
    createdAt: timestamp("created_at", { mode: "string" }).defaultNow(),
  },
  table => [
    unique("client_tags_unique").on(table.artistId, table.clientId, table.tag),
    index("client_tags_artist_tag").on(table.artistId, table.tag),
  ]
);
export type SelectClientTag = InferSelectModel<typeof clientTags>;
// end lane b5-people

export const consultations = mysqlTable(
  "consultations",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "cascade",
    }),
    conversationId: int().references(() => conversations.id, {
      onDelete: "cascade",
    }),
    subject: varchar({ length: 255 }).notNull(),
    description: text().notNull(),
    preferredDate: datetime({ mode: "string" }),
    status: mysqlEnum([
      "pending",
      "responded",
      "scheduled",
      "completed",
      "cancelled",
      "archived",
    ])
      .default("pending")
      .notNull(),
    leadId: int(),
    viewed: tinyint().default(0),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export const conversations = mysqlTable(
  "conversations",
  {
    id: int().primaryKey().autoincrement(),
    studioId: varchar({ length: 64 }), // Added for multi-tenant support
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "cascade",
    }),
    leadId: int(),
    pinnedConsultationId: int(), // Breaking circular reference for now
    lastMessageAt: timestamp({ mode: "string" }).default(sql`(now())`),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    index("conv_artist_idx").on(table.artistId),
    index("conv_client_idx").on(table.clientId),
  ]
);

export const fileStorage = mysqlTable(
  "file_storage",
  {
    fileKey: varchar("file_key", { length: 255 }).primaryKey(),
    fileData: longtext("file_data").notNull(),
    mimeType: varchar("mime_type", { length: 100 }).notNull(),
    createdAt: timestamp("created_at", { mode: "string" }).defaultNow(),
  },
  table => []
);

export const messages = mysqlTable(
  "messages",
  {
    id: int().primaryKey().autoincrement(),
    conversationId: int()
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    senderId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    content: text().notNull(),
    messageType: mysqlEnum([
      "text",
      "system",
      "appointment_request",
      "appointment_confirmed",
      "image",
      "video",
      "studio_invite",
      "session_plan",
      "session_plan_accepted",
      "touchup_request",
      "balance_paid",
    ])
      .default("text")
      .notNull(),
    metadata: text(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    readBy: text(),
  },
  table => [index("msg_conversation_idx").on(table.conversationId)]
);

export const notificationSettings = mysqlTable(
  "notificationSettings",
  {
    id: int().primaryKey().autoincrement(),
    userId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    followupEnabled: tinyint().default(0),
    followupSms: tinyint().default(0),
    followupEmail: tinyint().default(0),
    followupPush: tinyint().default(0),
    followupText: text(),
    followupTriggerType: varchar({ length: 50 }).default("days"),
    followupTriggerValue: int().default(1),
    aftercareEnabled: tinyint().default(0),
    aftercareSms: tinyint().default(0),
    aftercareEmail: tinyint().default(0),
    aftercarePush: tinyint().default(0),
    aftercareDailyMessage: text(),
    aftercarePostMessage: text(),
    aftercareFrequency: varchar({ length: 50 }).default("daily"),
    aftercareDurationDays: int().default(14),
    aftercareTime: varchar({ length: 10 }).default("09:00"),
    reviewEnabled: tinyint().default(0),
    reviewSms: tinyint().default(0),
    reviewEmail: tinyint().default(0),
    reviewPush: tinyint().default(0),
    reviewText: text(),
    reviewGoogleLink: varchar({ length: 500 }),
    reviewFacebookLink: varchar({ length: 500 }),
    reviewCustomLink: varchar({ length: 500 }),
    reviewTriggerType: varchar({ length: 50 }).default("days"),
    reviewTriggerValue: int().default(3),
    prebookingEnabled: tinyint().default(0),
    prebookingSms: tinyint().default(0),
    prebookingEmail: tinyint().default(0),
    prebookingPush: tinyint().default(0),
    prebookingText: text(),
    prebookingIncludeDetails: tinyint().default(1),
    prebookingIncludeTime: tinyint().default(1),
    prebookingIncludeMaps: tinyint().default(0),
    prebookingTriggerType: varchar({ length: 50 }).default("hours"),
    prebookingTriggerValue: int().default(24),
    businessLocation: varchar({ length: 500 }),
    businessAddress: text(),
    createdAt: timestamp({ mode: "string" }).defaultNow(),
    updatedAt: timestamp({ mode: "string" }).defaultNow().onUpdateNow(),
  },
  table => [unique("userId").on(table.userId)]
);

export const notificationTemplates = mysqlTable(
  "notificationTemplates",
  {
    id: int().primaryKey().autoincrement(),
    userId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    templateType: mysqlEnum([
      "confirmation",
      "reminder",
      "follow_up",
      "birthday",
      "promotional",
      "aftercare",
      "preparation",
      "custom",
    ]).notNull(),
    title: varchar({ length: 255 }).notNull(),
    content: text().notNull(),
    timing: text(),
    enabled: tinyint().default(1),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export const policies = mysqlTable(
  "policies",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    policyType: mysqlEnum([
      "deposit",
      "design",
      "reschedule",
      "cancellation",
    ]).notNull(),
    title: varchar({ length: 255 }).notNull(),
    content: text().notNull(),
    enabled: tinyint().default(1),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export const portfolios = mysqlTable(
  "portfolios",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    imageUrl: text().notNull(),
    description: text(),
    sortOrder: int().default(0),
    // ── Instagram import fields ──
    source: varchar({ length: 20 }).default("upload"), // "upload" | "instagram"
    mediaType: varchar({ length: 20 }).default("image"), // "image" | "video" | "carousel"
    externalMediaId: varchar({ length: 64 }), // Instagram media ID (dedup key)
    externalPermalink: text(), // Instagram post URL
    cdnUrl: text(), // Current Instagram CDN URL (refreshed)
    cdnUrlExpiresAt: timestamp({ mode: "string" }), // Parsed expiry from oe param
    thumbnailUrl: text(), // R2 thumbnail URL
    caption: text(), // Original Instagram caption
    publishedAt: timestamp({ mode: "string" }), // Original publish date
    availabilityState: varchar({ length: 20 }).default("available"), // "available" | "removed" | "restricted"
    importBatchId: int(), // FK to instagram_imports
    tags: text(), // JSON array: ["realism","portrait","brisbane"]
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export const portfolioLikes = mysqlTable(
  "portfolio_likes",
  {
    id: int().primaryKey().autoincrement(),
    portfolioId: int()
      .notNull()
      .references(() => portfolios.id, { onDelete: "cascade" }),
    userId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [unique("user_portfolio_like").on(table.userId, table.portfolioId)]
);

export const quickActionButtons = mysqlTable(
  "quickActionButtons",
  {
    id: int().primaryKey().autoincrement(),
    userId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: varchar({ length: 100 }).notNull(),
    actionType: mysqlEnum([
      "send_text",
      "find_availability",
      "deposit_info",
      "custom",
    ]).notNull(),
    content: text().notNull(),
    position: int().default(0).notNull(),
    enabled: tinyint().default(1),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export const socialMessageSync = mysqlTable(
  "socialMessageSync",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    platform: mysqlEnum(["instagram", "facebook"]).notNull(),
    lastSyncedAt: timestamp({ mode: "string" }),
    lastMessageId: varchar({ length: 255 }),
    accessToken: text(),
    refreshToken: text(),
    tokenExpiresAt: timestamp({ mode: "string" }),
    enabled: tinyint().default(1),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export const users = mysqlTable(
  "users",
  {
    id: varchar({ length: 64 }).primaryKey(),
    clerkId: varchar({ length: 255 }).unique(),
    name: text(),
    email: varchar({ length: 320 }),
    loginMethod: varchar({ length: 64 }),
    role: varchar({ length: 20 }).default("client").notNull(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    lastSignedIn: timestamp({ mode: "string" }).default(sql`(now())`),
    phone: varchar({ length: 20 }),
    avatar: text(),
    bio: text(),
    instagramId: varchar({ length: 255 }),
    instagramUsername: varchar({ length: 255 }),
    facebookId: varchar({ length: 255 }),
    facebookName: varchar({ length: 255 }),
    hasCompletedOnboarding: tinyint().default(0),
    password: text(),
    birthday: datetime({ mode: "string" }),
    address: text(),
    city: varchar({ length: 255 }),
    country: varchar({ length: 100 }), // ISO or full string
    gender: mysqlEnum(["male", "female", "other", "prefer_not_to_say"]),
    savedSignature: longtext(),
    googleSub: varchar({ length: 255 }), // Google OAuth subject ID for stable identity matching
  },
  table => []
);

export type User = InferSelectModel<typeof users>;

export const studios = mysqlTable(
  "studios",
  {
    id: varchar({ length: 64 }).primaryKey(),
    name: varchar({ length: 255 }).notNull(),
    ownerId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    stripeCheckoutSessionId: varchar({ length: 255 }),
    stripeSubscriptionId: varchar({ length: 255 }),
    subscriptionStatus: mysqlEnum([
      "active",
      "past_due",
      "canceled",
      "trialing",
    ]).default("active"),
    subscriptionTier: mysqlEnum(["solo", "studio"]).default("solo"),
    publicSlug: varchar({ length: 50 }),
    funnelEnabled: tinyint().default(0),
    logoUrl: text(),
    description: text(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [unique("studios_publicSlug_unique").on(table.publicSlug)]
);

export const studioMembers = mysqlTable(
  "studio_members",
  {
    id: int().primaryKey().autoincrement(),
    studioId: varchar({ length: 64 })
      .notNull()
      .references(() => studios.id, { onDelete: "cascade" }),
    userId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: mysqlEnum(["owner", "manager", "artist", "apprentice"])
      .default("artist")
      .notNull(),
    status: mysqlEnum([
      "active",
      "inactive",
      "pending_invite",
      "declined",
      "removed",
    ])
      .default("active")
      .notNull(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [unique("studio_user_unique").on(table.studioId, table.userId)]
);

export type Studio = InferSelectModel<typeof studios>;
export type StudioMember = InferSelectModel<typeof studioMembers>;

export const voucherTemplates = mysqlTable(
  "voucher_templates",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: varchar({ length: 255 }).notNull(),
    value: int().notNull(), // stored in cents
    description: text(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export const issuedVouchers = mysqlTable(
  "issued_vouchers",
  {
    id: int().primaryKey().autoincrement(),
    templateId: int()
      .notNull()
      .references(() => voucherTemplates.id, { onDelete: "cascade" }),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    code: varchar({ length: 50 }).notNull().unique(),
    status: mysqlEnum(["active", "redeemed", "expired"])
      .default("active")
      .notNull(),
    expiresAt: timestamp({ mode: "string" }),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    redeemedAt: timestamp({ mode: "string" }),
  },
  table => [index("idx_templateId").on(table.templateId)]
);

export const notificationOutbox = mysqlTable(
  "notification_outbox",
  {
    id: int().primaryKey().autoincrement(),
    eventType: varchar({ length: 100 }).notNull(),
    payloadJson: text().notNull(),
    status: mysqlEnum(["pending", "sent", "failed"]).default("pending"),
    attemptCount: int().default(0),
    lastError: text(),
    nextAttemptAt: datetime({ mode: "string" }),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    index("idx_status_next_attempt").on(table.status, table.nextAttemptAt),
  ]
);

export const moodboards = mysqlTable(
  "moodboards",
  {
    id: int().primaryKey().autoincrement(),
    clientId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: varchar({ length: 255 }).notNull(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export const moodboardItems = mysqlTable(
  "moodboard_items",
  {
    id: int().primaryKey().autoincrement(),
    moodboardId: int()
      .notNull()
      .references(() => moodboards.id, { onDelete: "cascade" }),
    imageUrl: text().notNull(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export type InsertAppointment = InferInsertModel<typeof appointments>;
export type SelectAppointment = InferSelectModel<typeof appointments>;
export type InsertUser = InferInsertModel<typeof users>;
export type SelectUser = InferSelectModel<typeof users>;
export type InsertPolicy = InferInsertModel<typeof policies>;
export type SelectPolicy = InferSelectModel<typeof policies>;
export type InsertConsultation = InferInsertModel<typeof consultations>;
export type SelectConsultation = InferSelectModel<typeof consultations>;
export type InsertConversation = InferInsertModel<typeof conversations>;
export type InsertMessage = InferInsertModel<typeof messages>;
export type InsertSocialMessageSync = InferInsertModel<
  typeof socialMessageSync
>;
export type InsertPortfolio = InferInsertModel<typeof portfolios>;
export type InsertVoucherTemplate = InferInsertModel<typeof voucherTemplates>;
export type InsertIssuedVoucher = InferInsertModel<typeof issuedVouchers>;
export type InsertNotificationOutbox = InferInsertModel<
  typeof notificationOutbox
>;
export type InsertArtistSettings = InferInsertModel<typeof artistSettings>;
export type SelectArtistSettings = InferSelectModel<typeof artistSettings>;
export type InsertQuickActionButton = InferInsertModel<
  typeof quickActionButtons
>;
export type SelectQuickActionButton = InferSelectModel<
  typeof quickActionButtons
>;
export type InsertNotificationTemplate = InferInsertModel<
  typeof notificationTemplates
>;
export type SelectNotificationTemplate = InferSelectModel<
  typeof notificationTemplates
>;

export const usersRelations = relations(users, ({ many }) => ({
  artistAppointments: many(appointments, {
    relationName: "artist_appointments",
  }),
  clientAppointments: many(appointments, {
    relationName: "client_appointments",
  }),
  artistConsultations: many(consultations, {
    relationName: "artist_consultations",
  }),
  clientConsultations: many(consultations, {
    relationName: "client_consultations",
  }),
  portfolios: many(portfolios),
  portfolioLikes: many(portfolioLikes),
  voucherTemplates: many(voucherTemplates),
  issuedVouchersAsArtist: many(issuedVouchers, {
    relationName: "artist_issued_vouchers",
  }),
  issuedVouchersAsClient: many(issuedVouchers, {
    relationName: "client_issued_vouchers",
  }),
  moodboards: many(moodboards),
}));

export const appointmentsRelations = relations(
  appointments,
  ({ one, many }) => ({
    artist: one(users, {
      fields: [appointments.artistId],
      references: [users.id],
      relationName: "artist_appointments",
    }),
    client: one(users, {
      fields: [appointments.clientId],
      references: [users.id],
      relationName: "client_appointments",
    }),
    conversation: one(conversations, {
      fields: [appointments.conversationId],
      references: [conversations.id],
    }),
    logs: many(appointmentLogs),
  })
);

export const appointmentLogsRelations = relations(
  appointmentLogs,
  ({ one }) => ({
    appointment: one(appointments, {
      fields: [appointmentLogs.appointmentId],
      references: [appointments.id],
    }),
    performer: one(users, {
      fields: [appointmentLogs.performedBy],
      references: [users.id],
    }),
  })
);

export const consultationsRelations = relations(consultations, ({ one }) => ({
  artist: one(users, {
    fields: [consultations.artistId],
    references: [users.id],
    relationName: "artist_consultations",
  }),
  client: one(users, {
    fields: [consultations.clientId],
    references: [users.id],
    relationName: "client_consultations",
  }),
  conversation: one(conversations, {
    fields: [consultations.conversationId],
    references: [conversations.id],
  }),
  lead: one(leads, {
    fields: [consultations.leadId],
    references: [leads.id],
  }),
}));

export const conversationsRelations = relations(
  conversations,
  ({ one, many }) => ({
    artist: one(users, {
      fields: [conversations.artistId],
      references: [users.id],
    }),
    client: one(users, {
      fields: [conversations.clientId],
      references: [users.id],
    }),
    messages: many(messages),
    appointments: many(appointments),
    consultations: many(consultations),
    lead: one(leads, {
      fields: [conversations.leadId],
      references: [leads.id],
    }),
  })
);

export const messagesRelations = relations(messages, ({ one }) => ({
  conversation: one(conversations, {
    fields: [messages.conversationId],
    references: [conversations.id],
  }),
  sender: one(users, {
    fields: [messages.senderId],
    references: [users.id],
  }),
}));

export const portfoliosRelations = relations(portfolios, ({ one, many }) => ({
  artist: one(users, {
    fields: [portfolios.artistId],
    references: [users.id],
  }),
  likes: many(portfolioLikes),
  classifications: many(portfolioClassifications),
  importBatch: one(instagramImports, {
    fields: [portfolios.importBatchId],
    references: [instagramImports.id],
  }),
}));

export const portfolioLikesRelations = relations(portfolioLikes, ({ one }) => ({
  portfolio: one(portfolios, {
    fields: [portfolioLikes.portfolioId],
    references: [portfolios.id],
  }),
  user: one(users, {
    fields: [portfolioLikes.userId],
    references: [users.id],
  }),
}));

export const voucherTemplatesRelations = relations(
  voucherTemplates,
  ({ one, many }) => ({
    artist: one(users, {
      fields: [voucherTemplates.artistId],
      references: [users.id],
    }),
    issuedVouchers: many(issuedVouchers),
  })
);

export const issuedVouchersRelations = relations(issuedVouchers, ({ one }) => ({
  template: one(voucherTemplates, {
    fields: [issuedVouchers.templateId],
    references: [voucherTemplates.id],
  }),
  artist: one(users, {
    fields: [issuedVouchers.artistId],
    references: [users.id],
    relationName: "artist_issued_vouchers",
  }),
  client: one(users, {
    fields: [issuedVouchers.clientId],
    references: [users.id],
    relationName: "client_issued_vouchers",
  }),
}));

export const moodboardsRelations = relations(moodboards, ({ one, many }) => ({
  client: one(users, {
    fields: [moodboards.clientId],
    references: [users.id],
  }),
  items: many(moodboardItems),
}));

export const moodboardItemsRelations = relations(moodboardItems, ({ one }) => ({
  moodboard: one(moodboards, {
    fields: [moodboardItems.moodboardId],
    references: [moodboards.id],
  }),
}));

// ==========================================
// REVENUE PROTECTION ALGORITHM TABLES
// ==========================================

/**
 * Task Completion Registry
 * Records every task completion for analytics
 */
export const taskCompletions = mysqlTable(
  "task_completions",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskType: varchar({ length: 100 }).notNull(), // e.g., 'new_consultation', 'deposit_collection', 'birthday_outreach'
    taskTier: mysqlEnum(["tier1", "tier2", "tier3", "tier4"]).notNull(),
    taskDomain: mysqlEnum(["business", "social", "personal"])
      .default("business")
      .notNull(),
    relatedEntityType: varchar({ length: 50 }), // 'consultation', 'appointment', 'conversation', 'user'
    relatedEntityId: varchar({ length: 64 }), // ID of the related entity
    clientId: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "set null",
    }),
    priorityScore: int().notNull(), // Score at time of completion
    startedAt: timestamp({ mode: "string" }).notNull(), // When task was selected/started
    completedAt: timestamp({ mode: "string" }).notNull(), // When task was marked complete
    timeToCompleteSeconds: int().notNull(), // Calculated: completedAt - startedAt
    actionTaken: varchar({ length: 50 }), // 'sms', 'email', 'in_app', 'manual'
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    index("idx_artist_task_type").on(table.artistId, table.taskType),
    index("idx_artist_completed").on(table.artistId, table.completedAt),
    index("idx_task_domain").on(table.taskDomain),
  ]
);

/**
 * Weekly Analytics Snapshots
 * Pre-computed weekly metrics for the analytics modal
 */
export const weeklyAnalytics = mysqlTable(
  "weekly_analytics",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    weekStartDate: datetime({ mode: "string" }).notNull(), // Monday of the week
    weekEndDate: datetime({ mode: "string" }).notNull(), // Sunday of the week

    // Task completion metrics
    totalTasksCompleted: int().default(0),
    tier1TasksCompleted: int().default(0),
    tier2TasksCompleted: int().default(0),
    tier3TasksCompleted: int().default(0),
    tier4TasksCompleted: int().default(0),

    // Response time metrics (in seconds)
    avgConsultationResponseTime: int(), // Average time to respond to new consultations
    fastestConsultationResponse: int(),
    slowestConsultationResponse: int(),

    // Task completion time metrics (in seconds)
    avgTaskCompletionTime: int(),
    avgTier1CompletionTime: int(),
    avgTier2CompletionTime: int(),

    // Follow-up metrics
    followUpsWithin24Hours: int().default(0),
    followUpsWithin48Hours: int().default(0),
    totalFollowUpsNeeded: int().default(0),
    followUpRate: int(), // Percentage (0-100)

    // Revenue protection metrics
    depositsCollected: int().default(0),
    depositsOutstanding: int().default(0),
    appointmentsConfirmed: int().default(0),
    appointmentsUnconfirmed: int().default(0),

    // Consultation conversion
    newConsultations: int().default(0),
    consultationsConverted: int().default(0), // Became appointments
    conversionRate: int(), // Percentage (0-100)

    // Comparison to benchmarks (stored as percentage relative to benchmark)
    responseTimeVsBenchmark: int(), // 100 = at benchmark, >100 = faster, <100 = slower
    completionRateVsBenchmark: int(),
    followUpRateVsBenchmark: int(),

    // Overall efficiency score (0-100)
    efficiencyScore: int(),

    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    unique("artist_week").on(table.artistId, table.weekStartDate),
    index("idx_artist_week").on(table.artistId, table.weekStartDate),
  ]
);

/**
 * Artist Dashboard Settings
 * Stores artist preferences for dashboard behavior
 */
export const dashboardSettings = mysqlTable(
  "dashboard_settings",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),

    // Task display settings
    maxVisibleTasks: int().default(10),

    // Booking goal settings
    goalAdvancedBookingMonths: int().default(3), // How far ahead they want to be booked (1-12)

    // Email client preference
    preferredEmailClient: mysqlEnum([
      "default",
      "gmail",
      "outlook",
      "apple_mail",
    ]).default("default"),

    // Analytics preferences
    showWeeklySnapshot: tinyint().default(1),
    lastSnapshotShownAt: timestamp({ mode: "string" }),

    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [unique("artist_dashboard_settings").on(table.artistId)]
);

/**
 * Active Tasks Cache
 * Stores currently generated tasks for quick retrieval
 * Regenerated on relevant data changes
 */
export const activeTasks = mysqlTable(
  "active_tasks",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskDomain: mysqlEnum(["business", "social", "personal"])
      .default("business")
      .notNull(),
    taskType: varchar({ length: 100 }).notNull(),
    taskTier: mysqlEnum(["tier1", "tier2", "tier3", "tier4"]).notNull(),
    title: varchar({ length: 255 }).notNull(),
    context: text(), // Additional context shown on card
    priorityScore: int().notNull(),
    priorityLevel: mysqlEnum(["critical", "high", "medium", "low"]).notNull(),

    // Related entity info
    relatedEntityType: varchar({ length: 50 }),
    relatedEntityId: varchar({ length: 64 }),
    clientId: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "cascade",
    }),
    clientName: varchar({ length: 255 }),

    // Action info for SMS/Email integration
    actionType: mysqlEnum(["in_app", "sms", "email", "external"]),
    smsNumber: varchar({ length: 20 }),
    smsBody: text(),
    emailRecipient: varchar({ length: 320 }),
    emailSubject: varchar({ length: 255 }),
    emailBody: text(),
    deepLink: varchar({ length: 500 }), // In-app navigation link

    // Timing info
    dueAt: timestamp({ mode: "string" }), // When this task becomes urgent
    expiresAt: timestamp({ mode: "string" }), // When this task is no longer relevant

    // Tracking
    startedAt: timestamp({ mode: "string" }), // When user selected this task

    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    index("idx_artist_domain").on(table.artistId, table.taskDomain),
    index("idx_artist_score").on(table.artistId, table.priorityScore),
  ]
);

// Type exports for new tables
export type InsertTaskCompletion = InferInsertModel<typeof taskCompletions>;
export type SelectTaskCompletion = InferSelectModel<typeof taskCompletions>;
export type InsertWeeklyAnalytics = InferInsertModel<typeof weeklyAnalytics>;
export type SelectWeeklyAnalytics = InferSelectModel<typeof weeklyAnalytics>;
export type InsertDashboardSettings = InferInsertModel<
  typeof dashboardSettings
>;
export type SelectDashboardSettings = InferSelectModel<
  typeof dashboardSettings
>;
export type InsertActiveTask = InferInsertModel<typeof activeTasks>;
export type SelectActiveTask = InferSelectModel<typeof activeTasks>;

// Relations for new tables
export const taskCompletionsRelations = relations(
  taskCompletions,
  ({ one }) => ({
    artist: one(users, {
      fields: [taskCompletions.artistId],
      references: [users.id],
    }),
    client: one(users, {
      fields: [taskCompletions.clientId],
      references: [users.id],
    }),
  })
);

export const weeklyAnalyticsRelations = relations(
  weeklyAnalytics,
  ({ one }) => ({
    artist: one(users, {
      fields: [weeklyAnalytics.artistId],
      references: [users.id],
    }),
  })
);

export const dashboardSettingsRelations = relations(
  dashboardSettings,
  ({ one }) => ({
    artist: one(users, {
      fields: [dashboardSettings.artistId],
      references: [users.id],
    }),
  })
);

export const activeTasksRelations = relations(activeTasks, ({ one }) => ({
  artist: one(users, {
    fields: [activeTasks.artistId],
    references: [users.id],
  }),
  client: one(users, {
    fields: [activeTasks.clientId],
    references: [users.id],
  }),
}));

// ==========================================
// CONSULTATION FUNNEL / ARTIST LINK TABLES
// ==========================================

/**
 * Artist Public Profile Settings
 * Stores artist's public link configuration and customization
 */
export const artistPublicProfile = mysqlTable(
  "artist_public_profile",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),

    // Public link slug (e.g., "pmason" for toi.app/start/pmason)
    slug: varchar({ length: 50 }).notNull().unique(),

    // Profile display settings
    displayName: varchar({ length: 255 }),
    tagline: text(), // Short bio/tagline for public profile
    profileImageUrl: text(),
    coverImageUrl: text(),

    // Funnel settings
    funnelEnabled: tinyint().default(1), // Whether public link is active

    // Funnel step configuration (JSON array of enabled steps)
    // Default: ['intent', 'contact', 'style', 'budget', 'availability']
    enabledSteps: text().default(
      '["intent","contact","style","budget","availability"]'
    ),

    // Style options available (JSON array)
    styleOptions: text().default(
      '["realism","traditional","neo-traditional","japanese","blackwork","dotwork","watercolor","geometric","minimalist","other"]'
    ),

    // Placement options available (JSON array)
    placementOptions: text().default(
      '["full-sleeve","half-sleeve","forearm","upper-arm","back-piece","chest","ribs","thigh","calf","hand","neck","other"]'
    ),

    // Budget ranges available (JSON array of {label, min, max})
    budgetRanges: text().default(
      '[{"label":"Under $500","min":0,"max":500},{"label":"$500-$1,000","min":500,"max":1000},{"label":"$1,000-$2,500","min":1000,"max":2500},{"label":"$2,500-$5,000","min":2500,"max":5000},{"label":"$5,000-$10,000","min":5000,"max":10000},{"label":"$10,000+","min":10000,"max":null}]'
    ),

    // Availability settings
    showAvailability: tinyint().default(1),

    // Analytics
    totalViews: int().default(0),
    totalSubmissions: int().default(0),

    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    unique("artist_public_profile_artist").on(table.artistId),
    index("idx_slug").on(table.slug),
  ]
);

/**
 * Leads Table
 * The single source of truth for all consultation funnel submissions
 * This is the core entity that drives the Revenue Protection Algorithm
 */
export const leads = mysqlTable(
  "leads",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),

    // Client info (may or may not have a user account yet)
    clientId: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "set null",
    }),
    clientName: varchar({ length: 255 }).notNull(),
    clientFirstName: varchar({ length: 100 }),
    clientLastName: varchar({ length: 100 }),
    clientBirthdate: varchar({ length: 20 }),
    clientEmail: varchar({ length: 320 }).notNull(),
    clientPhone: varchar({ length: 20 }),
    clientGender: mysqlEnum(["male", "female", "other", "prefer_not_to_say"]),

    // Lead source tracking
    source: mysqlEnum([
      "funnel",
      "direct_message",
      "instagram",
      "facebook",
      "referral",
      "walk_in",
      "other",
    ])
      .default("funnel")
      .notNull(),
    sourceDetails: text(), // Additional source info (e.g., referrer name, ad campaign)
    funnelSessionId: varchar({ length: 64 }), // Links to funnel_sessions for analytics

    // Lead status progression
    status: mysqlEnum([
      "new", // Just submitted, not viewed
      "viewed", // Artist has seen the lead
      "contacted", // Artist has reached out
      "qualifying", // In discussion, gathering more info
      "proposal_sent", // Proposal/quote sent
      "proposal_accepted", // Client accepted proposal
      "deposit_requested", // Deposit has been requested
      "deposit_pending", // Deposit claimed but not verified
      "deposit_verified", // Deposit confirmed
      "scheduled", // Appointment booked
      "completed", // Work done
      "lost", // Lead didn't convert
      "archived", // Old/inactive lead
    ])
      .default("new")
      .notNull(),

    // Intent/Project details (from funnel)
    projectType: varchar({ length: 100 }), // e.g., 'full-sleeve', 'back-piece', 'cover-up'
    projectDescription: text(),

    // Style preferences
    stylePreferences: text(), // JSON array of selected styles
    referenceImages: text(), // JSON array of uploaded image URLs
    bodyPlacementImages: text(), // JSON array of body placement photo URLs

    // Size & Budget
    placement: varchar({ length: 100 }),
    estimatedSize: varchar({ length: 100 }), // e.g., 'small', 'medium', 'large', 'extra-large'
    budgetMin: int(), // In cents
    budgetMax: int(), // In cents
    budgetLabel: varchar({ length: 100 }), // Human-readable budget range

    // Availability preferences
    preferredTimeframe: varchar({ length: 100 }), // e.g., 'asap', '1-3 months', '3-6 months', '6-12 months'
    preferredMonths: text(), // JSON array of preferred months
    urgency: mysqlEnum(["flexible", "moderate", "urgent"]).default("flexible"),

    // Derived tags (computed from form answers, stored as JSON array)
    // e.g., ["Full Sleeve", "Est $6k-$8k", "High Priority", "Realism", "2026 Target"]
    derivedTags: text(),

    // Priority scoring (computed by algorithm)
    priorityScore: int().default(0),
    priorityTier: mysqlEnum(["tier1", "tier2", "tier3", "tier4"]).default(
      "tier2"
    ),

    // Value estimation
    estimatedValue: int(), // In cents, computed from budget range

    // Linked entities (created when lead progresses)
    conversationId: int(),
    consultationId: int(),
    appointmentId: int().references(() => appointments.id, {
      onDelete: "set null",
    }),

    // Proposal tracking
    proposalSentAt: timestamp({ mode: "string" }),
    proposalAcceptedAt: timestamp({ mode: "string" }),
    proposedDates: text(), // JSON array of proposed date options
    acceptedDate: datetime({ mode: "string" }),

    // Deposit tracking
    depositAmount: int(), // In cents
    depositRequestedAt: timestamp({ mode: "string" }),
    depositClaimedAt: timestamp({ mode: "string" }),
    depositVerifiedAt: timestamp({ mode: "string" }),
    depositMethod: mysqlEnum(["stripe", "paypal", "bank_transfer", "cash"]),
    depositProof: text(), // Screenshot URL for bank transfers
    stripeCheckoutSessionId: varchar({ length: 255 }), // Stripe Checkout Session ID for deposit payments

    // Timestamps
    lastContactedAt: timestamp({ mode: "string" }),
    lastActivityAt: timestamp({ mode: "string" }),
    convertedAt: timestamp({ mode: "string" }), // When became a booked appointment
    lostAt: timestamp({ mode: "string" }),
    lostReason: varchar({ length: 255 }),

    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
    // lane b3-public (server/migrations/20261219-public-openings.sql): the opening a public requester
    // picked, UTC. A preferred time only: it holds nothing and books nothing.
    requestedStartsAt: datetime({ mode: "string" }),
    // end lane b3-public
  },
  table => [
    index("idx_artist_status").on(table.artistId, table.status),
    index("idx_artist_priority").on(table.artistId, table.priorityScore),
    index("idx_client_email").on(table.clientEmail),
    index("idx_created").on(table.createdAt),
  ]
);

/**
 * Funnel Sessions
 * Tracks each visitor's progress through the funnel
 * Used for analytics and abandoned funnel recovery
 */
export const funnelSessions = mysqlTable(
  "funnel_sessions",
  {
    id: varchar({ length: 64 }).primaryKey(), // UUID
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),

    // Session tracking
    visitorFingerprint: varchar({ length: 255 }), // For anonymous tracking
    ipAddress: varchar({ length: 45 }),
    userAgent: text(),
    referrer: text(),

    // Funnel progress
    currentStep: varchar({ length: 50 }).default("intent"),
    completedSteps: text().default("[]"), // JSON array of completed step names
    stepData: text().default("{}"), // JSON object with data from each step

    // Completion status
    completed: tinyint().default(0),
    leadId: int().references(() => leads.id, { onDelete: "set null" }),

    // Timing
    startedAt: timestamp({ mode: "string" }).default(sql`(now())`),
    lastActivityAt: timestamp({ mode: "string" }).default(sql`(now())`),
    completedAt: timestamp({ mode: "string" }),

    // Abandonment tracking
    abandoned: tinyint().default(0),
    abandonedAt: timestamp({ mode: "string" }),
    abandonedStep: varchar({ length: 50 }),
    recoveryEmailSent: tinyint().default(0),

    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    index("idx_artist_session").on(table.artistId),
    index("idx_abandoned").on(table.abandoned, table.recoveryEmailSent),
  ]
);

/**
 * Lead Activity Log
 * Tracks all activity on a lead for timeline display
 */
export const leadActivityLog = mysqlTable(
  "lead_activity_log",
  {
    id: int().primaryKey().autoincrement(),
    leadId: int()
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),

    activityType: mysqlEnum([
      "created",
      "viewed",
      "status_changed",
      "contacted",
      "message_sent",
      "message_received",
      "proposal_sent",
      "proposal_accepted",
      "proposal_declined",
      "deposit_requested",
      "deposit_claimed",
      "deposit_verified",
      "appointment_scheduled",
      "appointment_confirmed",
      "appointment_completed",
      "note_added",
      "tag_added",
      "tag_removed",
      "marked_lost",
      "archived",
    ]).notNull(),

    // Activity details
    description: text(),
    metadata: text(), // JSON object with additional data

    // Who performed the action
    performedBy: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "set null",
    }),
    performedByType: mysqlEnum(["artist", "client", "system"]).default(
      "system"
    ),

    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [index("idx_lead_activity").on(table.leadId, table.createdAt)]
);

// Type exports for funnel tables
export type InsertArtistPublicProfile = InferInsertModel<
  typeof artistPublicProfile
>;
export type SelectArtistPublicProfile = InferSelectModel<
  typeof artistPublicProfile
>;
export type InsertLead = InferInsertModel<typeof leads>;
export type SelectLead = InferSelectModel<typeof leads>;
export type InsertFunnelSession = InferInsertModel<typeof funnelSessions>;
export type SelectFunnelSession = InferSelectModel<typeof funnelSessions>;
export type InsertLeadActivityLog = InferInsertModel<typeof leadActivityLog>;
export type SelectLeadActivityLog = InferSelectModel<typeof leadActivityLog>;

// Relations for funnel tables
export const artistPublicProfileRelations = relations(
  artistPublicProfile,
  ({ one }) => ({
    artist: one(users, {
      fields: [artistPublicProfile.artistId],
      references: [users.id],
    }),
  })
);

export const leadsRelations = relations(leads, ({ one, many }) => ({
  artist: one(users, {
    fields: [leads.artistId],
    references: [users.id],
    relationName: "artist_leads",
  }),
  client: one(users, {
    fields: [leads.clientId],
    references: [users.id],
    relationName: "client_leads",
  }),
  conversation: one(conversations, {
    fields: [leads.conversationId],
    references: [conversations.id],
  }),
  consultation: one(consultations, {
    fields: [leads.consultationId],
    references: [consultations.id],
  }),
  appointment: one(appointments, {
    fields: [leads.appointmentId],
    references: [appointments.id],
  }),
  activityLog: many(leadActivityLog),
}));

export const funnelSessionsRelations = relations(funnelSessions, ({ one }) => ({
  artist: one(users, {
    fields: [funnelSessions.artistId],
    references: [users.id],
  }),
  lead: one(leads, {
    fields: [funnelSessions.leadId],
    references: [leads.id],
  }),
}));

export const leadActivityLogRelations = relations(
  leadActivityLog,
  ({ one }) => ({
    lead: one(leads, {
      fields: [leadActivityLog.leadId],
      references: [leads.id],
    }),
    performer: one(users, {
      fields: [leadActivityLog.performedBy],
      references: [users.id],
    }),
  })
);

// ==========================================
// PROMOTIONS SYSTEM TABLES
// ==========================================

/**
 * Promotion Templates
 * Artist-created templates for vouchers, discounts, and credits
 */
export const promotionTemplates = mysqlTable(
  "promotion_templates",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),

    // Template type
    type: mysqlEnum(["voucher", "discount", "credit"]).notNull(),

    // Display info
    name: varchar({ length: 255 }).notNull(),
    description: text(),

    // Value configuration
    valueType: mysqlEnum(["fixed", "percentage"]).default("fixed").notNull(),
    value: int().notNull(), // Amount in cents for fixed, percentage for percentage type

    // Design customization
    templateDesign: varchar({ length: 50 }).default("classic").notNull(), // References SSOT template registry
    primaryColor: varchar({ length: 50 }), // Color key from palette
    gradientFrom: varchar({ length: 50 }), // Gradient start color key
    gradientTo: varchar({ length: 50 }), // Gradient end color key
    customText: varchar({ length: 100 }), // Custom text overlay
    fontFamily: varchar({ length: 50 }), // Custom font style
    logoUrl: text(), // S3 URL for custom logo
    backgroundImageUrl: text(), // S3 URL for background image
    backgroundScale: decimal({ precision: 3, scale: 2 }).default("1.00"), // Scale factor for background image
    backgroundPositionX: int().default(50), // X position percentage (0-100)
    backgroundPositionY: int().default(50), // Y position percentage (0-100)

    // Status
    isActive: tinyint().default(1),

    // Advanced Logic
    validityDuration: int(), // Days until expiry (null = no expiry)
    autoApplyTrigger: mysqlEnum(["none", "new_client", "birthday"])
      .default("none")
      .notNull(),

    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [index("idx_artist_templates").on(table.artistId, table.type)]
);

/**
 * Issued Promotions
 * Individual promotions issued to clients (instances of templates)
 */
export const issuedPromotions = mysqlTable(
  "issued_promotions",
  {
    id: int().primaryKey().autoincrement(),
    templateId: int()
      .notNull()
      .references(() => promotionTemplates.id, { onDelete: "cascade" }),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "set null",
    }), // Null for auto-apply promotions

    // Unique code for redemption
    code: varchar({ length: 32 }).notNull(),

    // Value at time of issue (snapshot from template)
    type: mysqlEnum(["voucher", "discount", "credit"]).notNull(),
    valueType: mysqlEnum(["fixed", "percentage"]).default("fixed").notNull(),
    originalValue: int().notNull(), // Original value when issued
    remainingValue: int().notNull(), // Remaining value (for partial redemptions)

    // Auto-apply settings
    isAutoApply: tinyint().default(0),
    autoApplyStartDate: datetime({ mode: "string" }),
    autoApplyEndDate: datetime({ mode: "string" }),

    // Status
    status: mysqlEnum([
      "active",
      "partially_used",
      "fully_used",
      "expired",
      "revoked",
    ])
      .default("active")
      .notNull(),

    // Redemption tracking
    redeemedAt: timestamp({ mode: "string" }),
    redeemedOnAppointmentId: int().references(() => appointments.id, {
      onDelete: "set null",
    }),

    // Validity
    expiresAt: datetime({ mode: "string" }),

    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    unique("issued_promotions_code").on(table.code),
    index("idx_client_promotions").on(table.clientId, table.status),
    index("idx_artist_promotions").on(table.artistId, table.status),
    index("idx_auto_apply").on(
      table.isAutoApply,
      table.autoApplyStartDate,
      table.autoApplyEndDate
    ),
    index("idx_templateId").on(table.templateId),
  ]
);

/**
 * Promotion Redemptions
 * Track partial or full redemptions of promotions
 */
export const promotionRedemptions = mysqlTable(
  "promotion_redemptions",
  {
    id: int().primaryKey().autoincrement(),
    promotionId: int()
      .notNull()
      .references(() => issuedPromotions.id, { onDelete: "cascade" }),
    appointmentId: int()
      .notNull()
      .references(() => appointments.id, { onDelete: "cascade" }),

    // Amount redeemed in this transaction
    amountRedeemed: int().notNull(), // In cents

    // Original booking amount before discount
    originalAmount: int().notNull(),
    // Final amount after discount
    finalAmount: int().notNull(),

    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    index("idx_promotion_redemptions").on(table.promotionId),
    index("idx_appointment_redemptions").on(table.appointmentId),
  ]
);

// Type exports for promotion tables
export type InsertPromotionTemplate = InferInsertModel<
  typeof promotionTemplates
>;
export type SelectPromotionTemplate = InferSelectModel<
  typeof promotionTemplates
>;
export type InsertIssuedPromotion = InferInsertModel<typeof issuedPromotions>;
export type SelectIssuedPromotion = InferSelectModel<typeof issuedPromotions>;
export type InsertPromotionRedemption = InferInsertModel<
  typeof promotionRedemptions
>;
export type SelectPromotionRedemption = InferSelectModel<
  typeof promotionRedemptions
>;
export type InsertPushSubscription = InferInsertModel<typeof pushSubscriptions>;
export type InsertPaymentMethodSettings = InferInsertModel<
  typeof paymentMethodSettings
>;
export type InsertConsentForm = InferInsertModel<typeof consentForms>;

export type SelectPushSubscription = InferSelectModel<typeof pushSubscriptions>;

// Relations for promotion tables
export const promotionTemplatesRelations = relations(
  promotionTemplates,
  ({ one, many }) => ({
    artist: one(users, {
      fields: [promotionTemplates.artistId],
      references: [users.id],
    }),
    issuedPromotions: many(issuedPromotions),
  })
);

export const issuedPromotionsRelations = relations(
  issuedPromotions,
  ({ one, many }) => ({
    template: one(promotionTemplates, {
      fields: [issuedPromotions.templateId],
      references: [promotionTemplates.id],
    }),
    artist: one(users, {
      fields: [issuedPromotions.artistId],
      references: [users.id],
    }),
    client: one(users, {
      fields: [issuedPromotions.clientId],
      references: [users.id],
    }),
    redemptions: many(promotionRedemptions),
  })
);

export const promotionRedemptionsRelations = relations(
  promotionRedemptions,
  ({ one }) => ({
    promotion: one(issuedPromotions, {
      fields: [promotionRedemptions.promotionId],
      references: [issuedPromotions.id],
    }),
    appointment: one(appointments, {
      fields: [promotionRedemptions.appointmentId],
      references: [appointments.id],
    }),
  })
);

export const pushSubscriptions = mysqlTable(
  "push_subscriptions",
  {
    id: int().primaryKey().autoincrement(),
    userId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: varchar({ length: 500 }).notNull(),
    keys: text("keys").notNull(), // JSON { p256dh, auth }
    userAgent: varchar({ length: 255 }),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [index("user_id_idx").on(table.userId)]
);

export const paymentMethodSettings = mysqlTable(
  "payment_method_settings",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    stripeEnabled: tinyint().default(0),
    paypalEnabled: tinyint().default(0),
    bankEnabled: tinyint().default(0),
    cashEnabled: tinyint().default(1),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [index("pms_artist_idx").on(table.artistId)]
);

export const consentForms = mysqlTable(
  "consent_forms",
  {
    id: int().primaryKey().autoincrement(),
    appointmentId: int().references(() => appointments.id, {
      onDelete: "set null",
    }),
    clientId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    formType: mysqlEnum("form_type", [
      "procedure_consent",
      "medical_release",
      "form_9",
    ]).notNull(),
    title: varchar({ length: 255 }).notNull(),
    content: text(),
    signature: longtext(), // Base64 signature
    signedAt: datetime({ mode: "string" }),
    formData: text(), // JSON blob
    status: mysqlEnum("consent_status", ["pending", "signed"])
      .default("pending")
      .notNull(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    index("cf_client_idx").on(table.clientId),
    index("cf_artist_idx").on(table.artistId),
    index("cf_appointment_idx").on(table.appointmentId),
  ]
);

export const procedureLogs = mysqlTable(
  "procedure_logs",
  {
    id: int().primaryKey().autoincrement(),
    appointmentId: int().notNull(),
    artistId: varchar({ length: 64 }).notNull(),
    clientId: varchar({ length: 64 }).notNull(),
    date: datetime({ mode: "string" }).notNull(),
    clientName: varchar({ length: 255 }).notNull(),
    clientDob: datetime({ mode: "string" }),
    artistLicenceNumber: varchar({ length: 100 }).notNull(),
    amountPaid: int().notNull(), // stored in cents
    paymentMethod: varchar({ length: 50 }).notNull(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    index("pl_artist_idx").on(table.artistId),
    index("pl_client_idx").on(table.clientId),
    index("pl_appointment_idx").on(table.appointmentId),
  ]
);

export type InsertProcedureLog = InferInsertModel<typeof procedureLogs>;
export type SelectProcedureLog = InferSelectModel<typeof procedureLogs>;

export const systemLogs = mysqlTable(
  "system_logs",
  {
    id: int().primaryKey().autoincrement(),
    level: mysqlEnum("level", ["debug", "info", "warn", "error"])
      .default("info")
      .notNull(),
    category: varchar({ length: 100 }).notNull(), // e.g., 'auth', 'trpc', 'mutation', 'client'
    message: text().notNull(),
    metadata: text(), // JSON blob
    userId: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "set null",
    }),
    ipAddress: varchar({ length: 45 }),
    userAgent: text(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    index("sl_level_idx").on(table.level),
    index("sl_category_idx").on(table.category),
    index("sl_user_idx").on(table.userId),
  ]
);

export type InsertSystemLog = InferInsertModel<typeof systemLogs>;
export type SelectSystemLog = InferSelectModel<typeof systemLogs>;

// ─── Payment Ledger (§12) ─────────────────────────────────────
// Source of truth for all financial reporting.
// Every financial event writes a ledger entry.
export const paymentLedger = mysqlTable(
  "payment_ledger",
  {
    id: int().primaryKey().autoincrement(),
    bookingId: int().references(() => appointments.id, {
      onDelete: "set null",
    }),
    artistId: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "cascade",
    }),
    clientId: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "set null",
    }),
    transactionType: mysqlEnum("ledger_transaction_type", [
      "deposit",
      "balance",
      "refund",
      "dispute",
      "payout",
      "store_order",
      "voucher_sale",
    ]).notNull(),
    amountCents: int().notNull(),
    platformFeeCents: int().notNull().default(0),
    artistFeeCents: int().notNull().default(0),
    processingCostEstimateCents: int().default(0), // Internal margin tracking
    stripePaymentId: varchar({ length: 255 }), // pi_xxx, re_xxx, po_xxx
    stripeConnectAccountId: varchar({ length: 255 }),
    payoutStatus: mysqlEnum("ledger_payout_status", [
      "pending",
      "scheduled",
      "processing",
      "paid",
      "held",
    ]).default("pending"),
    tier: mysqlEnum("ledger_tier", ["free", "pro", "top"]).default("free"),
    paymentMethod: varchar({ length: 30 }), // "card", "afterpay_clearpay", "zip"
    metadata: text(), // JSON for extra context
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    // lane b4-payout-dates (server/migrations/20261219-ledger-payout-link.sql): the Stripe payout
    // this card payment went out in, set only on an exact PaymentIntent match (payoutReconcile.ts).
    // arrival is Stripe's arrival_date (midnight UTC of the bank date); paidAt is when Tattoi learnt
    // Stripe paid it. All three are cleared when the payout fails or is cancelled. payoutStatus is
    // not used for this: accountDeletion treats scheduled/processing as money still in flight.
    stripePayoutId: varchar({ length: 255 }),
    payoutArrivalDate: datetime({ mode: "string" }),
    payoutPaidAt: datetime({ mode: "string" }),
    // end lane b4-payout-dates
  },
  table => [
    index("ledger_booking_idx").on(table.bookingId),
    index("ledger_artist_idx").on(table.artistId),
    index("ledger_type_idx").on(table.transactionType),
    index("ledger_stripe_idx").on(table.stripePaymentId),
    // lane b1-money-reports (server/migrations/20261219-ledger-history-index.sql): payment history
    // pages an artist's rows newest first by (createdAt, id)
    index("ledger_artist_created_idx").on(
      table.artistId,
      table.createdAt,
      table.id
    ),
    // end lane b1-money-reports
    // lane b4-payout-dates (server/migrations/20261219-ledger-payout-link.sql): clears a failed
    // payout's links
    index("ledger_payout_idx").on(table.stripePayoutId),
    // end lane b4-payout-dates
  ]
);

export type InsertPaymentLedger = InferInsertModel<typeof paymentLedger>;
export type SelectPaymentLedger = InferSelectModel<typeof paymentLedger>;

// lane b5-per-sitting-refund (server/migrations/20261219-refund-targets.sql): the sitting a cancel's
// refund is for. Written in the cancel's transaction before Stripe is asked (keyed like the refund), so
// charge.refunded lands the refund on that sitting only; appliedCents is how much of amountCents (the
// sitting's deposit share, before the booking fee) the reconciler has put on it.
export const refundTargets = mysqlTable(
  "refund_targets",
  {
    id: int().autoincrement().notNull().primaryKey(),
    chargeId: varchar({ length: 255 }).notNull(),
    idempotencyKey: varchar({ length: 255 }).notNull(),
    stripeRefundId: varchar({ length: 255 }),
    appointmentId: int().notNull(),
    amountCents: int().notNull(),
    appliedCents: int().notNull().default(0),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  t => [
    unique("refund_target_key").on(t.idempotencyKey),
    index("refund_target_charge").on(t.chargeId),
  ]
);
export type SelectRefundTarget = InferSelectModel<typeof refundTargets>;
// end lane b5-per-sitting-refund

// ─── Payment Requests ─────────────────────────────────────
// Artist-initiated charge requests. Client pays via Stripe Checkout.
// Status lifecycle: pending → paid | expired | cancelled
export const paymentRequests = mysqlTable(
  "payment_requests",
  {
    id: int().primaryKey().autoincrement(),
    appointmentId: int()
      .notNull()
      .references(() => appointments.id, { onDelete: "cascade" }),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    amountCents: int().notNull(),
    status: mysqlEnum(["pending", "paid", "expired", "cancelled"])
      .default("pending")
      .notNull(),
    token: varchar({ length: 255 }).notNull(),
    stripeCheckoutSessionId: varchar({ length: 255 }),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    expiresAt: timestamp({ mode: "string" }),
    paidAt: timestamp({ mode: "string" }),
    // lane b2-pay-links-resend (server/migrations/20261219-payment-request-tracking.sql): when the
    // client first opened the current link (shown to the artist only), when it was last sent, and
    // how many times it has been sent; Send again rotates the token and resets seenAt
    seenAt: timestamp({ mode: "string" }),
    lastSentAt: timestamp({ mode: "string" }),
    sendCount: int().notNull().default(1),
    // end lane b2-pay-links-resend
  },
  table => [
    index("pr_appointment_idx").on(table.appointmentId),
    index("pr_artist_idx").on(table.artistId),
    index("pr_client_idx").on(table.clientId),
    index("pr_token_idx").on(table.token),
    index("pr_status_idx").on(table.status),
    // lane b1-pay-links-close (server/migrations/20261219-payment-request-expiry-index.sql): finds
    // pending links past their expiry for the hourly close
    index("pr_status_expires_idx").on(table.status, table.expiresAt),
    // end lane b1-pay-links-close
  ]
);

export type InsertPaymentRequest = InferInsertModel<typeof paymentRequests>;
export type SelectPaymentRequest = InferSelectModel<typeof paymentRequests>;

// ── Error Monitoring ──
export const errorLog = mysqlTable("error_log", {
  id: int().autoincrement().primaryKey(),
  createdAt: timestamp().notNull().defaultNow(),
  message: varchar({ length: 2000 }).notNull(),
  stack: text(),
  componentStack: text(),
  boundary: varchar({ length: 100 }),
  url: varchar({ length: 500 }),
  userId: int(),
  userRole: varchar({ length: 50 }),
  userAgent: varchar({ length: 500 }),
  appVersion: varchar({ length: 50 }),
  metadata: text(),
  resolved: tinyint().notNull().default(0),
});

export type InsertErrorLog = InferInsertModel<typeof errorLog>;
export type SelectErrorLog = InferSelectModel<typeof errorLog>;

// ── Storefront & E-Commerce ──
export const products = mysqlTable(
  "products",
  {
    externalId: varchar({ length: 255 }),
    id: int().autoincrement().primaryKey(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ownerType: mysqlEnum(["artist", "merchant"]).default("artist").notNull(),
    title: varchar({ length: 255 }).notNull(),
    // Shopify's product type for imported products. Null: not checked yet; "": the store gives none.
    category: varchar({ length: 255 }),
    description: text().notNull(),
    priceCents: int().notNull(),
    hasVariants: tinyint().default(0).notNull(),
    basePriceCents: int(),
    inventoryCount: int().default(0).notNull(),
    fulfillmentType: mysqlEnum(["pickup", "delivery", "both", "digital"])
      .default("pickup")
      .notNull(),
    shippingCents: int().default(0).notNull(),
    imageUrl: text(),
    isActive: tinyint().default(1).notNull(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp().notNull().defaultNow(),
  },
  table => [
    unique("products_external_unique").on(table.artistId, table.externalId),
  ]
);

export const seminars = mysqlTable("seminars", {
  id: int().autoincrement().primaryKey(),
  artistId: varchar({ length: 64 })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  title: varchar({ length: 255 }).notNull(),
  description: text().notNull(),
  type: mysqlEnum(["in_person", "virtual"]).default("in_person").notNull(),
  date: datetime().notNull(),
  locationUrl: text(), // physical address or zoom link
  capacity: int().notNull(),
  priceCents: int().notNull(),
  ticketsSold: int().default(0).notNull(),
  isActive: tinyint().default(1).notNull(),
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const orders = mysqlTable("orders", {
  id: int().autoincrement().primaryKey(),
  artistId: varchar({ length: 64 })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  clientId: varchar({ length: 64 }).references(() => users.id, {
    onDelete: "set null",
  }),
  currency: varchar({ length: 3 }).notNull().default("aud"),
  totalAmountCents: int().notNull(),
  platformFeeCents: int().notNull(),
  artistFeeCents: int().notNull(),
  status: mysqlEnum(["pending", "paid", "fulfilled", "cancelled"])
    .default("pending")
    .notNull(),
  fulfillmentMethod: mysqlEnum(["pickup", "delivery", "digital"])
    .default("pickup")
    .notNull(),
  shippingAddress: text(), // JSON storing the Stripe shipping address
  shippingCostCents: int().default(0).notNull(),
  buyerName: varchar({ length: 255 }),
  buyerEmail: varchar({ length: 255 }),
  buyerPhone: varchar({ length: 255 }),
  stripeCheckoutSessionId: varchar({ length: 255 }),
  stripePaymentIntentId: varchar({ length: 255 }),
  trackingNumber: varchar({ length: 255 }),
  carrier: varchar({ length: 100 }),
  dispatchedAt: timestamp(),
  xeroInvoiceId: varchar({ length: 100 }),
  shopifyOrderId: varchar({ length: 100 }),
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const orderItems = mysqlTable("orderItems", {
  id: int().autoincrement().primaryKey(),
  orderId: int()
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  productName: varchar({ length: 500 }),
  productId: int().references(() => products.id, { onDelete: "set null" }),
  variantId: int(), // Added below when productVariants is defined, or just int() without foreign key constraint here to avoid circular dep if placed above.
  seminarId: int().references(() => seminars.id, { onDelete: "set null" }),
  quantity: int().notNull().default(1),
  priceAtPurchaseCents: int().notNull(),
});

export const productsRelations = relations(products, ({ many }) => ({
  orderItems: many(orderItems),
  variants: many(productVariants),
}));

export const seminarsRelations = relations(seminars, ({ many }) => ({
  orderItems: many(orderItems),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  artist: one(users, {
    fields: [orders.artistId],
    references: [users.id],
    relationName: "artistOrders",
  }),
  client: one(users, {
    fields: [orders.clientId],
    references: [users.id],
    relationName: "clientOrders",
  }),
  items: many(orderItems),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, {
    fields: [orderItems.orderId],
    references: [orders.id],
  }),
  product: one(products, {
    fields: [orderItems.productId],
    references: [products.id],
  }),
  seminar: one(seminars, {
    fields: [orderItems.seminarId],
    references: [seminars.id],
  }),
}));

export const productVariants = mysqlTable(
  "productVariants",
  {
    externalId: varchar({ length: 255 }),
    id: int().autoincrement().primaryKey(),
    productId: int()
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    name: varchar({ length: 255 }).notNull(),
    priceCents: int().notNull(),
    inventoryCount: int().default(0).notNull(),
    sku: varchar({ length: 100 }),
    imageUrl: text(),
    sortOrder: int().default(0),
    createdAt: timestamp().notNull().defaultNow(),
  },
  table => [
    unique("productVariants_external_unique").on(
      table.productId,
      table.externalId
    ),
  ]
);

export const productVariantsRelations = relations(
  productVariants,
  ({ one }) => ({
    product: one(products, {
      fields: [productVariants.productId],
      references: [products.id],
    }),
  })
);

export const suppliers = mysqlTable("suppliers", {
  isActive: tinyint().notNull().default(1),
  id: int().autoincrement().primaryKey(),
  name: varchar({ length: 255 }).notNull(),
  websiteUrl: text(),
  logoUrl: text(),
  contactEmail: varchar({ length: 255 }),
  claimed: tinyint().default(0).notNull(),
  merchantId: int(), // Added as an int to avoid circular dependencies
  currency: varchar({ length: 3 }).default("AUD"), // Store's base currency from Shopify
  createdAt: timestamp().notNull().defaultNow(),
});

export const supplierProducts = mysqlTable("supplierProducts", {
  id: int().autoincrement().primaryKey(),
  supplierId: int()
    .notNull()
    .references(() => suppliers.id, { onDelete: "cascade" }),
  title: varchar({ length: 255 }).notNull(),
  description: text(),
  priceCents: int(),
  imageUrl: text(),
  shopifyProductId: varchar({ length: 255 }),
  category: varchar({ length: 255 }),
  createdAt: timestamp().notNull().defaultNow(),
});

export const supplierProductVariants = mysqlTable("supplierProductVariants", {
  id: int().autoincrement().primaryKey(),
  supplierProductId: int()
    .notNull()
    .references(() => supplierProducts.id, { onDelete: "cascade" }),
  title: varchar({ length: 255 }).notNull(),
  priceCents: int().notNull(),
  sku: varchar({ length: 100 }),
  inventoryCount: int().default(0).notNull(),
  shopifyVariantId: varchar({ length: 255 }),
  // lane b8-supplies-checkout (server/migrations/20261222-supplier-checkout.sql): 1 when the catalogue
  // import gave an exact inventory_quantity; 0 means inventoryCount is availability only (in stock or not).
  stockExact: tinyint().notNull().default(0),
  // end lane b8-supplies-checkout
});

export const suppliersRelations = relations(suppliers, ({ many }) => ({
  products: many(supplierProducts),
}));

export const supplierProductsRelations = relations(
  supplierProducts,
  ({ one, many }) => ({
    supplier: one(suppliers, {
      fields: [supplierProducts.supplierId],
      references: [suppliers.id],
    }),
    variants: many(supplierProductVariants),
  })
);

export const supplierProductVariantsRelations = relations(
  supplierProductVariants,
  ({ one }) => ({
    product: one(supplierProducts, {
      fields: [supplierProductVariants.supplierProductId],
      references: [supplierProducts.id],
    }),
  })
);

export type InsertProductVariant = InferInsertModel<typeof productVariants>;
export type SelectProductVariant = InferSelectModel<typeof productVariants>;
export type InsertSupplier = InferInsertModel<typeof suppliers>;
export type SelectSupplier = InferSelectModel<typeof suppliers>;
export type InsertSupplierProduct = InferInsertModel<typeof supplierProducts>;
export type SelectSupplierProduct = InferSelectModel<typeof supplierProducts>;
export type InsertSupplierProductVariant = InferInsertModel<
  typeof supplierProductVariants
>;
export type SelectSupplierProductVariant = InferSelectModel<
  typeof supplierProductVariants
>;

export type InsertProduct = InferInsertModel<typeof products>;
export type SelectProduct = InferSelectModel<typeof products>;
export type InsertSeminar = InferInsertModel<typeof seminars>;
export type SelectSeminar = InferSelectModel<typeof seminars>;
export type InsertOrder = InferInsertModel<typeof orders>;
export type SelectOrder = InferSelectModel<typeof orders>;
export type InsertOrderItem = InferInsertModel<typeof orderItems>;
export type SelectOrderItem = InferSelectModel<typeof orderItems>;

// ── Merchant Ecosystem ──

export const merchants = mysqlTable("merchants", {
  id: int().autoincrement().primaryKey(),
  userId: varchar({ length: 64 })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  businessName: varchar({ length: 255 }).notNull(),
  country: varchar({ length: 2 }).default("AU").notNull(),
  abn: varchar({ length: 20 }),
  nzbn: varchar({ length: 20 }),
  contactName: varchar({ length: 255 }),
  phone: varchar({ length: 50 }),
  address: text(),
  integrationType: mysqlEnum(["shopify", "native"]).default("native"),
  shopifyDomain: varchar({ length: 255 }),
  shopifyToken: text(),
  shopifyShopId: varchar({ length: 100 }),
  stripeAccountId: varchar({ length: 100 }),
  xeroTenantId: varchar({ length: 100 }),
  xeroAccessToken: text(),
  xeroRefreshToken: text(),
  xeroTokenExpiry: timestamp(),
  lowStockThreshold: int().default(5).notNull(),
  myobAccessToken: text(),
  shippitApiKey: varchar({ length: 255 }),
  status: mysqlEnum(["pending", "active", "suspended"]).default("pending"),
  verified: tinyint().default(0),
  claimed: tinyint().default(0),
  createdAt: timestamp().notNull().defaultNow(),
});

export const productImages = mysqlTable("productImages", {
  id: int().autoincrement().primaryKey(),
  productId: int()
    .notNull()
    .references(() => products.id, { onDelete: "cascade" }),
  imageUrl: text().notNull(),
  sortOrder: int().default(0),
  isPrimary: tinyint().default(0),
  createdAt: timestamp().notNull().defaultNow(),
});

export const purchaseOrders = mysqlTable("purchaseOrders", {
  id: int().autoincrement().primaryKey(),
  merchantId: int()
    .notNull()
    .references(() => merchants.id, { onDelete: "cascade" }),
  poNumber: varchar({ length: 50 }).notNull(),
  supplierName: varchar({ length: 255 }).notNull(),
  supplierEmail: varchar({ length: 255 }),
  poDate: datetime().notNull(),
  expectedDelivery: datetime(),
  status: mysqlEnum([
    "draft",
    "sent",
    "confirmed",
    "partially_received",
    "received",
    "cancelled",
  ]).default("draft"),
  notes: text(),
  totalValueCents: int(),
  xeroBillId: varchar({ length: 100 }),
  createdAt: timestamp().notNull().defaultNow(),
});

export const purchaseOrderItems = mysqlTable("purchaseOrderItems", {
  id: int().autoincrement().primaryKey(),
  poId: int()
    .notNull()
    .references(() => purchaseOrders.id, { onDelete: "cascade" }),
  productName: varchar({ length: 255 }).notNull(),
  sku: varchar({ length: 100 }),
  quantityOrdered: int().notNull(),
  quantityReceived: int().default(0),
  unitCostCents: int().notNull(),
  lineTotalCents: int().notNull(),
});

export const stockAdjustments = mysqlTable("stockAdjustments", {
  id: int().autoincrement().primaryKey(),
  productId: int()
    .notNull()
    .references(() => products.id, { onDelete: "cascade" }),
  variantId: int().references(() => productVariants.id, {
    onDelete: "set null",
  }),
  adjustment: int().notNull(),
  reason: varchar({ length: 255 }),
  referenceType: mysqlEnum(["sale", "po_receive", "manual", "correction"]),
  referenceId: int(),
  adjustedBy: varchar({ length: 100 }),
  createdAt: timestamp().notNull().defaultNow(),
});

export const merchantAccountingLog = mysqlTable("merchantAccountingLog", {
  id: int().autoincrement().primaryKey(),
  merchantId: int()
    .notNull()
    .references(() => merchants.id, { onDelete: "cascade" }),
  orderId: int().references(() => orders.id, { onDelete: "set null" }),
  poId: int().references(() => purchaseOrders.id, { onDelete: "set null" }),
  xeroInvoiceId: varchar({ length: 100 }),
  xeroBillId: varchar({ length: 100 }),
  status: mysqlEnum(["success", "failed", "pending"]),
  errorMessage: text(),
  createdAt: timestamp().notNull().defaultNow(),
});

export type Merchant = InferSelectModel<typeof merchants>;
export type ProductVariant = InferSelectModel<typeof productVariants>;
export type ProductImage = InferSelectModel<typeof productImages>;
export type PurchaseOrder = InferSelectModel<typeof purchaseOrders>;
export type PurchaseOrderItem = InferSelectModel<typeof purchaseOrderItems>;
export type StockAdjustment = InferSelectModel<typeof stockAdjustments>;
export type MerchantAccountingLog = InferSelectModel<
  typeof merchantAccountingLog
>;

// ── Client Favourites ──

export const favouriteArtists = mysqlTable(
  "favourite_artists",
  {
    id: int().primaryKey().autoincrement(),
    clientId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [unique("fav_client_artist").on(table.clientId, table.artistId)]
);

export type InsertFavouriteArtist = InferInsertModel<typeof favouriteArtists>;
export type SelectFavouriteArtist = InferSelectModel<typeof favouriteArtists>;

// ── Message Tagging & Design Briefs ──

export const messageTags = mysqlTable(
  "message_tags",
  {
    id: int().primaryKey().autoincrement(),
    messageId: int("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    conversationId: int("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    artistId: varchar("artist_id", { length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tag: varchar({ length: 30 }).notNull().default("design"),
    createdAt: timestamp("created_at", { mode: "string" }).defaultNow(),
  },
  table => [
    index("idx_conv_artist").on(table.conversationId, table.artistId),
    index("idx_message").on(table.messageId),
  ]
);

export const designBriefs = mysqlTable(
  "design_briefs",
  {
    id: int().primaryKey().autoincrement(),
    conversationId: int("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    artistId: varchar("artist_id", { length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    briefText: text("brief_text").notNull(),
    messageCount: int("message_count").notNull(),
    lastTaggedAt: timestamp("last_tagged_at", { mode: "string" }),
    generatedAt: timestamp("generated_at", { mode: "string" }).defaultNow(),
    conversationSummary: text("conversation_summary"),
    summaryGeneratedAt: timestamp("summary_generated_at", { mode: "string" }),
  },
  table => [
    index("idx_brief_conv_artist").on(table.conversationId, table.artistId),
  ]
);

export const messageTagsRelations = relations(messageTags, ({ one }) => ({
  message: one(messages, {
    fields: [messageTags.messageId],
    references: [messages.id],
  }),
  conversation: one(conversations, {
    fields: [messageTags.conversationId],
    references: [conversations.id],
  }),
  artist: one(users, {
    fields: [messageTags.artistId],
    references: [users.id],
  }),
}));

export const designBriefsRelations = relations(designBriefs, ({ one }) => ({
  conversation: one(conversations, {
    fields: [designBriefs.conversationId],
    references: [conversations.id],
  }),
  artist: one(users, {
    fields: [designBriefs.artistId],
    references: [users.id],
  }),
}));

export type InsertMessageTag = InferInsertModel<typeof messageTags>;
export type SelectMessageTag = InferSelectModel<typeof messageTags>;
export type InsertDesignBrief = InferInsertModel<typeof designBriefs>;
export type SelectDesignBrief = InferSelectModel<typeof designBriefs>;

// ══════════════════════════════════════════════
// INSTAGRAM PORTFOLIO IMPORT
// ══════════════════════════════════════════════

export const instagramImports = mysqlTable(
  "instagram_imports",
  {
    id: int().primaryKey().autoincrement(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    instagramUsername: varchar({ length: 100 }).notNull(),
    status: varchar({ length: 20 }).default("in_progress"), // "in_progress" | "completed" | "failed"
    totalDiscovered: int().default(0),
    totalProcessed: int().default(0),
    totalAdded: int().default(0),
    totalSkipped: int().default(0),
    totalFailed: int().default(0),
    lastSyncCursor: text(),
    errorMessage: text(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    updatedAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export const portfolioClassifications = mysqlTable(
  "portfolio_classifications",
  {
    id: int().primaryKey().autoincrement(),
    portfolioItemId: int()
      .notNull()
      .references(() => portfolios.id, { onDelete: "cascade" }),
    category: varchar({ length: 30 }).notNull(), // "style" | "subject" | "placement" | "state" | "mediaType"
    value: varchar({ length: 100 }).notNull(), // e.g. "realism", "forearm", "lion"
    confidence: decimal({ precision: 3, scale: 2 }), // AI confidence 0.00–1.00
    source: varchar({ length: 20 }).default("ai"), // "ai" | "artist"
    status: varchar({ length: 20 }).default("suggested"), // "suggested" | "accepted" | "rejected"
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => []
);

export const instagramImportsRelations = relations(
  instagramImports,
  ({ one, many }) => ({
    artist: one(users, {
      fields: [instagramImports.artistId],
      references: [users.id],
    }),
    portfolioItems: many(portfolios),
  })
);

export const portfolioClassificationsRelations = relations(
  portfolioClassifications,
  ({ one }) => ({
    portfolioItem: one(portfolios, {
      fields: [portfolioClassifications.portfolioItemId],
      references: [portfolios.id],
    }),
  })
);

export type InsertInstagramImport = InferInsertModel<typeof instagramImports>;
export type SelectInstagramImport = InferSelectModel<typeof instagramImports>;
export type InsertPortfolioClassification = InferInsertModel<
  typeof portfolioClassifications
>;
export type SelectPortfolioClassification = InferSelectModel<
  typeof portfolioClassifications
>;

// ── Supplier Orders ─────────────────────────────────────────
// Artist → Supplier purchases via DOTS checkout

export const supplierOrders = mysqlTable("supplierOrders", {
  id: int().autoincrement().primaryKey(),
  artistId: varchar({ length: 64 })
    .notNull()
    .references(() => users.id),
  supplierId: int()
    .notNull()
    .references(() => suppliers.id),
  subtotalCents: int().notNull(),
  platformFeeCents: int().notNull(),
  shippingCents: int().notNull().default(0),
  totalCents: int().notNull(),
  currency: varchar({ length: 3 }).notNull().default("AUD"),
  // lane b8-supplies-checkout (server/migrations/20261222-supplier-checkout.sql): 'abandoned' is a
  // checkout whose Stripe session expired or was replaced unpaid. Nothing was charged.
  status: mysqlEnum([
    "pending",
    "paid",
    "failed",
    "refunded",
    "abandoned",
  ]).default("pending"),
  // end lane b8-supplies-checkout
  stripePaymentIntentId: varchar({ length: 255 }),
  stripeCheckoutSessionId: varchar({ length: 255 }),
  shopifyDraftOrderId: varchar({ length: 255 }),
  shopifyDraftOrderName: varchar({ length: 50 }),
  shippingName: varchar({ length: 255 }),
  shippingAddress: text(),
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp().notNull().defaultNow(),
  // lane b9-supplier-fulfilment (server/migrations/20261223-supplier-fulfilment.sql): where a paid order
  // is after the hand-off. Only moves forward: with_supplier (the supplier's store has the draft or the
  // supplier was emailed), shipped (a fulfilment with tracking was read from the store), delivered (read
  // from the store, or the artist said it arrived). NULL: not handed off by Tattoi, or paid before this.
  fulfilmentStatus: mysqlEnum(["with_supplier", "shipped", "delivered"]),
  supplierNotifiedAt: datetime({ mode: "date" }),
  shopifyOrderId: varchar({ length: 255 }),
  trackingNumber: varchar({ length: 255 }),
  trackingUrl: text(),
  trackingCompany: varchar({ length: 100 }),
  shippedAt: datetime({ mode: "date" }),
  estimatedDeliveryAt: datetime({ mode: "date" }),
  deliveredAt: datetime({ mode: "date" }),
  /** When the tracking poll last read (or claimed) this order. */
  fulfilmentCheckedAt: datetime({ mode: "date" }),
  // end lane b9-supplier-fulfilment
}, table => [
  // lane b9-supplier-fulfilment: the tracking poll's scan
  index("supplier_orders_fulfilment_idx").on(table.status, table.fulfilmentStatus),
  // end lane b9-supplier-fulfilment
]);

export const supplierOrderItems = mysqlTable("supplierOrderItems", {
  id: int().autoincrement().primaryKey(),
  orderId: int()
    .notNull()
    .references(() => supplierOrders.id, { onDelete: "cascade" }),
  supplierProductId: int()
    .notNull()
    .references(() => supplierProducts.id),
  variantId: int().references(() => supplierProductVariants.id),
  productTitle: varchar({ length: 255 }).notNull(),
  variantTitle: varchar({ length: 255 }),
  quantity: int().notNull(),
  priceCents: int().notNull(),
  shopifyVariantId: varchar({ length: 255 }),
});

export const supplierOrdersRelations = relations(
  supplierOrders,
  ({ one, many }) => ({
    artist: one(users, {
      fields: [supplierOrders.artistId],
      references: [users.id],
    }),
    supplier: one(suppliers, {
      fields: [supplierOrders.supplierId],
      references: [suppliers.id],
    }),
    items: many(supplierOrderItems),
  })
);

export const supplierOrderItemsRelations = relations(
  supplierOrderItems,
  ({ one }) => ({
    order: one(supplierOrders, {
      fields: [supplierOrderItems.orderId],
      references: [supplierOrders.id],
    }),
    product: one(supplierProducts, {
      fields: [supplierOrderItems.supplierProductId],
      references: [supplierProducts.id],
    }),
  })
);

// ── Supplier Shipping Zones & Rates ─────────────────────────
// Scraped from Shopify Admin API /shipping_zones.json

export const supplierShippingZones = mysqlTable("supplierShippingZones", {
  id: int().autoincrement().primaryKey(),
  supplierId: int()
    .notNull()
    .references(() => suppliers.id, { onDelete: "cascade" }),
  name: varchar({ length: 255 }).notNull(),
  countryCodes: text().notNull(), // JSON array of country codes e.g. ["AU","NZ"]
  createdAt: timestamp().notNull().defaultNow(),
});

export const supplierShippingRates = mysqlTable("supplierShippingRates", {
  id: int().autoincrement().primaryKey(),
  zoneId: int()
    .notNull()
    .references(() => supplierShippingZones.id, { onDelete: "cascade" }),
  name: varchar({ length: 255 }).notNull(),
  priceCents: int().notNull(),
  currency: varchar({ length: 3 }).notNull().default("AUD"),
  minOrderSubtotalCents: int().default(0),
  maxOrderSubtotalCents: int(),
  rateType: mysqlEnum(["price_based", "weight_based"]).default("price_based"),
  createdAt: timestamp().notNull().defaultNow(),
});

export const supplierShippingZonesRelations = relations(
  supplierShippingZones,
  ({ one, many }) => ({
    supplier: one(suppliers, {
      fields: [supplierShippingZones.supplierId],
      references: [suppliers.id],
    }),
    rates: many(supplierShippingRates),
  })
);

export const supplierShippingRatesRelations = relations(
  supplierShippingRates,
  ({ one }) => ({
    zone: one(supplierShippingZones, {
      fields: [supplierShippingRates.zoneId],
      references: [supplierShippingZones.id],
    }),
  })
);

// ── Exchange Rate Cache ─────────────────────────────────────

export const exchangeRateCache = mysqlTable("exchangeRateCache", {
  id: int().autoincrement().primaryKey(),
  fromCurrency: varchar({ length: 3 }).notNull(),
  toCurrency: varchar({ length: 3 }).notNull(),
  rate: decimal({ precision: 12, scale: 6 }).notNull(),
  fetchedAt: timestamp().notNull().defaultNow(),
});

export type InsertSupplierOrder = InferInsertModel<typeof supplierOrders>;
export type SelectSupplierOrder = InferSelectModel<typeof supplierOrders>;
export type InsertSupplierOrderItem = InferInsertModel<
  typeof supplierOrderItems
>;
export type SelectSupplierOrderItem = InferSelectModel<
  typeof supplierOrderItems
>;

// ── Session Plans ──────────────────────────────────────────
// A session plan groups one or more proposed sessions sent by an artist to a client.
// Status lifecycle: pending → accepted (on deposit payment) | declined | withdrawn | refunded

export const sessionPlans = mysqlTable(
  "sessionPlans",
  {
    id: int().autoincrement().primaryKey(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    conversationId: int().references(() => conversations.id, {
      onDelete: "cascade",
    }),
    projectName: varchar({ length: 60 }),
    projectNameAttempts: int().notNull().default(0),
    projectNameRetryAt: datetime({ mode: "string" }),
    status: mysqlEnum([
      "pending",
      "accepted",
      "declined",
      "withdrawn",
      "refunded",
      // lane b2-quotes (server/migrations/20261219-quote-lapse.sql): a held quote whose hold ran out
      "lapsed",
      // end lane b2-quotes
    ])
      .default("pending")
      .notNull(),
    totalEstimateCents: int().notNull(),
    depositTotalCents: int().notNull(),
    platformFeeCents: int().default(0),
    stripeSessionId: varchar({ length: 255 }),
    messageId: int().references(() => messages.id, { onDelete: "set null" }),
    acceptedAt: timestamp({ mode: "string" }),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    // lane b2-quotes (server/migrations/20261219-quote-lapse.sql): a pending quote holds its dates while
    // expiresAt is set and in the future; nudgedAt is the last reminder to pay it, lapsedAt when it lapsed
    expiresAt: datetime({ mode: "string" }),
    nudgedAt: datetime({ mode: "string" }),
    lapsedAt: datetime({ mode: "string" }),
    // end lane b2-quotes
    // lane b8-book-now (server/migrations/20261222-book-now.sql): where the plan came from ('quote', the
    // default, or 'booknow' for a client who picked a time and paid without a quote), and how long a
    // book-now plan holds its time before its checkout is released. Kept apart from expiresAt, so the
    // quote lapse job and its reminders never touch a book-now plan.
    source: varchar({ length: 16 }).notNull().default("quote"),
    holdUntil: datetime({ mode: "string" }),
    // end lane b8-book-now
  },
  table => [
    // lane b1-busy-time (server/migrations/20261219-plan-board-index.sql): the calendar's pending board
    index("sp_artist_status").on(table.artistId, table.status),
    // end lane b1-busy-time
    // lane b2-quotes (server/migrations/20261219-quote-lapse.sql): the lapse step's scan
    index("sp_status_expires").on(table.status, table.expiresAt),
    // end lane b2-quotes
    // lane b8-book-now (server/migrations/20261222-book-now.sql): held book-now plans, for busy time and
    // the release sweep
    index("sessionPlans_artist_status_hold").on(
      table.artistId,
      table.status,
      table.holdUntil
    ),
    // end lane b8-book-now
  ]
);

export const sessionPlanItems = mysqlTable(
  "sessionPlanItems",
  {
    id: int().autoincrement().primaryKey(),
    sessionPlanId: int()
      .notNull()
      .references(() => sessionPlans.id, { onDelete: "cascade" }),
    sessionIndex: int().notNull(),
    startsAt: datetime({ mode: "string" }).notNull(),
    durationMinutes: int().notNull(),
    estimateCents: int().notNull(),
    depositCents: int().notNull(),
    appointmentId: int().references(() => appointments.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
  },
  table => [
    // lane b1-busy-time (server/migrations/20261219-busy-time-indexes.sql): busy time by start
    index("spi_starts_idx").on(table.startsAt),
    // end lane b1-busy-time
  ]
);

export const sessionPlansRelations = relations(
  sessionPlans,
  ({ one, many }) => ({
    artist: one(users, {
      fields: [sessionPlans.artistId],
      references: [users.id],
      relationName: "sessionPlanArtist",
    }),
    client: one(users, {
      fields: [sessionPlans.clientId],
      references: [users.id],
      relationName: "sessionPlanClient",
    }),
    conversation: one(conversations, {
      fields: [sessionPlans.conversationId],
      references: [conversations.id],
    }),
    message: one(messages, {
      fields: [sessionPlans.messageId],
      references: [messages.id],
    }),
    items: many(sessionPlanItems),
  })
);

export const sessionPlanItemsRelations = relations(
  sessionPlanItems,
  ({ one }) => ({
    plan: one(sessionPlans, {
      fields: [sessionPlanItems.sessionPlanId],
      references: [sessionPlans.id],
    }),
    appointment: one(appointments, {
      fields: [sessionPlanItems.appointmentId],
      references: [appointments.id],
    }),
  })
);

export type InsertSessionPlan = InferInsertModel<typeof sessionPlans>;
export type SelectSessionPlan = InferSelectModel<typeof sessionPlans>;
export type InsertSessionPlanItem = InferInsertModel<typeof sessionPlanItems>;
export type SelectSessionPlanItem = InferSelectModel<typeof sessionPlanItems>;

// ── Aftercare Templates ────────────────────────────────────
// Artist-defined aftercare instructions. A default 42-day / 5-phase template
// is seeded on signup. Phases are linked to completed appointments.

export const aftercareTemplates = mysqlTable("aftercareTemplates", {
  id: int().autoincrement().primaryKey(),
  artistId: varchar({ length: 64 })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: varchar({ length: 255 }).notNull().default("Default"),
  totalDays: int().notNull().default(42),
  isDefault: tinyint().default(1),
  createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
});

export const aftercarePhases = mysqlTable("aftercarePhases", {
  id: int().autoincrement().primaryKey(),
  templateId: int()
    .notNull()
    .references(() => aftercareTemplates.id, { onDelete: "cascade" }),
  fromDay: int().notNull(),
  toDay: int().notNull(),
  label: varchar({ length: 100 }).notNull(),
  instruction: text().notNull(),
  sortOrder: int().default(0),
});

export const aftercareTemplatesRelations = relations(
  aftercareTemplates,
  ({ one, many }) => ({
    artist: one(users, {
      fields: [aftercareTemplates.artistId],
      references: [users.id],
    }),
    phases: many(aftercarePhases),
  })
);

export const aftercarePhasesRelations = relations(
  aftercarePhases,
  ({ one }) => ({
    template: one(aftercareTemplates, {
      fields: [aftercarePhases.templateId],
      references: [aftercareTemplates.id],
    }),
  })
);

export type InsertAftercareTemplate = InferInsertModel<
  typeof aftercareTemplates
>;
export type SelectAftercareTemplate = InferSelectModel<
  typeof aftercareTemplates
>;
export type InsertAftercarePhase = InferInsertModel<typeof aftercarePhases>;
export type SelectAftercarePhase = InferSelectModel<typeof aftercarePhases>;

// lane b5-reminders (server/migrations/20261219-reminders.sql): one row per aftercare check-in sent,
// written before the push is queued. The unique key is the claim: a phase of a sitting is sent once,
// whatever runs the job. Plain ids, no foreign keys, as the migration creates it.
export const aftercareReminders = mysqlTable(
  "aftercare_reminders",
  {
    id: int().autoincrement().primaryKey(),
    appointmentId: int().notNull(),
    phaseId: int().notNull(),
    sentAt: datetime({ mode: "string" }).notNull(),
  },
  table => [
    unique("aftercare_reminder_once").on(table.appointmentId, table.phaseId),
  ]
);
export type SelectAftercareReminder = InferSelectModel<
  typeof aftercareReminders
>;
// end lane b5-reminders

/** Durable webhook receipts; committed together with database fulfilment. */
export const stripeWebhookEvents = mysqlTable("stripe_webhook_events", {
  id: varchar({ length: 255 }).primaryKey(),
  eventId: varchar({ length: 255 }).notNull(),
  eventType: varchar({ length: 100 }).notNull(),
  processedAt: datetime({ mode: "string" }),
  createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
});

/** Client opt-in and expiring offers for cancellation slots. */
export const waitlistEntries = mysqlTable(
  "waitlist_entries",
  {
    id: int().autoincrement().primaryKey(),
    artistId: varchar({ length: 64 }).notNull(),
    clientId: varchar({ length: 64 }).notNull(),
    conversationId: int().notNull(),
    note: varchar({ length: 500 }).notNull().default(""),
    status: mysqlEnum([
      "waiting",
      "offered",
      "accepted",
      "declined",
      "cancelled",
    ])
      .notNull()
      .default("waiting"),
    startsAt: datetime({ mode: "string" }),
    durationMinutes: int(),
    estimateCents: int(),
    depositCents: int(),
    expiresAt: datetime({ mode: "string" }),
    sessionPlanId: int(),
    createdAt: timestamp({ mode: "string" }).default(sql`(now())`),
    // lane b2-client-totals-waitlist-fields (server/migrations/20261219-waitlist-fields.sql): the
    // service the client is waiting for, by name, and its length in minutes read from the artist's
    // services when they joined. Both empty on older entries.
    serviceName: varchar({ length: 255 }),
    durationHint: int(),
    // end lane b2-client-totals-waitlist-fields
    // lane b3-waitlist-groups (server/migrations/20261219-waitlist-groups.sql): one time offered to
    // several waiting clients shares an offerGroupId; offeredAt is when the offer was sent. Both empty
    // on older entries, which are single offers.
    offerGroupId: varchar({ length: 36 }),
    offeredAt: datetime({ mode: "string" }),
    // end lane b3-waitlist-groups
    // lane b4-waitlist-offers (server/migrations/20261219-slot-offers.sql,
    // 20261219-waitlist-moves.sql): source 'slot_offer' marks a last-minute time posted to a chosen
    // audience (the person never joined the waitlist, so a closed slot offer is cancelled);
    // listEstimateCents is its usual price, for the discount. movedAppointmentId is the client's own
    // sitting that an offer moved (waitlist.takeAsMove). Defaults keep every older row a waitlist entry.
    source: mysqlEnum(["waitlist", "slot_offer"]).notNull().default("waitlist"),
    listEstimateCents: int(),
    movedAppointmentId: int(),
    // end lane b4-waitlist-offers
  },
  table => [
    index("waitlist_artist_status_idx").on(table.artistId, table.status),
    index("waitlist_client_idx").on(table.clientId),
    // lane b3-waitlist-groups (20261219-waitlist-groups.sql, 20261219-waitlist-expiry-index.sql): an
    // offer's group, and the expiry step's scan
    index("waitlist_group_idx").on(table.artistId, table.offerGroupId),
    index("waitlist_status_expires").on(table.status, table.expiresAt),
    // end lane b3-waitlist-groups
  ]
);

// Immutable issued terms and checkout reservations keep campaigns separate from payment state.
export const offerCampaigns = mysqlTable("offer_campaigns", {
  legacyTemplateId: int().unique(),
  id: int().autoincrement().primaryKey(),
  artistId: varchar({ length: 64 }).notNull(),
  rulesJson: text().notNull(),
  archived: tinyint().notNull().default(0),
  createdAt: datetime({ mode: "string" }).notNull(),
});
export const clientOffers = mysqlTable(
  "client_offers",
  {
    id: int().autoincrement().primaryKey(),
    campaignId: int().notNull(),
    artistId: varchar({ length: 64 }).notNull(),
    clientId: varchar({ length: 64 }).notNull(),
    originalClientId: varchar({ length: 64 }).notNull(),
    rulesJson: text().notNull(),
    remainingValue: int().notNull(),
    issuedAt: datetime({ mode: "string" }).notNull(),
    reservedPlanId: int(),
    reservedBalanceId: int(),
    purchaseRequired: tinyint().notNull().default(0),
    purchasePaymentId: varchar({ length: 255 }),
    purchasedAt: datetime({ mode: "string" }),
    issuanceKey: varchar({ length: 140 }),
    interestAt: datetime({ mode: "string" }),
    transferTo: varchar({ length: 64 }),
  },
  t => [unique("offer_issuance_key").on(t.issuanceKey)]
);
export const offerApplications = mysqlTable(
  "offer_applications",
  {
    id: int().autoincrement().primaryKey(),
    offerId: int().notNull(),
    planId: int().notNull(),
    originalJson: text().notNull(),
    quoteJson: text().notNull(),
    status: mysqlEnum(["reserved", "redeemed", "released"]).notNull(),
    createdAt: datetime({ mode: "string" }).notNull(),
  },
  t => [
    index("offer_application_plan").on(t.planId),
    index("offer_application_offer").on(t.offerId),
  ]
);

export const offerBalanceCheckouts = mysqlTable(
  "offer_balance_checkouts",
  {
    id: int().primaryKey().autoincrement(),
    bookingId: int().notNull(),
    requestId: int(),
    offerId: int(),
    activeKey: varchar({ length: 64 }),
    clientId: varchar({ length: 64 }).notNull(),
    artistId: varchar({ length: 64 }).notNull(),
    quoteJson: text().notNull(),
    originalJson: text().notNull(),
    paymentId: varchar({ length: 255 }),
    status: mysqlEnum(["reserved", "paid", "cancelled"])
      .notNull()
      .default("reserved"),
    createdAt: datetime({ mode: "string" }).notNull(),
  },
  t => [
    unique("offer_balance_active").on(t.activeKey),
    unique("offer_balance_payment").on(t.paymentId),
  ]
);
export const offerCreditRestorations = mysqlTable(
  "offer_credit_restorations",
  {
    id: int().primaryKey().autoincrement(),
    sourceKey: varchar({ length: 100 }).notNull(),
    bookingId: int().notNull(),
    offerId: int().notNull(),
    restoredOfferId: int().notNull(),
    clientId: varchar({ length: 64 }).notNull(),
    amountCents: int().notNull(),
    createdAt: datetime({ mode: "string" }).notNull(),
  },
  t => [unique("offer_restore_source").on(t.sourceKey)]
);
export const offerPreferences = mysqlTable("offer_preferences", {
  userId: varchar({ length: 64 }).primaryKey(),
  push: tinyint().notNull().default(0),
  sms: tinyint().notNull().default(0),
  verifiedPhone: varchar({ length: 20 }),
  updatedAt: datetime({ mode: "string" }).notNull(),
});
export const offerDeliveries = mysqlTable(
  "offer_deliveries",
  {
    id: int().primaryKey().autoincrement(),
    offerId: int().notNull(),
    clientId: varchar({ length: 64 }).notNull(),
    channel: mysqlEnum(["sms", "push"]).notNull(),
    status: mysqlEnum([
      "pending",
      "sending",
      "accepted",
      "delivered",
      "failed",
      "unknown",
      "skipped",
    ])
      .notNull()
      .default("pending"),
    providerId: varchar({ length: 255 }),
    error: text(),
    attempts: int().notNull().default(0),
    updatedAt: datetime({ mode: "string" }).notNull(),
  },
  t => [unique("offer_delivery_once").on(t.offerId, t.channel)]
);
export const offerSmsChallenges = mysqlTable("offer_sms_challenges", {
  userId: varchar({ length: 64 }).primaryKey(),
  phone: varchar({ length: 20 }).notNull(),
  codeHash: varchar({ length: 64 }).notNull(),
  attempts: int().notNull().default(0),
  sendCount: int().notNull().default(0),
  windowStart: datetime({ mode: "string" }).notNull(),
  createdAt: datetime({ mode: "string" }).notNull(),
  expiresAt: datetime({ mode: "string" }).notNull(),
});

export const offerPlanCheckoutVersions = mysqlTable(
  "offer_plan_checkout_versions",
  {
    planId: int().primaryKey(),
    version: int().notNull().default(0),
  }
);

export const rescheduleRequests = mysqlTable(
  "reschedule_requests",
  {
    id: int().autoincrement().primaryKey(),
    appointmentId: int().notNull(),
    artistId: varchar({ length: 64 }).notNull(),
    clientId: varchar({ length: 64 }).notNull(),
    conversationId: int().notNull(),
    startsAt: datetime({ mode: "string" }).notNull(),
    endsAt: datetime({ mode: "string" }).notNull(),
    expiresAt: datetime({ mode: "string" }).notNull(),
    status: mysqlEnum([
      "pending",
      "accepted",
      "declined",
      "withdrawn",
      "expired",
    ])
      .notNull()
      .default("pending"),
    termsJson: text().notNull(),
    createdAt: datetime({ mode: "string" }).notNull(),
    resolvedAt: datetime({ mode: "string" }),
    // lane b3-client-ask (server/migrations/20261219-client-move-requests.sql): who asked for the move.
    // 'artist' (the default, and every older row) proposes a time for the client to accept; 'client'
    // asks for a time for the artist to agree to or decline.
    initiator: mysqlEnum(["artist", "client"]).notNull().default("artist"),
    // end lane b3-client-ask
  },
  t => [
    index("reschedule_hold_artist").on(t.artistId, t.status, t.expiresAt),
    index("reschedule_booking").on(t.appointmentId),
    // lane b1-busy-time (server/migrations/20261219-busy-time-indexes.sql): held moves by window
    index("reschedule_window_idx").on(t.artistId, t.status, t.startsAt),
    // end lane b1-busy-time
  ]
);

/** Practice records are deliberately separate from clients, appointments and money. */
export const artistPracticeSessions = mysqlTable("artist_practice_sessions", {
  artistId: varchar("artist_id", { length: 64 })
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  revision: int("revision").notNull().default(0),
  state: longtext("state").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
});

/** A day an artist saved for a client from "Fill this day". The booking composer offers it when booking
 *  them. The key is "client:<id>" or "conversation:<id>", so either side of a request can find it. */
export const savedDays = mysqlTable(
  "saved_days",
  {
    artistId: varchar("artist_id", { length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientKey: varchar("client_key", { length: 96 }).notNull(),
    day: varchar("day", { length: 10 }).notNull(),
    updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
  },
  t => [primaryKey({ columns: [t.artistId, t.clientKey] })]
);

// ── Safety: reporting and blocking ──

/** A report of objectionable content or behaviour. The user columns are set to null rather than
 *  cascaded, and the conversation and message ids carry no foreign key, so a report survives the
 *  removal of whatever it points at. */
export const userReports = mysqlTable(
  "user_reports",
  {
    id: int().primaryKey().autoincrement(),
    reporterId: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "set null",
    }),
    reportedUserId: varchar({ length: 64 }).references(() => users.id, {
      onDelete: "set null",
    }),
    conversationId: int(),
    messageId: int(),
    artistSlug: varchar({ length: 100 }),
    reason: mysqlEnum([
      "harassment",
      "sexual_content",
      "hate",
      "scam",
      "underage",
      "other",
    ]).notNull(),
    details: text(),
    status: mysqlEnum(["open", "reviewed", "actioned"])
      .notNull()
      .default("open"),
    createdAt: timestamp({ mode: "string" })
      .notNull()
      .default(sql`(now())`),
  },
  t => [
    index("user_reports_reporter").on(t.reporterId, t.createdAt),
    index("user_reports_status").on(t.status, t.createdAt),
  ]
);

export type InsertUserReport = InferInsertModel<typeof userReports>;
export type SelectUserReport = InferSelectModel<typeof userReports>;

/** One person stopping another from messaging them. Bookings and payments are never touched. */
export const userBlocks = mysqlTable(
  "user_blocks",
  {
    blockerId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp({ mode: "string" })
      .notNull()
      .default(sql`(now())`),
  },
  t => [
    primaryKey({ columns: [t.blockerId, t.blockedId] }),
    index("user_blocks_blocked").on(t.blockedId),
  ]
);

// lane b6-claim-link (server/migrations/20261220-lead-claim-links.sql): one row per emailed claim link
// for a signed-out request. The row holds a random nonce, never the link: the link's MAC is rebuilt
// from the nonce and the server secret (server/services/leadClaim.ts). Single use (usedAt), seven
// days. No foreign key, like waitlist_entries; account deletion removes the person's rows.
export const leadClaimLinks = mysqlTable(
  "lead_claim_links",
  {
    id: int().autoincrement().primaryKey(),
    leadId: int().notNull(),
    email: varchar({ length: 320 }).notNull(),
    nonce: varchar({ length: 64 }).notNull(),
    expiresAt: datetime({ mode: "string" }).notNull(),
    usedAt: datetime({ mode: "string" }),
    usedByUserId: varchar({ length: 64 }),
    createdAt: datetime({ mode: "string" })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  t => [
    index("lead_claim_email").on(t.email, t.createdAt),
    index("lead_claim_lead").on(t.leadId),
  ]
);

export type SelectLeadClaimLink = InferSelectModel<typeof leadClaimLinks>;
// end lane b6-claim-link

// lane b9-aftercare (server/migrations/20261223-aftercare-checkins.sql): a client's daily check-in on
// how a finished sitting is healing, one per healing day. The day is worked out on the server
// (shared/healingDay.ts), never taken from the client. Seen only by the sitting's client and artist;
// deleted and exported with the client's account. Nothing is stored until a client taps a check-in.
export const aftercareCheckins = mysqlTable(
  "aftercare_checkins",
  {
    id: int().autoincrement().primaryKey(),
    appointmentId: int()
      .notNull()
      .references(() => appointments.id, { onDelete: "cascade" }),
    clientId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    artistId: varchar({ length: 64 }).notNull(),
    day: int().notNull(),
    state: mysqlEnum(["good", "red", "worried"]).notNull(),
    note: varchar({ length: 500 }),
    createdAt: datetime({ mode: "string" })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    updatedAt: datetime({ mode: "string" })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  t => [
    unique("aftercare_checkin_day").on(t.appointmentId, t.day),
    index("aftercare_checkin_artist").on(t.artistId, t.createdAt),
  ]
);

export type SelectAftercareCheckin = InferSelectModel<typeof aftercareCheckins>;
// end lane b9-aftercare

// lane b10-supplies-usual (server/migrations/20261224-supplier-usual.sql): an artist's usual order with
// one supplier, saved only when they tap "Make this my usual". coverHours is how many chair hours it
// lasts; null keeps due dates learned from paid orders. Preferences only: reordering still opens
// checkout, nothing is charged from here. Both tables go with the artist's account.
export const supplierUsualOrders = mysqlTable(
  "supplier_usual_orders",
  {
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    supplierId: int()
      .notNull()
      .references(() => suppliers.id, { onDelete: "cascade" }),
    coverHours: int(),
    updatedAt: timestamp().defaultNow().onUpdateNow(),
  },
  t => [primaryKey({ columns: [t.artistId, t.supplierId] })]
);

export const supplierUsualItems = mysqlTable(
  "supplier_usual_items",
  {
    id: int().autoincrement().primaryKey(),
    artistId: varchar({ length: 64 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    supplierId: int().notNull(),
    variantId: int()
      .notNull()
      .references(() => supplierProductVariants.id, { onDelete: "cascade" }),
    quantity: int().notNull(),
  },
  t => [unique("usual_item_unique").on(t.artistId, t.supplierId, t.variantId)]
);

export type SelectSupplierUsualOrder = InferSelectModel<
  typeof supplierUsualOrders
>;
export type SelectSupplierUsualItem = InferSelectModel<
  typeof supplierUsualItems
>;
// end lane b10-supplies-usual
