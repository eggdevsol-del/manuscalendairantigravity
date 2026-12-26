/**
 * Catalogue jobs: store imports and Shopify syncs. They wait in notification_outbox like everything
 * else, but run here, on their own timer, so a slow store never holds up emails and alerts.
 *
 * A job is claimed first: its try is counted and its next attempt moved past LEASE_MS, both saved before
 * any work. The count is also the claim's name. If this server stops, the job comes back when the lease
 * runs out; if another server has taken it since, this one finds a different count and leaves it alone.
 * Stores are read with no transaction open.
 */
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { merchants, notificationOutbox, suppliers } from "../../drizzle/schema";
import { tellCatalogueProblem } from "./catalogueAlerts";
import { importCatalogue, type ImportSummary } from "./catalogueImport";
import { getDb, withDatabaseTransaction } from "./core";
import {
  IMPORT_PROBLEMS,
  importFailureText,
  ImportProblem,
} from "./importFailure";
import type { NotifyDb } from "./notify";
import { OUTBOX_MAX_ATTEMPTS } from "./outboxHandlers";
import { secretBoxAvailable } from "./secretBox";

export const CATALOGUE_JOB_EVENTS = [
  "public_catalogue_import",
  "shopify_catalogue_sync",
  "shopify_stock_sync",
] as const;
export type CatalogueJobEvent = (typeof CATALOGUE_JOB_EVENTS)[number];

/** The queue worker must leave catalogue jobs to runCatalogueJobs. */
export const CATALOGUE_RUNNER_LIVE: boolean = true;

/** Event types the outbox worker must leave alone. */
export const eventsRunElsewhere = (): readonly CatalogueJobEvent[] =>
  CATALOGUE_RUNNER_LIVE ? CATALOGUE_JOB_EVENTS : [];

/**
 * Queues a job for a supplier unless one of the same type is still waiting or being retried. Call it
 * inside a transaction holding the merchant's row lock. Never put a token or secret in `details`.
 */
export async function queueCatalogueJob(
  db: NotifyDb,
  input: {
    eventType: CatalogueJobEvent;
    merchantId: number;
    /** Kept in the payload beside merchantId, e.g. { storeUrl }. */
    details?: Record<string, unknown>;
  }
): Promise<{ jobId: number; alreadyQueued: boolean }> {
  const [active] = await db
    .select({ id: notificationOutbox.id })
    .from(notificationOutbox)
    .where(
      and(
        eq(notificationOutbox.eventType, input.eventType),
        or(
          eq(notificationOutbox.status, "pending"),
          and(
            eq(notificationOutbox.status, "failed"),
            lt(notificationOutbox.attemptCount, OUTBOX_MAX_ATTEMPTS)
          )
        ),
        sql`JSON_EXTRACT(${notificationOutbox.payloadJson}, '$.merchantId') = ${input.merchantId}`
      )
    )
    .limit(1);
  if (active) return { jobId: active.id, alreadyQueued: true };
  const [row] = await db.insert(notificationOutbox).values({
    eventType: input.eventType,
    status: "pending",
    payloadJson: JSON.stringify({
      ...input.details,
      merchantId: input.merchantId,
    }),
  });
  return { jobId: Number(row.insertId), alreadyQueued: false };
}

type JobRow = typeof notificationOutbox.$inferSelect;
export type JobProgress = {
  stage: "reading" | "saving";
  done: number;
  total?: number;
};
export type JobPayload = {
  merchantId: number;
  storeUrl?: string;
  proof?: import("./storeProof").StoreProof;
  /** Other names of the connected Shopify store that products were imported under. */
  linkedHosts?: string[];
  progress?: JobProgress;
  result?: Omit<ImportSummary, "skipped"> & { skippedCount: number };
  /** The first MAX_SKIPPED of them. */
  skipped?: ImportSummary["skipped"];
};

