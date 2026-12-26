import { useState } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import {
  Action,
  ActionLink,
  Feedback,
  Panel,
  Row,
  Status,
} from "../design/primitives";
import "./shopify-connect.css";

export const SHOPIFY_SCOPES = "read_products,read_inventory";
const DEV_DASHBOARD_HELP =
  "https://help.shopify.com/en/manual/apps/install-setup-apps";

function CopyScopes() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(SHOPIFY_SCOPES);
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
            ? "Could not copy. Select the text instead."
            : "Copy scopes"}
      </span>
    </Action>
  );
}

function Steps() {
  return (
    <Panel>
      <h3>Make your Shopify app</h3>
      <p>
        Shopify needs you to make a small private app for your own store. You do
        this once, on a computer, signed in as the store owner.
      </p>
      <ol className="v3-numbered">
        <li>
          In your Shopify admin open Settings, then Apps, then Develop apps. If
          the Dev Dashboard does not open, choose Build apps in Dev Dashboard.
        </li>
        <li>
          Choose Create app, then Start from Dev Dashboard. Name it Tattoi and
          choose Create.
        </li>
        <li>
          Make a version. Leave App URL as it is and the redirect addresses
          empty. In Scopes, paste <code>{SHOPIFY_SCOPES}</code>, then choose
          Release.
          <CopyScopes />
        </li>
        <li>
          Open the app and choose Install app. Pick your store, then choose
          Install.
        </li>
        <li>
          Open the app’s Settings. Copy the Client ID and Client secret into the
          form below.
        </li>
      </ol>
      <p className="v3-muted">
        This lets Tattoi read your products and stock. It cannot change anything
        in your Shopify store or see your customers.
      </p>
      <a href={DEV_DASHBOARD_HELP} target="_blank" rel="noreferrer">
        Shopify’s help on making an app
      </a>
    </Panel>
  );
}

function ConnectForm({
  startDomain,
  onDone,
}: {
  startDomain: string;
  onDone: () => void;
}) {
  const [older, setOlder] = useState(false);
  const [domain, setDomain] = useState(startDomain);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const connect = trpc.shopifyConnection.connect.useMutation({
    onSuccess: () => {
      setSecret("");
      setClientId("");
      onDone();
    },
  });
  return (
    <>
      {!older && <Steps />}
      <form
        className="v3-form"
        onSubmit={e => {
          e.preventDefault();
          connect.mutate(
            older
              ? { shopUrl: domain.trim(), accessToken: secret.trim() }
              : {
                  shopUrl: domain.trim(),
                  clientId: clientId.trim(),
                  clientSecret: secret.trim(),
                }
          );
        }}
      >
        <fieldset disabled={connect.isPending}>
          <label>
            Store domain
            <input
              required
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={domain}
              onChange={e => setDomain(e.target.value)}
              placeholder="your-store.myshopify.com"
            />
          </label>
          <p className="v3-muted">
            It ends in myshopify.com. Find it in your Shopify admin under
            Settings, then Domains.
          </p>
          {!older && (
            <label>
              Client ID
              <input
                required
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={clientId}
                onChange={e => setClientId(e.target.value)}
              />
            </label>
          )}
          <label>
            {older ? "Admin API access token" : "Client secret"}
            <input
              type="password"
              required
              autoComplete="off"
              value={secret}
              onChange={e => setSecret(e.target.value)}
            />
          </label>
          {older && (
            <p className="v3-muted">
              Only for an app you made in Shopify admin before 2026. The app
              needs permission to read products and stock.
            </p>
          )}
          {connect.error && <p role="alert">{connect.error.message}</p>}
          <Action type="submit">
            {connect.isPending ? "Checking with Shopify…" : "Connect store"}
          </Action>
          <Action
            tone="quiet"
            onClick={() => {
              setOlder(!older);
              setSecret("");
              connect.reset();
            }}
          >
            {older ? "Use a Client ID and secret" : "I have an older token"}
          </Action>
        </fieldset>
      </form>
    </>
  );
}

