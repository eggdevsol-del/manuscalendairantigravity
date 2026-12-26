import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Action, ActionLink, Panel, Row, Status } from "../design/primitives";
import { DetailsSheet } from "./DetailsSheet";
import { ImportProgressSheet } from "./ImportProgressSheet";

function CopyCode({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => setState("idle"), [text]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  };
  return (
    <Action tone="secondary" onClick={() => void copy()}>
      <span aria-live="polite">
        {state === "copied"
          ? "Copied"
          : state === "failed"
            ? "Could not copy. Select the code instead."
            : "Copy code"}
      </span>
    </Action>
  );
}

/** Copying products from the public address of a Shopify or WooCommerce store, once it is shown to be theirs. */
export function StoreAddressImport({
  initialUrl = "",
}: {
  initialUrl?: string;
}) {
  const utils = trpc.useUtils();
  const [storeUrl, setStoreUrl] = useState(initialUrl);
  const [rights, setRights] = useState(false);
  const [jobId, setJobId] = useState<number>();
  const [progressOpen, setProgressOpen] = useState(false);
  const steps = trpc.catalogue.storeProofSteps.useMutation();
  const start = trpc.catalogue.importStore.useMutation({
    onSuccess: job => {
      setJobId(job.jobId);
      setProgressOpen(true);
    },
  });
  const progress = trpc.merchantAuth.getSyncStatus.useQuery(
    { jobId: jobId! },
    {
      enabled: !!jobId,
      refetchInterval: query =>
        ["complete", "failed"].includes(query.state.data?.status || "")
          ? false
          : 2000,
    }
  );
  const now = progress.data;
  useEffect(() => {
    if (now?.status !== "complete") return;
    void utils.storefront.getProducts.invalidate();
    void utils.catalogue.needsCount.invalidate();
    void utils.merchantAuth.getDashboardStats.invalidate();
  }, [now?.status, utils]);
  const store = steps.data;

  return (
    <div className="v3-stack">
      <p>
        For Shopify and WooCommerce stores. Tattoi copies the products anyone
        can see there. Prices, delivery and stock stay yours to set here.
      </p>
      <form
        className="v3-form"
        onSubmit={e => {
          e.preventDefault();
          start.reset();
          setJobId(undefined);
          steps.mutate({ storeUrl: storeUrl.trim() });
        }}
      >
        <label>
          Store address
          <input
            required
            value={storeUrl}
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            placeholder="yourstore.com.au"
            onChange={e => {
              setStoreUrl(e.target.value);
              steps.reset();
            }}
          />
        </label>
        {steps.error && <p role="alert">{steps.error.message}</p>}
        {!store && (
          <Action type="submit" disabled={steps.isPending}>
            {steps.isPending ? "One moment…" : "Continue"}
          </Action>
        )}
      </form>
      {store && (
        <form
          className="v3-form"
          onSubmit={e => {
            e.preventDefault();
            if (rights)
              start.mutate({ storeUrl: store.storeUrl, confirmsRights: true });
          }}
        >
          {store.proven ? (
            <Panel>
              <Row
                title={store.host}
                detail="You have shown this store is yours."
                trailing={<Status tone="success">Yours</Status>}
              />
            </Panel>
          ) : (
            <Panel>
              <h3>Show that {store.host} is yours</h3>
              <p>
                Put this code on your store’s homepage. The footer is fine. You
                can take it off once the import has started.
              </p>
              <p>
                <code>{store.code}</code>
              </p>
              <CopyCode text={store.code} />
              <DetailsSheet title="Use your domain settings instead">
                <p>
                  Where you manage {store.host}, add a TXT record with this code
                  as its value. Use the name @, or _tattoi if @ is taken. It can
                  take up to an hour to show.
                </p>
                <p>
                  <code>{store.code}</code>
                </p>
              </DetailsSheet>
            </Panel>
          )}
          <div className="v3-check-list">
            <label>
              <input
                type="checkbox"
                checked={rights}
                onChange={e => setRights(e.target.checked)}
              />
              This is my store, and I may use its product names, words and
              photos on Tattoi.
            </label>
          </div>
          {start.error && <p role="alert">{start.error.message}</p>}
          <Action type="submit" disabled={!rights || start.isPending}>
            {start.isPending
              ? "Checking your store…"
              : store.proven
                ? "Import products"
                : "Check code and import"}
          </Action>
        </form>
      )}
      <p className="v3-muted">
        Stock is not kept in step with a store address. Connect Shopify if you
        want its sales to lower your stock here.
      </p>
      <ImportProgressSheet
        open={progressOpen}
        onClose={() => setProgressOpen(false)}
        kind="store"
        task={now?.message || "Your import is about to start."}
        percent={now?.percent}
        complete={now?.status === "complete"}
        error={
          progress.error?.message ||
          (now?.status === "failed" ? now.error : undefined)
        }
        detail={
          now?.status === "complete"
            ? "Next, choose what to sell."
            : "You can leave this page. The import carries on."
        }
      />
      {jobId && now?.status !== "complete" && (
        <Panel>
          <p role={now?.status === "failed" ? "alert" : "status"}>
            {now?.status === "failed"
              ? now.error
              : now?.message || "Your import is about to start."}
          </p>
          {now?.status !== "failed" && (
            <Action tone="secondary" onClick={() => setProgressOpen(true)}>
              View progress
            </Action>
          )}
        </Panel>
      )}
      {now?.status === "complete" && <ImportOutcome outcome={now} />}
    </div>
  );
}

type Outcome = {
  message?: string;
  result?: {
    created: number;
    updated: number;
    hidden: number;
    needCount: number;
    skippedCount: number;
  };
  skipped?: { title: string; reason: string }[];
};
const products = (n: number) => `${n} ${n === 1 ? "product" : "products"}`;

/** What an import did, in numbers, and each product or option it left out with why. */
export function ImportOutcome({ outcome }: { outcome: Outcome }) {
  const { result, skipped = [] } = outcome;
  return (
    <Panel>
      <h3>{outcome.message || "Import finished"}</h3>
      {result && (
        <>
          {!!result.created && (
            <p>{products(result.created)} added, hidden for now.</p>
          )}
          {!!result.updated && (
            <p>
              {products(result.updated)} updated. Your prices, delivery and
              stock did not change.
            </p>
          )}
          {!!result.hidden && (
            <p>
              {products(result.hidden)} hidden, because the store no longer
              lists them.
            </p>
          )}
          {!!result.needCount && (
            <p>
              The store does not say how many it has of {result.needCount}{" "}
              {result.needCount === 1 ? "option" : "options"}. You will set that
              before they go on sale.
            </p>
          )}
          {!!result.skippedCount && (
            <DetailsSheet title={`${result.skippedCount} ${result.skippedCount === 1 ? "item" : "items"} left out`}>
              {skipped.map((item, index) => (
                <Row key={index} title={item.title} detail={item.reason} />
              ))}
              {result.skippedCount > skipped.length && (
                <p>And {result.skippedCount - skipped.length} more.</p>
              )}
            </DetailsSheet>
          )}
        </>
      )}
      <ActionLink href="/merchant/products" tone="primary">
        Choose what to sell
      </ActionLink>
    </Panel>
  );
}