export const LEASE_MS = 10 * 60 * 1000;
/** Tries for a store that does not answer. Other problems are not tried again. */
export const MAX_TRIES = 3;
const MAX_SKIPPED = 100;
const PROGRESS_MS = 2000;
const mysql = (at: number) =>
  new Date(at).toISOString().slice(0, 19).replace("T", " ");
const lease = () => mysql(Date.now() + LEASE_MS);

export function readPayload(row: Pick<JobRow, "payloadJson">): JobPayload {
  try {
    const payload = JSON.parse(row.payloadJson);
    return payload && typeof payload === "object" ? payload : { merchantId: 0 };
  } catch {
    return { merchantId: 0 };
  }
}

/** Another server has this job now, or it was called off. Nothing more may be saved for it. */
class JobLost extends Error {}

type Claim = {
  id: number;
  eventType: string;
  tries: number;
  payload: JobPayload;
};

async function claimJob(): Promise<Claim | null> {
  return withDatabaseTransaction(async db => {
    const now = mysql(Date.now());
    const [row] = await db
      .select()
      .from(notificationOutbox)
      .where(
        and(
          inArray(notificationOutbox.eventType, [...CATALOGUE_JOB_EVENTS]),
          // A waiting job is taken however many tries it has had: runJob closes one that is past the limit.
          // Left alone, it would block every later job of its kind.
          or(
            eq(notificationOutbox.status, "pending"),
            and(
              eq(notificationOutbox.status, "failed"),
              lt(notificationOutbox.attemptCount, OUTBOX_MAX_ATTEMPTS)
            )
          ),
          or(
            isNull(notificationOutbox.nextAttemptAt),
            lte(notificationOutbox.nextAttemptAt, now)
          )
        )
      )
      .orderBy(asc(notificationOutbox.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row) return null;
    const tries = (row.attemptCount || 0) + 1;
    await db
      .update(notificationOutbox)
      .set({
        status: "pending",
        attemptCount: tries,
        nextAttemptAt: lease(),
        updatedAt: now,
      })
      .where(eq(notificationOutbox.id, row.id));
    return {
      id: row.id,
      eventType: row.eventType,
      tries,
      payload: readPayload(row),
    };
  });
}

const mine = (claim: Claim) =>
  and(
    eq(notificationOutbox.id, claim.id),
    eq(notificationOutbox.status, "pending"),
    eq(notificationOutbox.attemptCount, claim.tries)
  );

/** Holds the job's row, or throws JobLost. Call it first in every transaction that saves its work. */
async function holdJob(db: NotifyDb, claim: Claim) {
  const [row] = await db
    .select({ id: notificationOutbox.id })
    .from(notificationOutbox)
    .where(mine(claim))
    .for("update");
  if (!row) throw new JobLost();
}

async function saveProgress(db: NotifyDb, claim: Claim, progress: JobProgress) {
  claim.payload.progress = progress;
  await db
    .update(notificationOutbox)
    .set({
      payloadJson: JSON.stringify(claim.payload),
      nextAttemptAt: lease(),
      updatedAt: mysql(Date.now()),
    })
    .where(mine(claim));
}

/** Called for every page read. Saves now and then, which also keeps the lease from running out. */
function progressSaver(claim: Claim) {
  let last = 0;
  let saving: Promise<unknown> = Promise.resolve();
  return {
    report: (done: number) => {
      if (Date.now() - last < PROGRESS_MS) return;
      last = Date.now();
      saving = saving
        .then(async () => {
          const db = await getDb();
          if (db) await saveProgress(db, claim, { stage: "reading", done });
        })
        .catch(() => {}); // only the number shown; the import goes on
    },
    settled: () => saving,
  };
}

/** Names of this Shopify store that this supplier's imports have found, cut-off ones included. */
async function linkedHosts(
  db: NotifyDb,
  merchantId: number,
  host: string
): Promise<string[]> {
  const rows = await db
    .select({ payloadJson: notificationOutbox.payloadJson })
    .from(notificationOutbox)
    .where(
      and(
        eq(notificationOutbox.eventType, "shopify_catalogue_sync"),
        sql`JSON_EXTRACT(${notificationOutbox.payloadJson}, '$.merchantId') = ${merchantId}`,
        sql`JSON_EXTRACT(${notificationOutbox.payloadJson}, '$.linkedHosts') IS NOT NULL`
      )
    );
  return rows
    .map(readPayload)
    .filter(payload => payload.proof?.host === host)
    .flatMap(payload => payload.linkedHosts || []);
}

async function runImport(
  claim: Claim,
  merchant: typeof merchants.$inferSelect
): Promise<ImportSummary> {
  const db = await getDb();
  if (!db) throw new ImportProblem("unavailable");
  const progress = progressSaver(claim);
  await saveProgress(db, claim, { stage: "reading", done: 0 });
  const save = (
    host: string,
    products: Parameters<typeof importCatalogue>[3],
    more: Pick<
      NonNullable<Parameters<typeof importCatalogue>[4]>,
      "leftOut" | "linkedHosts" | "onLinked"
    >
  ) =>
    importCatalogue(merchant.id, merchant.userId, host, products, {
      ...more,
      onSave: async (tx, done, total) => {
        await holdJob(tx, claim);
        await saveProgress(tx, claim, { stage: "saving", done, total });
      },
    });

  if (claim.eventType === "shopify_catalogue_sync") {
    const { ShopifyConnectionError, hasShopifyConnection } =
      await import("./shopifyAccess");
    if (!hasShopifyConnection(merchant))
      throw new ShopifyConnectionError("missing");
    const { readShopifyCatalogue } = await import("./shopifyCatalogue");
    const products = await readShopifyCatalogue(merchant, {
      onProgress: progress.report,
    });
    await progress.settled();
    if (!products.length) throw new ImportProblem("empty");
    const { storeHost } = await import("./publicStoreFetch");
    const host = storeHost(merchant.shopifyDomain!);
    claim.payload.proof = {
      host,
      method: "shopify",
      at: new Date().toISOString(),
    };
    return save(host, products, {
      linkedHosts: await linkedHosts(db, merchant.id, host),
      onLinked: async (tx, hosts) => {
        claim.payload.linkedHosts = [
          ...new Set([...(claim.payload.linkedHosts || []), ...hosts]),
        ];
        await tx
          .update(notificationOutbox)
          .set({ payloadJson: JSON.stringify(claim.payload) })
          .where(mine(claim));
      },
    });
  }

  const { findStoreProof, storeAddress, storeTaken } =
    await import("./storeProof");
  const store = storeAddress(claim.payload.storeUrl || "");
  // Asked for before proof was needed, or for another store: look for the code now. Nothing is read first.
  if (claim.payload.proof?.host !== store.host) {
    const proof = await findStoreProof(merchant.id, store);
    if (!proof) throw new ImportProblem("not_proven");
    if (await storeTaken(db, merchant.id, store.host))
      throw new ImportProblem("taken");
    claim.payload.proof = proof;
  }
  const { readPublicStore } = await import("./scraper");
  const reading = await readPublicStore(store.origin, {
    currency: merchant.country === "NZ" ? "NZD" : "AUD",
    onProgress: progress.report,
  });
  await progress.settled();
  const summary = await save(store.host, reading.products, {
    leftOut: reading.leftOut,
  });
  const { fetchStorefrontImage } = await import("./storefrontImage");
  const logoUrl = await fetchStorefrontImage(store.origin);
  if (logoUrl)
    await db
      .update(suppliers)
      .set({ logoUrl, websiteUrl: store.origin })
      .where(eq(suppliers.merchantId, merchant.id));
  return summary;
}

async function runJob(claim: Claim): Promise<void> {
  const db = await getDb();
  if (!db) throw new ImportProblem("unavailable");
  // Every earlier try was cut off before it could say why.
  if (claim.tries > MAX_TRIES) throw new ImportProblem("stopped");
  const merchant = await db.query.merchants.findFirst({
    where: eq(merchants.id, Number(claim.payload.merchantId)),
  });
  if (!merchant || merchant.status === "suspended")
    throw new ImportProblem("stopped");
  if (claim.eventType === "shopify_stock_sync") {
    const { syncShopifyStock } = await import("./shopifyStockSync");
    await syncShopifyStock(merchant.id);
  } else {
    const { skipped, ...counts } = await runImport(claim, merchant);
    claim.payload.result = { ...counts, skippedCount: skipped.length };
    claim.payload.skipped = skipped
      .slice(0, MAX_SKIPPED)
      .map(item => ({ title: item.title.slice(0, 80), reason: item.reason }));
    delete claim.payload.progress;
    if (claim.eventType === "shopify_catalogue_sync") {
      const { clearShopifyRefusal } = await import("./shopifyConnectionState");
      await clearShopifyRefusal(merchant.id);
    }
  }
}

/** Only one problem here is worth another try: a store, or our own database, that did not answer. */
function mayRetry(error: unknown): boolean {
  if (error instanceof ImportProblem) return IMPORT_PROBLEMS[error.code].retry;
  const problem = (error as { problem?: unknown })?.problem;
  return typeof problem === "string" ? problem === "unavailable" : true;
}
/** A code or a fixed sentence. A database error can repeat what was being saved, so it is never kept. */
const storedReason = (error: unknown) =>
  error instanceof ImportProblem ||
  (error as Error)?.name === "ShopifyConnectionError"
    ? (error as Error).message.slice(0, 200)
    : "import:unexpected";

async function finishJob(claim: Claim, error?: unknown) {
  const final = !error || claim.tries >= MAX_TRIES || !mayRetry(error);
  await withDatabaseTransaction(async db => {
    const merchantId = Number(claim.payload.merchantId);
    const [merchant] = await db
      .select()
      .from(merchants)
      .where(eq(merchants.id, merchantId))
      .for("update");
    await holdJob(db, claim);
    await db
      .update(notificationOutbox)
      .set({
        status: error ? "failed" : "sent",
        attemptCount: error && final ? OUTBOX_MAX_ATTEMPTS : claim.tries,
        lastError: error ? storedReason(error) : null,
        nextAttemptAt:
          error && !final
            ? mysql(Date.now() + 60_000 * 4 ** (claim.tries - 1))
            : null,
        payloadJson: JSON.stringify(claim.payload),
        updatedAt: mysql(Date.now()),
      })
      .where(mine(claim));
    if (
      error &&
      final &&
      claim.eventType !== "shopify_stock_sync" &&
      merchant &&
      merchant.status !== "suspended" &&
      // a refusal has its own alert, except while there is no way to reconnect
      !(isRefused(error) && secretBoxAvailable())
    )
      await tellCatalogueProblem(db, {
        merchant,
        problem: "import_failed",
        dedupeKey: `import-${claim.id}`,
      });
  });
  if (error && isRefused(error)) {
    const { tellShopifyRefused } = await import("./shopifyConnectionState");
    await tellShopifyRefused(Number(claim.payload.merchantId));
  }
}
const isRefused = (error: unknown) =>
  (error as { problem?: unknown })?.problem === "rejected";

let running = false;
let timer: ReturnType<typeof setInterval> | undefined;

/** Runs the jobs that are due, one at a time, and says how many. It never overlaps itself. */
export async function runCatalogueJobs(): Promise<number> {
  if (running) return 0;
  running = true;
  let ran = 0;
  try {
    for (; ran < 10; ran++) {
      const claim = await claimJob();
      if (!claim) break;
      let error: unknown;
      try {
        await runJob(claim);
      } catch (caught) {
        error = caught ?? new ImportProblem("unavailable");
      }
      try {
        if (error instanceof JobLost) continue;
        if (error)
          console.error(
            `[Catalogue] Job ${claim.id} (${claim.eventType}) stopped: ${storedReason(error)}`
          );
        await finishJob(claim, error);
      } catch (caught) {
        // the row keeps its lease, so the job is looked at again when that runs out
        if (!(caught instanceof JobLost))
          console.error(`[Catalogue] Job ${claim.id} could not be closed.`);
      }
    }
  } catch {
    console.error("[Catalogue] The job queue could not be read.");
  } finally {
    running = false;
  }
  return ran;
}

/** Called once by startOutboxWorker. */
export function startCatalogueWorker(): void {
  if (timer) return;
  timer = setInterval(() => void runCatalogueJobs(), 5000);
  timer.unref();
}

export type ImportStatus = {
  /** "syncing" covers waiting, working and waiting to try again. Older apps know only these four. */
  status: "idle" | "syncing" | "complete" | "failed";
  count: number;
  message?: string;
  error?: string;
  jobId?: number;
  source?: "address" | "shopify";
  stage?: "queued" | "reading" | "saving" | "retrying";
  /** Missing while the size of the store is not known yet. */
  percent?: number;
  result?: JobPayload["result"];
  skipped?: JobPayload["skipped"];
};

/** A supplier's latest import, or the one named, from its saved row: it survives a restart. */
export async function importStatus(
  db: NotifyDb,
  merchantId: number,
  jobId?: number
): Promise<ImportStatus> {
  const [row] = await db
    .select()
    .from(notificationOutbox)
    .where(
      and(
        inArray(notificationOutbox.eventType, [
          "public_catalogue_import",
          "shopify_catalogue_sync",
        ]),
        jobId ? eq(notificationOutbox.id, jobId) : undefined,
        sql`JSON_EXTRACT(${notificationOutbox.payloadJson}, '$.merchantId') = ${merchantId}`
      )
    )
    .orderBy(desc(notificationOutbox.id))
    .limit(1);
  if (!row)
    return jobId
      ? {
          status: "failed",
          count: 0,
          error: "We could not find that import. Start a new one.",
        }
      : { status: "idle", count: 0 };
  const { progress, result, skipped } = readPayload(row);
  const about = {
    jobId: row.id,
    source:
      row.eventType === "shopify_catalogue_sync"
        ? ("shopify" as const)
        : ("address" as const),
  };
  if (row.status === "sent") {
    const count = result ? result.created + result.updated : 0;
    return {
      ...about,
      status: "complete",
      count,
      percent: 100,
      message: result
        ? `${count} ${count === 1 ? "product" : "products"} imported.`
        : "Your last import finished.",
      result,
      skipped,
    };
  }
  if (row.status === "failed" && (row.attemptCount || 0) >= OUTBOX_MAX_ATTEMPTS)
    return {
      ...about,
      status: "failed",
      count: 0,
      error: importFailureText(row.lastError),
    };
  if (row.status === "failed")
    return {
      ...about,
      status: "syncing",
      stage: "retrying",
      count: 0,
      message: "The store did not answer. We will try again in a few minutes.",
    };
  if (!progress)
    return {
      ...about,
      status: "syncing",
      stage: "queued",
      count: 0,
      message: "Your import is about to start.",
    };
  return progress.stage === "reading"
    ? {
        ...about,
        status: "syncing",
        stage: "reading",
        count: progress.done,
        message: progress.done
          ? `Reading the store: ${progress.done} products so far.`
          : "Reading the store.",
      }
    : {
        ...about,
        status: "syncing",
        stage: "saving",
        count: progress.done,
        percent: progress.total
          ? Math.round((progress.done / progress.total) * 100)
          : undefined,
        message: `Saving ${progress.done} of ${progress.total} products.`,
      };
}
