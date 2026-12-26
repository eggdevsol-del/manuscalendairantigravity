/** A supplier asking for their store to be imported from its public address. */
import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { merchants, notificationOutbox } from "../../drizzle/schema";
import { queueCatalogueJob, readPayload } from "./catalogueJobs";
import { getDb, withDatabaseTransaction } from "./core";
import { importFailureText, ImportProblem } from "./importFailure";
import {
  findStoreProof,
  provenHosts,
  RIGHTS_VERSION,
  storeAddress,
  storeProofCode,
  storeTaken,
  type StoreProof,
} from "./storeProof";

const IMPORTS_A_DAY = 10;
const CHECKS_A_MINUTE = 6;
const checks = new Map<number, number[]>();

const refused = (error: unknown) =>
  error instanceof ImportProblem
    ? new TRPCError({
        code: "BAD_REQUEST",
        message: importFailureText(error.message),
      })
    : error;

async function supplier(userId: string) {
  const db = await getDb();
  if (!db) throw new Error("Database connection failed");
  const merchant = await db.query.merchants.findFirst({
    where: eq(merchants.userId, userId),
  });
  if (!merchant)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Supplier account not found.",
    });
  if (merchant.status === "suspended")
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This store is suspended.",
    });
  return { db, merchant };
}

/** The code this supplier puts on that store, and whether they have already done it. */
export async function storeProofSteps(userId: string, storeUrl: string) {
  try {
    const { db, merchant } = await supplier(userId);
    const store = storeAddress(storeUrl);
    return {
      host: store.host,
      storeUrl: store.origin,
      code: storeProofCode(merchant.id, store.host),
      proven: (await provenHosts(db, merchant)).has(store.host),
    };
  } catch (error) {
    throw refused(error);
  }
}

export async function requestStoreImport(
  userId: string,
  input: { storeUrl: string; confirmsRights?: boolean }
) {
  try {
    const { db, merchant } = await supplier(userId);
    const store = storeAddress(input.storeUrl);
    let proof: StoreProof | null = (await provenHosts(db, merchant)).has(
      store.host
    )
      ? { host: store.host, method: "earlier", at: new Date().toISOString() }
      : null;
    if (!proof) {
      const now = Date.now();
      const recent = (checks.get(merchant.id) || []).filter(
        at => at > now - 60_000
      );
      if (recent.length >= CHECKS_A_MINUTE)
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Wait a minute, then check your store again.",
        });
      checks.set(merchant.id, [...recent, now]);
      proof = await findStoreProof(merchant.id, store);
    }
    if (!proof)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Show that this store is yours first. Put ${storeProofCode(merchant.id, store.host)} on its homepage or in a DNS TXT record, then try again. Changes can take a few minutes to show.`,
      });
    if (input.confirmsRights)
      proof.rights = { version: RIGHTS_VERSION, userId };

    return await withDatabaseTransaction(async tx => {
      await tx
        .select({ id: merchants.id })
        .from(merchants)
        .where(eq(merchants.id, merchant.id))
        .for("update");
      if (await storeTaken(tx, merchant.id, store.host))
        throw new ImportProblem("taken");
      const [today] = await tx
        .select({ count: sql<number>`COUNT(*)` })
        .from(notificationOutbox)
        .where(
          and(
            eq(notificationOutbox.eventType, "public_catalogue_import"),
            sql`JSON_EXTRACT(${notificationOutbox.payloadJson}, '$.merchantId') = ${merchant.id}`,
            sql`${notificationOutbox.createdAt} > NOW() - INTERVAL 1 DAY`
          )
        );
      if (Number(today?.count) >= IMPORTS_A_DAY)
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "You have imported enough for today. Try again tomorrow.",
        });
      const job = await queueCatalogueJob(tx, {
        eventType: "public_catalogue_import",
        merchantId: merchant.id,
        details: { storeUrl: store.origin, proof },
      });
      if (job.alreadyQueued) {
        const [row] = await tx
          .select()
          .from(notificationOutbox)
          .where(eq(notificationOutbox.id, job.jobId));
        if (row && readPayload(row).storeUrl !== store.origin)
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "Another store is being imported. Wait for it to finish first.",
          });
      }
      return { queued: true, ...job, storeUrl: store.origin };
    });
  } catch (error) {
    throw refused(error);
  }
}
