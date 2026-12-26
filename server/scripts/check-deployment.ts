import "dotenv/config";
import mysql from "mysql2/promise";
import { is } from "drizzle-orm";
import { MySqlTable, getTableConfig } from "drizzle-orm/mysql-core";
import * as schema from "../../drizzle/schema";
const required = [
  "DATABASE_URL",
  "APP_URL",
  "JWT_SECRET",
  "STRIPE_SECRET_KEY",
  "VITE_STRIPE_PUBLISHABLE_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "RESEND_API_KEY",
  "EMAIL_FROM",
];
const missing = required.filter(key => !process.env[key]);
if (missing.length) {
  console.error("Missing configuration:", missing.join(", "));
  process.exit(1);
}
if (process.env.JWT_SECRET!.length < 32)
  throw new Error("JWT_SECRET must have at least 32 characters.");
if (new URL(process.env.APP_URL!).protocol !== "https:")
  throw new Error("APP_URL must use HTTPS.");
const paymentMode = process.env.STRIPE_SECRET_KEY!.startsWith("sk_test_")
  ? "test"
  : process.env.STRIPE_SECRET_KEY!.startsWith("sk_live_")
    ? "live"
    : "unknown";
console.log("Stripe configuration mode:", paymentMode);
if (paymentMode === "test" && !process.env.VITE_STRIPE_PUBLISHABLE_KEY?.startsWith("pk_test_")) throw new Error("Stripe secret and public keys must both use test mode.");
if (paymentMode === "live" && !process.env.VITE_STRIPE_PUBLISHABLE_KEY?.startsWith("pk_live_")) throw new Error("Stripe secret and public keys must both use live mode.");
// Browser alerts. The server starts without these, so a missing one is only noticed here.
const missingVapid = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"].filter(key => !process.env[key]);
if (missingVapid.length) console.warn(`${missingVapid.join(", ")} missing; without both keys, alerts to browsers will not be sent. If keys already exist, reuse them: new keys disconnect everyone who has alerts on.`);
if (!process.env.VITE_ONESIGNAL_APP_ID) console.warn("VITE_ONESIGNAL_APP_ID is missing; alerts to the iPhone and Android apps will not be sent.");
if (!process.env.ONESIGNAL_API_KEY) console.warn("ONESIGNAL_API_KEY is missing; alerts to the iPhone and Android apps will not be sent.");
if (!process.env.STRIPE_CONNECT_WEBHOOK_SECRET) console.warn("STRIPE_CONNECT_WEBHOOK_SECRET is missing; a separate Stripe destination for connected accounts (payouts, account changes) will be refused.");
if ((process.env.STORE_CREDENTIALS_KEY?.trim().length ?? 0) < 32) console.warn("STORE_CREDENTIALS_KEY is missing or shorter than 32 characters; suppliers cannot connect Shopify. If a key was used before, reuse it: a new one disconnects every supplier.");
if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) console.warn("Email is off: RESEND_API_KEY and EMAIL_FROM must both be set. Emails queued now are closed and never sent later.");
if (process.env.SHOPIFY_ORDER_HANDOFF === "true") console.warn("SHOPIFY_ORDER_HANDOFF is on: directory orders create draft orders in suppliers' Shopify stores. The Terms say they do not, so change the Terms first.");
if (process.env.ENABLE_SHOPIFY_IMPORT_SIMULATOR) console.warn("ENABLE_SHOPIFY_IMPORT_SIMULATOR is no longer used and can be removed.");
// Nothing here calls Stripe, so its webhook settings are a reminder, not a check.
console.log("Check by hand: the Stripe webhook endpoint has every event in docs/release/BEFORE_RELEASE.md, including charge.dispute.funds_withdrawn and charge.dispute.funds_reinstated.");
if (process.env.REQUIRE_STRIPE_TEST_MODE === "true" && paymentMode !== "test")
  throw new Error("This test deployment requires a Stripe test-mode secret.");
const db = await mysql.createConnection(process.env.DATABASE_URL!);
try {
  const [columns] = await db.query<mysql.RowDataPacket[]>(
    "SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()"
  );
  const existing = new Set(
    columns.map(row => `${row.TABLE_NAME}.${row.COLUMN_NAME}`)
  );
  const absent: string[] = [];
  for (const value of Object.values(schema)) {
    if (!is(value, MySqlTable)) continue;
    const config = getTableConfig(value);
    for (const column of config.columns)
      if (!existing.has(`${config.name}.${column.name}`))
        absent.push(`${config.name}.${column.name}`);
  }
  if (absent.length) {
    console.error(
      "Missing database columns (no changes were made):\n" + absent.join("\n")
    );
    process.exitCode = 1;
  } else
    console.log(
      "All schema tables/columns are present. This check does not validate column types, constraints or external integrations."
    );
  const [fk] = await db.query<mysql.RowDataPacket[]>(
    "SELECT CONSTRAINT_NAME FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='procedure_logs' AND DELETE_RULE='CASCADE'"
  );
  if (fk.length) {
    console.error(
      "Procedure snapshots still have cascading foreign keys. Review migration 0024."
    );
    process.exitCode = 1;
  }
} finally {
  await db.end();
}
