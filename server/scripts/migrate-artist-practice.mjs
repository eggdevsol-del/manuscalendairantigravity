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
