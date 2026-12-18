import "dotenv/config";
import mysql from "mysql2/promise";
/** Explicit, additive deployment migration. Never alters production user or booking data. */
if (!process.env.DATABASE_URL)
  throw new Error(
    "DATABASE_URL is required for the artist practice migration."
  );
const db = await mysql.createConnection(process.env.DATABASE_URL);
try {
  const [columns] = await db.query(
    "SELECT COLUMN_TYPE, CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='id'"
  );
  const userId = columns[0];
  if (
    !userId ||
    !/^varchar\(64\)$/i.test(userId.COLUMN_TYPE) ||
    !/^\w+$/.test(userId.CHARACTER_SET_NAME) ||
    !/^\w+$/.test(userId.COLLATION_NAME)
  )
    throw new Error(
      "Unexpected users.id definition. Review the migration before deployment."
    );
  await db.query(`CREATE TABLE IF NOT EXISTS artist_practice_sessions (
 artist_id varchar(64) CHARACTER SET ${userId.CHARACTER_SET_NAME} COLLATE ${userId.COLLATION_NAME} NOT NULL,
 revision int NOT NULL DEFAULT 0, state longtext NOT NULL,
 updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY (artist_id), CONSTRAINT artist_practice_sessions_artist_fk FOREIGN KEY (artist_id) REFERENCES users(id) ON DELETE CASCADE
 )`);
  // Days saved for clients from the calendar's "Fill this day". Additive: a new table only.
  await db.query(`CREATE TABLE IF NOT EXISTS saved_days (
 artist_id varchar(64) CHARACTER SET ${userId.CHARACTER_SET_NAME} COLLATE ${userId.COLLATION_NAME} NOT NULL,
 client_key varchar(96) NOT NULL, day varchar(10) NOT NULL,
 updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY (artist_id, client_key), CONSTRAINT saved_days_artist_fk FOREIGN KEY (artist_id) REFERENCES users(id) ON DELETE CASCADE
 )`);
  // Store product categories (Shopify's product type). Additive: one nullable column.
  const [category] = await db.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='products' AND COLUMN_NAME='category'"
  );
  if (!category.length)
    await db.query("ALTER TABLE products ADD COLUMN category varchar(255) NULL");
  // Report and block (drizzle/0035_user_reports_blocks.sql) and the artist's time zone. These
  // shipped before this pre-deploy step existed, so a database that predates them gets them here.
  // Additive: new tables and one column with a default; no records are changed.
  const cs = userId.CHARACTER_SET_NAME, co = userId.COLLATION_NAME;
  await db.query(`CREATE TABLE IF NOT EXISTS user_reports (
 id int AUTO_INCREMENT NOT NULL,
 reporterId varchar(64) CHARACTER SET ${cs} COLLATE ${co},
 reportedUserId varchar(64) CHARACTER SET ${cs} COLLATE ${co},
 conversationId int, messageId int, artistSlug varchar(100),
 reason enum('harassment','sexual_content','hate','scam','underage','other') NOT NULL,
 details text,
 status enum('open','reviewed','actioned') NOT NULL DEFAULT 'open',
 createdAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY (id),
 INDEX user_reports_reporter (reporterId, createdAt),
 INDEX user_reports_status (status, createdAt),
 CONSTRAINT user_reports_reporter_fk FOREIGN KEY (reporterId) REFERENCES users (id) ON DELETE SET NULL,
 CONSTRAINT user_reports_reported_fk FOREIGN KEY (reportedUserId) REFERENCES users (id) ON DELETE SET NULL
 )`);
  await db.query(`CREATE TABLE IF NOT EXISTS user_blocks (
 blockerId varchar(64) CHARACTER SET ${cs} COLLATE ${co} NOT NULL,
 blockedId varchar(64) CHARACTER SET ${cs} COLLATE ${co} NOT NULL,
 createdAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY (blockerId, blockedId),
 INDEX user_blocks_blocked (blockedId),
 CONSTRAINT user_blocks_blocker_fk FOREIGN KEY (blockerId) REFERENCES users (id) ON DELETE CASCADE,
 CONSTRAINT user_blocks_blocked_fk FOREIGN KEY (blockedId) REFERENCES users (id) ON DELETE CASCADE
 )`);
  // Columns from earlier releases' "apply before deploying" files, added only when missing:
  // drizzle/0034_artist_timezone.sql and server/migrations/20260922-*.sql.
  const earlierColumns = [
    ["artistSettings", "timeZone", "varchar(64) NOT NULL DEFAULT 'Australia/Brisbane'"],
    ["suppliers", "isActive", "TINYINT NOT NULL DEFAULT 1"],
    ["sessionPlans", "projectName", "VARCHAR(60) NULL"],
    ["sessionPlans", "projectNameAttempts", "INT NOT NULL DEFAULT 0"],
    ["sessionPlans", "projectNameRetryAt", "DATETIME NULL"],
  ];
  for (const [table, column, definition] of earlierColumns) {
    const [found] = await db.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?",
      [table, column]
    );
    if (!found.length)
      await db.query(
        `ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`
      );
  }
  // The open card balance payment for a sitting (server/migrations/20261218-open-balance-payment.sql),
  // so recording cash can always find and cancel it. Additive: one nullable column.
  const [openBalance] = await db.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='appointments' AND COLUMN_NAME='openBalancePaymentId'"
  );
  if (!openBalance.length)
    await db.query(
      "ALTER TABLE appointments ADD COLUMN openBalancePaymentId varchar(255) NULL"
    );
  const [schema] = await db.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='artist_practice_sessions'"
  );
  if (
    !["artist_id", "revision", "state", "updated_at"].every(name =>
      schema.some(c => c.COLUMN_NAME === name)
    )
  )
    throw new Error("Artist practice table is incomplete.");
  const [saved] = await db.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='saved_days'"
  );
  if (
    !["artist_id", "client_key", "day", "updated_at"].every(name =>
      saved.some(c => c.COLUMN_NAME === name)
    )
  )
    throw new Error("Saved days table is incomplete.");
  const [productColumns] = await db.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='products' AND COLUMN_NAME='category'"
  );
  if (!productColumns.length) throw new Error("Product category column is missing.");
  const [openBalanceAfter] = await db.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='appointments' AND COLUMN_NAME='openBalancePaymentId'"
  );
  if (!openBalanceAfter.length)
    throw new Error("Open balance payment column is missing.");
  // Server batch 1 (server/migrations/20261219-*.sql): when a sitting's forms were last reminded,
  // and indexes for free times, the pending board, lapsed payment links and payment history paging.
  const [formsReminded] = await db.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='appointments' AND COLUMN_NAME='formsRemindedAt'"
  );
  if (!formsReminded.length)
    await db.query("ALTER TABLE appointments ADD COLUMN formsRemindedAt DATETIME NULL");
  const batchOneIndexes = [
    ["sessionPlanItems", "spi_starts_idx", "(startsAt)"],
    ["reschedule_requests", "reschedule_window_idx", "(artistId, status, startsAt)"],
    ["sessionPlans", "sp_artist_status", "(artistId, status)"],
    ["payment_requests", "pr_status_expires_idx", "(status, expiresAt)"],
    ["payment_ledger", "ledger_artist_created_idx", "(artistId, createdAt, id)"],
  ];
  for (const [table, index, columns] of batchOneIndexes) {
    const [found] = await db.query(
      "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=?",
      [table, index]
    );
    if (!found.length)
      await db.query(`ALTER TABLE \`${table}\` ADD INDEX \`${index}\` ${columns}`);
  }
  // Server batch 2, in deploy order: server/migrations/20261219-payment-request-tracking.sql (Send
  // again and Seen on payment links), 20261219-quote-lapse.sql (quotes that hold their dates and
  // lapse; nothing lapses until an artist turns it on) and 20261219-waitlist-fields.sql (the
  // service a client is waiting for). Additive: one enum value, nullable or defaulted columns and
  // one index. The only data change is filling a new lastSentAt from createdAt, once, when added.
  const columnExists = async (table, column) => {
    const [found] = await db.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?",
      [table, column]
    );
    return found.length > 0;
  };
  const indexExists = async (table, index) => {
    const [found] = await db.query(
      "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=?",
      [table, index]
    );
    return found.length > 0;
  };
  const lastSentWasMissing = !(await columnExists("payment_requests", "lastSentAt"));
  const batchTwoColumns = [
    ["payment_requests", "seenAt", "TIMESTAMP NULL"],
    ["payment_requests", "lastSentAt", "TIMESTAMP NULL"],
    ["payment_requests", "sendCount", "INT NOT NULL DEFAULT 1"],
    ["sessionPlans", "expiresAt", "DATETIME NULL"],
    ["sessionPlans", "nudgedAt", "DATETIME NULL"],
    ["sessionPlans", "lapsedAt", "DATETIME NULL"],
    ["artistSettings", "quoteHoldHours", "INT NULL"],
    ["artistSettings", "remindQuote", "TINYINT NOT NULL DEFAULT 0"],
    ["waitlist_entries", "serviceName", "VARCHAR(255) NULL"],
    ["waitlist_entries", "durationHint", "INT NULL"],
  ];
  for (const [table, column, definition] of batchTwoColumns) {
    if (!(await columnExists(table, column)))
      await db.query(
        `ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`
      );
  }
  if (lastSentWasMissing)
    await db.query(
      "UPDATE payment_requests SET lastSentAt = createdAt WHERE lastSentAt IS NULL"
    );
  // A quote's status gains 'lapsed'. Appended after the values already there (kept as they are),
  // so MySQL changes only the column's definition; done only when 'lapsed' is missing.
  const planStatusValues = async () => {
    const [rows] = await db.query(
      "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='sessionPlans' AND COLUMN_NAME='status'"
    );
    const type = rows[0]?.COLUMN_TYPE ?? "";
    const match = /^enum\((.*)\)$/i.exec(type);
    if (!match)
      throw new Error(
        "Unexpected sessionPlans.status definition. Review the migration before deployment."
      );
    return [...match[1].matchAll(/'((?:[^']|'')*)'/g)].map(m => m[1].replace(/''/g, "'"));
  };
  const statusValues = await planStatusValues();
  if (!statusValues.includes("lapsed")) {
    if (!statusValues.includes("pending"))
      throw new Error(
        "sessionPlans.status has no 'pending' value. Review the migration before deployment."
      );
    const values = [...statusValues, "lapsed"]
      .map(value => `'${value.replace(/'/g, "''")}'`)
      .join(",");
    await db.query(
      `ALTER TABLE sessionPlans MODIFY COLUMN status ENUM(${values}) NOT NULL DEFAULT 'pending'`
    );
  }
  if (!(await indexExists("sessionPlans", "sp_status_expires")))
    await db.query(
      "ALTER TABLE sessionPlans ADD INDEX sp_status_expires (status, expiresAt)"
    );
  for (const [table, column] of batchTwoColumns)
    if (!(await columnExists(table, column)))
      throw new Error(`${table}.${column} is missing after the batch 2 migration.`);
  if (!(await planStatusValues()).includes("lapsed"))
    throw new Error("sessionPlans.status has no 'lapsed' value after the batch 2 migration.");
  if (!(await indexExists("sessionPlans", "sp_status_expires")))
    throw new Error("sessionPlans.sp_status_expires is missing after the batch 2 migration.");
  // Server batch 3, in deploy order: server/migrations/20261219-waitlist-groups.sql (one time
  // offered to several waiting clients), 20261219-waitlist-expiry-index.sql (offers that close on
  // the server), 20261219-client-move-requests.sql (who asked to move a sitting; every existing
  // request was made by an artist) and 20261219-public-openings.sql (next openings on the public
  // page, off for every artist until they turn it on). Additive: nullable or defaulted columns and
  // two indexes, added only when missing. No records are changed.
  const batchThreeColumns = [
    ["waitlist_entries", "offerGroupId", "VARCHAR(36) NULL"],
    ["waitlist_entries", "offeredAt", "DATETIME NULL"],
    ["reschedule_requests", "initiator", "ENUM('artist','client') NOT NULL DEFAULT 'artist'"],
    ["artistSettings", "publicOpenings", "TINYINT NOT NULL DEFAULT 0"],
    ["leads", "requestedStartsAt", "DATETIME NULL"],
  ];
  for (const [table, column, definition] of batchThreeColumns) {
    if (!(await columnExists(table, column)))
      await db.query(
        `ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`
      );
  }
  const batchThreeIndexes = [
    ["waitlist_entries", "waitlist_group_idx", "(artistId, offerGroupId)"],
    ["waitlist_entries", "waitlist_status_expires", "(status, expiresAt)"],
  ];
  for (const [table, index, columns] of batchThreeIndexes) {
    if (!(await indexExists(table, index)))
      await db.query(`ALTER TABLE \`${table}\` ADD INDEX \`${index}\` ${columns}`);
  }
  for (const [table, column] of batchThreeColumns)
    if (!(await columnExists(table, column)))
      throw new Error(`${table}.${column} is missing after the batch 3 migration.`);
  for (const [table, index] of batchThreeIndexes)
    if (!(await indexExists(table, index)))
      throw new Error(`${table}.${index} is missing after the batch 3 migration.`);
  // Server batch 4, in deploy order: server/migrations/20261219-slot-offers.sql (last-minute times
  // offered to a chosen audience; every existing entry is a waitlist entry), 20261219-waitlist-moves.sql
  // (the sitting an offer moved), 20261219-ledger-payout-link.sql (the Stripe payout each card payment
  // went out in) and 20261219-slug-history.sql (link names an artist moved away from keep pointing to
  // them). Additive: defaulted or nullable columns, one index and one new empty table, each added only
  // when missing. No records are changed.
  const batchFourColumns = [
    ["waitlist_entries", "source", "ENUM('waitlist','slot_offer') NOT NULL DEFAULT 'waitlist'"],
    ["waitlist_entries", "listEstimateCents", "INT NULL"],
    ["waitlist_entries", "movedAppointmentId", "INT NULL"],
    ["payment_ledger", "stripePayoutId", "VARCHAR(255) NULL"],
    ["payment_ledger", "payoutArrivalDate", "DATETIME NULL"],
    ["payment_ledger", "payoutPaidAt", "DATETIME NULL"],
  ];
  for (const [table, column, definition] of batchFourColumns) {
    if (!(await columnExists(table, column)))
      await db.query(
        `ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`
      );
  }
  // waitlist_entries.source must offer 'slot_offer'. Appended after the values already there only
  // when it is missing, so MySQL changes only the column's definition.
  const sourceValues = async () => {
    const [rows] = await db.query(
      "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='waitlist_entries' AND COLUMN_NAME='source'"
    );
    const match = /^enum\((.*)\)$/i.exec(rows[0]?.COLUMN_TYPE ?? "");
    if (!match)
      throw new Error(
        "Unexpected waitlist_entries.source definition. Review the migration before deployment."
      );
    return [...match[1].matchAll(/'((?:[^']|'')*)'/g)].map(m => m[1].replace(/''/g, "'"));
  };
  const currentSources = await sourceValues();
  if (!currentSources.includes("slot_offer")) {
    if (!currentSources.includes("waitlist"))
      throw new Error(
        "waitlist_entries.source has no 'waitlist' value. Review the migration before deployment."
      );
    const values = [...currentSources, "slot_offer"]
      .map(value => `'${value.replace(/'/g, "''")}'`)
      .join(",");
    await db.query(
      `ALTER TABLE waitlist_entries MODIFY COLUMN source ENUM(${values}) NOT NULL DEFAULT 'waitlist'`
    );
  }
  const batchFourIndexes = [
    ["payment_ledger", "ledger_payout_idx", "(stripePayoutId)"],
  ];
  for (const [table, index, columns] of batchFourIndexes) {
    if (!(await indexExists(table, index)))
      await db.query(`ALTER TABLE \`${table}\` ADD INDEX \`${index}\` ${columns}`);
  }
  await db.query(`CREATE TABLE IF NOT EXISTS artist_slug_history (
 slug varchar(50) NOT NULL,
 userId varchar(64) CHARACTER SET ${cs} COLLATE ${co} NOT NULL,
 retiredAt timestamp NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY (slug),
 CONSTRAINT slug_history_user_fk FOREIGN KEY (userId) REFERENCES users (id) ON DELETE CASCADE
 )`);
  for (const [table, column] of batchFourColumns)
    if (!(await columnExists(table, column)))
      throw new Error(`${table}.${column} is missing after the batch 4 migration.`);
  if (!(await sourceValues()).includes("slot_offer"))
    throw new Error("waitlist_entries.source has no 'slot_offer' value after the batch 4 migration.");
  for (const [table, index] of batchFourIndexes)
    if (!(await indexExists(table, index)))
      throw new Error(`${table}.${index} is missing after the batch 4 migration.`);
  for (const column of ["slug", "userId", "retiredAt"])
    if (!(await columnExists("artist_slug_history", column)))
      throw new Error(`artist_slug_history.${column} is missing after the batch 4 migration.`);
  // Server batch 5, in deploy order: server/migrations/20261219-refund-targets.sql (the sitting a
  // cancel-and-refund was for), 20261219-reminders.sql (reminder switches that default to today's
  // behaviour, a balance link's retry wait and one row per aftercare check-in sent) and
  // 20261219-client-tags.sql (artist-private tags on a client card). Additive: defaulted or
  // nullable columns and three new empty tables, each table, column and index added only when
  // missing. No records are changed.
  await db.query(`CREATE TABLE IF NOT EXISTS refund_targets (
 id int AUTO_INCREMENT NOT NULL,
 chargeId varchar(255) NOT NULL,
 idempotencyKey varchar(255) NOT NULL,
 stripeRefundId varchar(255) NULL,
 appointmentId int NOT NULL,
 amountCents int NOT NULL,
 appliedCents int NOT NULL DEFAULT 0,
 createdAt timestamp NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY (id),
 UNIQUE KEY refund_target_key (idempotencyKey),
 INDEX refund_target_charge (chargeId)
 )`);
  const batchFiveColumns = [
    ["artistSettings", "remindForms", "TINYINT NOT NULL DEFAULT 0"],
    ["artistSettings", "remindAftercare", "TINYINT NOT NULL DEFAULT 0"],
    ["artistSettings", "reminderHour", "TINYINT NOT NULL DEFAULT 7"],
    ["appointments", "balanceReminderRetryAt", "DATETIME NULL"],
  ];
  for (const [table, column, definition] of batchFiveColumns) {
    if (!(await columnExists(table, column)))
      await db.query(
        `ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`
      );
  }
  await db.query(`CREATE TABLE IF NOT EXISTS aftercare_reminders (
 id int AUTO_INCREMENT NOT NULL,
 appointmentId int NOT NULL,
 phaseId int NOT NULL,
 sentAt datetime NOT NULL,
 PRIMARY KEY (id),
 UNIQUE KEY aftercare_reminder_once (appointmentId, phaseId)
 )`);
  await db.query(`CREATE TABLE IF NOT EXISTS client_tags (
 id int AUTO_INCREMENT NOT NULL,
 artist_id varchar(64) CHARACTER SET ${cs} COLLATE ${co} NOT NULL,
 client_id varchar(64) CHARACTER SET ${cs} COLLATE ${co} NOT NULL,
 tag varchar(40) NOT NULL,
 created_at timestamp NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY (id),
 UNIQUE KEY client_tags_unique (artist_id, client_id, tag),
 KEY client_tags_artist_tag (artist_id, tag),
 CONSTRAINT client_tags_artist_fk FOREIGN KEY (artist_id) REFERENCES users (id) ON DELETE CASCADE,
 CONSTRAINT client_tags_client_fk FOREIGN KEY (client_id) REFERENCES users (id) ON DELETE CASCADE
 )`);
  // A table made by hand before this step may lack a key: each is added only when absent. The
  // unique keys are what stop a refund target, a check-in or a tag being written twice.
  const batchFiveIndexes = [
    ["refund_targets", "refund_target_key", "UNIQUE INDEX", "(idempotencyKey)"],
    ["refund_targets", "refund_target_charge", "INDEX", "(chargeId)"],
    ["aftercare_reminders", "aftercare_reminder_once", "UNIQUE INDEX", "(appointmentId, phaseId)"],
    ["client_tags", "client_tags_unique", "UNIQUE INDEX", "(artist_id, client_id, tag)"],
    ["client_tags", "client_tags_artist_tag", "INDEX", "(artist_id, tag)"],
  ];
  for (const [table, index, kind, columns] of batchFiveIndexes) {
    if (!(await indexExists(table, index)))
      await db.query(`ALTER TABLE \`${table}\` ADD ${kind} \`${index}\` ${columns}`);
  }
  const batchFiveTables = {
    refund_targets: ["id", "chargeId", "idempotencyKey", "stripeRefundId", "appointmentId", "amountCents", "appliedCents", "createdAt"],
    aftercare_reminders: ["id", "appointmentId", "phaseId", "sentAt"],
    client_tags: ["id", "artist_id", "client_id", "tag", "created_at"],
  };
  for (const [table, column] of batchFiveColumns)
    if (!(await columnExists(table, column)))
      throw new Error(`${table}.${column} is missing after the batch 5 migration.`);
  for (const [table, names] of Object.entries(batchFiveTables))
    for (const column of names)
      if (!(await columnExists(table, column)))
        throw new Error(`${table}.${column} is missing after the batch 5 migration.`);
  for (const [table, index] of batchFiveIndexes)
    if (!(await indexExists(table, index)))
      throw new Error(`${table}.${index} is missing after the batch 5 migration.`);
  // Server batch 6, in deploy order: server/migrations/20261220-lead-claim-links.sql (one row per
  // emailed claim link for a signed-out request; the row holds a random nonce, never a usable link).
  // Additive: one new empty table, its keys added only when missing. No records are changed.
  await db.query(`CREATE TABLE IF NOT EXISTS lead_claim_links (
 id int AUTO_INCREMENT NOT NULL,
 leadId int NOT NULL,
 email varchar(320) NOT NULL,
 nonce varchar(64) NOT NULL,
 expiresAt datetime NOT NULL,
 usedAt datetime NULL,
 usedByUserId varchar(64) NULL,
 createdAt datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY (id),
 KEY lead_claim_email (email, createdAt),
 KEY lead_claim_lead (leadId)
 )`);
  const batchSixIndexes = [
    ["lead_claim_links", "lead_claim_email", "INDEX", "(email, createdAt)"],
    ["lead_claim_links", "lead_claim_lead", "INDEX", "(leadId)"],
  ];
  for (const [table, index, kind, columns] of batchSixIndexes) {
    if (!(await indexExists(table, index)))
      await db.query(`ALTER TABLE \`${table}\` ADD ${kind} \`${index}\` ${columns}`);
  }
  for (const column of ["id", "leadId", "email", "nonce", "expiresAt", "usedAt", "usedByUserId", "createdAt"])
    if (!(await columnExists("lead_claim_links", column)))
      throw new Error(`lead_claim_links.${column} is missing after the batch 6 migration.`);
  for (const [table, index] of batchSixIndexes)
    if (!(await indexExists(table, index)))
      throw new Error(`${table}.${index} is missing after the batch 6 migration.`);
  // Server batch 7: server/migrations/20261221-public-studio-address.sql (the artist's opt-in to show
  // their studio name and address publicly; off for everyone). Additive: one defaulted column, added
  // only when missing. No records are changed. The batch's other file,
  // 20261221-deposit-payment-status.sql, corrects old booking rows after the code is live, so it is
  // not run here (this step never changes booking records).
  if (!(await columnExists("artistSettings", "showStudioAddress")))
    await db.query(
      "ALTER TABLE `artistSettings` ADD COLUMN `showStudioAddress` TINYINT NOT NULL DEFAULT 0"
    );
  if (!(await columnExists("artistSettings", "showStudioAddress")))
    throw new Error("artistSettings.showStudioAddress is missing after the batch 7 migration.");
  // Server batch 8, in deploy order: server/migrations/20261222-book-now.sql (where a plan came from,
  // and how long a book-now plan holds its time; every existing plan stays a quote) and
  // 20261222-supplier-checkout.sql (an 'abandoned' supplier order status and whether a variant's stock
  // count is exact). Additive: defaulted or nullable columns, one index and one enum value, each added
  // only when missing. No records are changed. After deploy, close old unpaid supplier checkouts with
  // server/scripts/close-abandoned-supplier-checkouts.ts, which checks each one with Stripe.
  const batchEightColumns = [
    ["sessionPlans", "source", "VARCHAR(16) NOT NULL DEFAULT 'quote'"],
    ["sessionPlans", "holdUntil", "DATETIME NULL"],
    ["supplierProductVariants", "stockExact", "TINYINT NOT NULL DEFAULT 0"],
  ];
  for (const [table, column, definition] of batchEightColumns) {
    if (!(await columnExists(table, column)))
      await db.query(
        `ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`
      );
  }
  const batchEightIndexes = [
    ["sessionPlans", "sessionPlans_artist_status_hold", "INDEX", "(artistId, status, holdUntil)"],
  ];
  for (const [table, index, kind, columns] of batchEightIndexes) {
    if (!(await indexExists(table, index)))
      await db.query(`ALTER TABLE \`${table}\` ADD ${kind} \`${index}\` ${columns}`);
  }
  // supplierOrders.status must offer 'abandoned'. Appended after the values already there only when
  // it is missing, keeping the column's nullability and its 'pending' default, so MySQL changes only
  // the column's definition and every stored status stays as it is.
  const supplierStatus = async () => {
    const [rows] = await db.query(
      "SELECT COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='supplierOrders' AND COLUMN_NAME='status'"
    );
    const type = rows[0]?.COLUMN_TYPE ?? "";
    // Some databases keep the status as plain text (varchar), which already stores 'abandoned'.
    const text = /^varchar\((\d+)\)$/i.exec(type);
    if (text && Number(text[1]) >= "abandoned".length)
      return { values: ["pending", "paid", "failed", "refunded", "abandoned"], nullable: false, text: true };
    const match = /^enum\((.*)\)$/i.exec(type);
    if (!match)
      throw new Error(
        "Unexpected supplierOrders.status definition. Review the migration before deployment."
      );
    return {
      values: [...match[1].matchAll(/'((?:[^']|'')*)'/g)].map(m => m[1].replace(/''/g, "'")),
      nullable: rows[0].IS_NULLABLE === "YES",
    };
  };
  const currentSupplierStatus = await supplierStatus();
  if (!currentSupplierStatus.values.includes("abandoned")) {
    if (
      !["pending", "paid", "failed", "refunded"].every(value =>
        currentSupplierStatus.values.includes(value)
      )
    )
      throw new Error(
        "supplierOrders.status lacks an expected value. Review the migration before deployment."
      );
    const values = [...currentSupplierStatus.values, "abandoned"]
      .map(value => `'${value.replace(/'/g, "''")}'`)
      .join(",");
    await db.query(
      `ALTER TABLE supplierOrders MODIFY COLUMN status ENUM(${values})${currentSupplierStatus.nullable ? "" : " NOT NULL"} DEFAULT 'pending'`
    );
  }
  for (const [table, column] of batchEightColumns)
    if (!(await columnExists(table, column)))
      throw new Error(`${table}.${column} is missing after the batch 8 migration.`);
  for (const [table, index] of batchEightIndexes)
    if (!(await indexExists(table, index)))
      throw new Error(`${table}.${index} is missing after the batch 8 migration.`);
  if (!(await supplierStatus()).values.includes("abandoned"))
    throw new Error("supplierOrders.status has no 'abandoned' value after the batch 8 migration.");
  // Server batch 9, in deploy order: server/migrations/20261223-aftercare-checkins.sql (a client's
  // daily healing check-in on a finished sitting; nothing is written until a client taps one) and
  // 20261223-supplier-fulfilment.sql (where a paid supply order is after the hand-off, its tracking,
  // and the artist's switch to email paid orders to suppliers, off for everyone). Additive: one new
  // empty table, nullable or defaulted columns and three indexes, each added only when missing. No
  // records are changed: existing orders keep their status and show no tracking.
  await db.query(`CREATE TABLE IF NOT EXISTS aftercare_checkins (
 id int AUTO_INCREMENT NOT NULL,
 appointmentId int NOT NULL,
 clientId varchar(64) CHARACTER SET ${cs} COLLATE ${co} NOT NULL,
 artistId varchar(64) CHARACTER SET ${cs} COLLATE ${co} NOT NULL,
 day int NOT NULL,
 state enum('good','red','worried') NOT NULL,
 note varchar(500) NULL,
 createdAt datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updatedAt datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY (id),
 UNIQUE KEY aftercare_checkin_day (appointmentId, day),
 KEY aftercare_checkin_artist (artistId, createdAt),
 CONSTRAINT fk_checkin_appt FOREIGN KEY (appointmentId) REFERENCES appointments (id) ON DELETE CASCADE,
 CONSTRAINT fk_checkin_client FOREIGN KEY (clientId) REFERENCES users (id) ON DELETE CASCADE
 )`);
  const batchNineColumns = [
    ["supplierOrders", "fulfilmentStatus", "ENUM('with_supplier','shipped','delivered') NULL"],
    ["supplierOrders", "supplierNotifiedAt", "DATETIME NULL"],
    ["supplierOrders", "shopifyOrderId", "VARCHAR(255) NULL"],
    ["supplierOrders", "trackingNumber", "VARCHAR(255) NULL"],
    ["supplierOrders", "trackingUrl", "TEXT NULL"],
    ["supplierOrders", "trackingCompany", "VARCHAR(100) NULL"],
    ["supplierOrders", "shippedAt", "DATETIME NULL"],
    ["supplierOrders", "estimatedDeliveryAt", "DATETIME NULL"],
    ["supplierOrders", "deliveredAt", "DATETIME NULL"],
    ["supplierOrders", "fulfilmentCheckedAt", "DATETIME NULL"],
    ["artistSettings", "emailSupplierOrders", "TINYINT NOT NULL DEFAULT 0"],
  ];
  for (const [table, column, definition] of batchNineColumns) {
    if (!(await columnExists(table, column)))
      await db.query(
        `ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`
      );
  }
  // supplierOrders.fulfilmentStatus must offer all three steps. A column made by hand before this step
  // that lacks one has it appended after the values already there (nullable, as the file makes it), so
  // MySQL changes only the column's definition; done only when a value is missing.
  const fulfilmentSteps = ["with_supplier", "shipped", "delivered"];
  const fulfilmentValues = async () => {
    const [rows] = await db.query(
      "SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='supplierOrders' AND COLUMN_NAME='fulfilmentStatus'"
    );
    const type = rows[0]?.COLUMN_TYPE ?? "";
    const text = /^varchar\((\d+)\)$/i.exec(type);
    if (text && Number(text[1]) >= "with_supplier".length) return fulfilmentSteps;
    const match = /^enum\((.*)\)$/i.exec(type);
    if (!match)
      throw new Error(
        "Unexpected supplierOrders.fulfilmentStatus definition. Review the migration before deployment."
      );
    return [...match[1].matchAll(/'((?:[^']|'')*)'/g)].map(m => m[1].replace(/''/g, "'"));
  };
  const currentSteps = await fulfilmentValues();
  if (!fulfilmentSteps.every(value => currentSteps.includes(value))) {
    const values = [
      ...currentSteps,
      ...fulfilmentSteps.filter(value => !currentSteps.includes(value)),
    ]
      .map(value => `'${value.replace(/'/g, "''")}'`)
      .join(",");
    await db.query(
      `ALTER TABLE supplierOrders MODIFY COLUMN fulfilmentStatus ENUM(${values}) NULL`
    );
  }
  // A table made by hand before this step may lack a key: each is added only when absent. The unique
  // key is what keeps one check-in per sitting and healing day.
  const batchNineIndexes = [
    ["aftercare_checkins", "aftercare_checkin_day", "UNIQUE INDEX", "(appointmentId, day)"],
    ["aftercare_checkins", "aftercare_checkin_artist", "INDEX", "(artistId, createdAt)"],
    ["supplierOrders", "supplier_orders_fulfilment_idx", "INDEX", "(status, fulfilmentStatus)"],
  ];
  for (const [table, index, kind, columns] of batchNineIndexes) {
    if (!(await indexExists(table, index)))
      await db.query(`ALTER TABLE \`${table}\` ADD ${kind} \`${index}\` ${columns}`);
  }
  for (const column of ["id", "appointmentId", "clientId", "artistId", "day", "state", "note", "createdAt", "updatedAt"])
    if (!(await columnExists("aftercare_checkins", column)))
      throw new Error(`aftercare_checkins.${column} is missing after the batch 9 migration.`);
  for (const [table, column] of batchNineColumns)
    if (!(await columnExists(table, column)))
      throw new Error(`${table}.${column} is missing after the batch 9 migration.`);
  const stepsAfter = await fulfilmentValues();
  if (!fulfilmentSteps.every(value => stepsAfter.includes(value)))
    throw new Error("supplierOrders.fulfilmentStatus lacks a step after the batch 9 migration.");
  for (const [table, index] of batchNineIndexes)
    if (!(await indexExists(table, index)))
      throw new Error(`${table}.${index} is missing after the batch 9 migration.`);
  // Server batch 10, in deploy order: server/migrations/20261224-artist-wallpaper.sql (the artist's
  // synced wallpaper and their switch to show it to clients, off for everyone) and
  // 20261224-supplier-usual.sql (an artist's usual order with a supplier and how many chair hours it
  // lasts; nothing is written until an artist saves one). Additive: two defaulted or nullable columns
  // and two new empty tables, each table, column and key added only when missing. No records are
  // changed.
  const batchTenColumns = [
    ["artistSettings", "wallpaper", "VARCHAR(20) NULL"],
    ["artistSettings", "shareWallpaper", "TINYINT NOT NULL DEFAULT 0"],
  ];
  for (const [table, column, definition] of batchTenColumns) {
    if (!(await columnExists(table, column)))
      await db.query(
        `ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`
      );
  }
  // A foreign key to a supplier or variant is made only when that table's id is a plain INT on InnoDB,
  // as drizzle/schema.ts has it; a database that differs gets the table without that key rather than a
  // failed deploy. The usual order works without it (account deletion removes these rows itself, and
  // reads join the supplier's variants).
  const intKeyOn = async table => {
    const [rows] = await db.query(
      "SELECT c.COLUMN_TYPE, t.ENGINE FROM information_schema.COLUMNS c JOIN information_schema.TABLES t ON t.TABLE_SCHEMA=c.TABLE_SCHEMA AND t.TABLE_NAME=c.TABLE_NAME WHERE c.TABLE_SCHEMA=DATABASE() AND c.TABLE_NAME=? AND c.COLUMN_NAME='id'",
      [table]
    );
    return Boolean(
      rows[0] &&
        /^int(\(\d+\))?$/i.test(rows[0].COLUMN_TYPE) &&
        /^innodb$/i.test(rows[0].ENGINE ?? "")
    );
  };
  const supplierKey = (await intKeyOn("suppliers"))
    ? ",\n CONSTRAINT usual_supplier_fk FOREIGN KEY (supplierId) REFERENCES suppliers (id) ON DELETE CASCADE"
    : "";
  const variantKey = (await intKeyOn("supplierProductVariants"))
    ? ",\n CONSTRAINT usual_item_variant_fk FOREIGN KEY (variantId) REFERENCES supplierProductVariants (id) ON DELETE CASCADE"
    : "";
  await db.query(`CREATE TABLE IF NOT EXISTS supplier_usual_orders (
 artistId varchar(64) CHARACTER SET ${cs} COLLATE ${co} NOT NULL,
 supplierId int NOT NULL,
 coverHours int NULL,
 updatedAt timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY (artistId, supplierId),
 CONSTRAINT usual_artist_fk FOREIGN KEY (artistId) REFERENCES users (id) ON DELETE CASCADE${supplierKey}
 )`);
  await db.query(`CREATE TABLE IF NOT EXISTS supplier_usual_items (
 id int AUTO_INCREMENT NOT NULL,
 artistId varchar(64) CHARACTER SET ${cs} COLLATE ${co} NOT NULL,
 supplierId int NOT NULL,
 variantId int NOT NULL,
 quantity int NOT NULL,
 PRIMARY KEY (id),
 UNIQUE KEY usual_item_unique (artistId, supplierId, variantId),
 CONSTRAINT usual_item_artist_fk FOREIGN KEY (artistId) REFERENCES users (id) ON DELETE CASCADE${variantKey}
 )`);
  // A table made by hand before this step may lack the keys that keep one usual order per supplier and
  // one line per variant: each is added only when absent.
  if (!(await indexExists("supplier_usual_orders", "PRIMARY")))
    await db.query("ALTER TABLE supplier_usual_orders ADD PRIMARY KEY (artistId, supplierId)");
  const batchTenIndexes = [
    ["supplier_usual_items", "usual_item_unique", "UNIQUE INDEX", "(artistId, supplierId, variantId)"],
  ];
  for (const [table, index, kind, columns] of batchTenIndexes) {
    if (!(await indexExists(table, index)))
      await db.query(`ALTER TABLE \`${table}\` ADD ${kind} \`${index}\` ${columns}`);
  }
  const batchTenTables = {
    supplier_usual_orders: ["artistId", "supplierId", "coverHours", "updatedAt"],
    supplier_usual_items: ["id", "artistId", "supplierId", "variantId", "quantity"],
  };
  for (const [table, column] of batchTenColumns)
    if (!(await columnExists(table, column)))
      throw new Error(`${table}.${column} is missing after the batch 10 migration.`);
  for (const [table, names] of Object.entries(batchTenTables))
    for (const column of names)
      if (!(await columnExists(table, column)))
        throw new Error(`${table}.${column} is missing after the batch 10 migration.`);
  for (const [table, index] of batchTenIndexes)
    if (!(await indexExists(table, index)))
      throw new Error(`${table}.${index} is missing after the batch 10 migration.`);
  const [usualKey] = await db.query(
    "SELECT COUNT(*) AS n FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='supplier_usual_orders' AND CONSTRAINT_NAME='PRIMARY'"
  );
  if (Number(usualKey[0]?.n ?? 0) !== 2)
    throw new Error("supplier_usual_orders lacks its (artistId, supplierId) key after the batch 10 migration.");
  const [reportTables] = await db.query(
    "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('user_reports','user_blocks')"
  );
  if (reportTables.length !== 2)
    throw new Error("Report and block tables are missing.");
  console.log(
    "Artist practice, saved days and product category migration verified. Production user and booking records were not modified."
  );
} finally {
  await db.end();
}