/** Restocking is the supplier's own choice: Tattoi only ever lowers a count by itself. */
function StockFromShopify({ checks }: { checks: boolean }) {
  const [entered, setEntered] = useState(false);
  const utils = trpc.useUtils();
  const take = trpc.shopifyConnection.useShopifyCount.useMutation({
    onSuccess: () => void utils.storefront.getProducts.invalidate(),
  });
  return (
    <Panel>
      <h3>Stock</h3>
      <p>
        {checks
          ? "About every 15 minutes, Tattoi lowers its stock if Shopify has less. It never raises stock by itself."
          : "Tattoi does not change its stock by itself when Shopify changes."}{" "}
        Orders from Tattoi do not lower your Shopify stock, so enter each one in
        Shopify yourself.
      </p>
      <p>
        After you restock, use Shopify’s count to update Tattoi. Items in open
        checkouts stay held. Options without an exact count in Shopify are left
        as they are.
      </p>
      <div className="v3-form">
        <div className="v3-check-list">
          <label>
            <input
              type="checkbox"
              checked={entered}
              disabled={take.isPending}
              onChange={e => setEntered(e.target.checked)}
            />
            My paid Tattoi orders are already in Shopify
          </label>
        </div>
      </div>
      {!entered && (
        <p className="v3-muted">
          If this is not ticked, items in paid orders you have not sent are
          taken off Shopify’s count.
        </p>
      )}
      <Action
        tone="secondary"
        disabled={take.isPending}
        onClick={() => take.mutate({ ordersEntered: entered })}
      >
        {take.isPending ? "Reading Shopify…" : "Use Shopify’s count"}
      </Action>
      {take.error && <p role="alert">{take.error.message}</p>}
      {take.data && !take.isPending && (
        <p role="status">
          {take.data.checked === 0
            ? "No imported options have an exact count in Shopify, so nothing changed."
            : take.data.changed === 0
              ? "Your stock already matches."
              : `Stock updated for ${take.data.changed} ${take.data.changed === 1 ? "option" : "options"}.`}
        </p>
      )}
    </Panel>
  );
}

/** Connect, check and disconnect a Shopify store. */
export function ShopifyConnect() {
  const [path] = useLocation();
  const status = trpc.shopifyConnection.status.useQuery();
  const utils = trpc.useUtils();
  const [edit, setEdit] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const check = trpc.shopifyConnection.check.useMutation({
    onSuccess: () => void status.refetch(),
  });
  const refresh = () => {
    void status.refetch();
    void utils.merchantAuth.getMerchantProfile.invalidate();
  };
  const disconnect = trpc.shopifyConnection.disconnect.useMutation({
    onSuccess: () => {
      setLeaving(false);
      setEdit(false);
      check.reset();
      refresh();
    },
  });
  if (!status.data)
    return (
      <Feedback
        loading={status.isLoading}
        error={status.error}
        onRetry={() => status.refetch()}
      />
    );
  const { available, connected, domain, needsReconnect, stockChecks } =
    status.data;
  const broken = needsReconnect || check.data?.working === false;
  return (
    <>
      {connected && (
        <Panel tone={broken ? "attention" : "plain"}>
          <Row
            title={domain || "Shopify store"}
            trailing={
              <Status tone={broken ? "warning" : "success"}>
                {broken ? "Needs attention" : "Connected"}
              </Status>
            }
          />
          {needsReconnect && !check.data && (
            <p role="alert">
              Tattoi cannot use this connection, so it cannot read your products
              or stock.
              {available && " Check it, or connect your store again."}
            </p>
          )}
          {check.data && (
            <p role={check.data.working ? "status" : "alert"}>
              {check.data.message}
            </p>
          )}
          {(check.error || disconnect.error) && (
            <p role="alert">{(check.error || disconnect.error)?.message}</p>
          )}
          {leaving ? (
            <>
              <p>
                Tattoi will forget your details and stop reading your store.
                Your products, stock and orders in Tattoi stay as they are. To
                remove the app too, uninstall it in Shopify.
              </p>
              <div className="v3-inline">
                <Action
                  tone="danger"
                  disabled={disconnect.isPending}
                  onClick={() => disconnect.mutate()}
                >
                  {disconnect.isPending ? "Disconnecting…" : "Disconnect"}
                </Action>
                <Action tone="secondary" onClick={() => setLeaving(false)}>
                  Keep connected
                </Action>
              </div>
            </>
          ) : (
            <div className="v3-inline">
              <Action
                tone="secondary"
                disabled={check.isPending}
                onClick={() => check.mutate()}
              >
                {check.isPending ? "Checking…" : "Check connection"}
              </Action>
              {available && (
                <Action tone="quiet" onClick={() => setEdit(!edit)}>
                  {edit ? "Cancel" : "Connect again"}
                </Action>
              )}
              <Action tone="quiet" onClick={() => setLeaving(true)}>
                Disconnect store
              </Action>
            </div>
          )}
        </Panel>
      )}
      {!available && (
        <Panel>
          <p>
            {connected
              ? "Changing your Shopify connection is not available yet."
              : "Connecting Shopify is not available yet."}{" "}
            You can still add your products another way.
          </p>
          {path !== "/merchant/import" && (
            <ActionLink href="/merchant/import">
              Other ways to add products
            </ActionLink>
          )}
        </Panel>
      )}
      {available && (!connected || edit) && (
        <ConnectForm
          startDomain={domain || ""}
          onDone={() => {
            setEdit(false);
            check.reset();
            refresh();
          }}
        />
      )}
      {connected && !broken && <StockFromShopify checks={stockChecks} />}
    </>
  );
}
