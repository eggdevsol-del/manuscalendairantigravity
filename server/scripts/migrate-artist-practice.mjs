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
  console.log(
    "Artist practice, saved days and product category migration verified. Production user and booking records were not modified."
  );
} finally {
  await db.end();
}
