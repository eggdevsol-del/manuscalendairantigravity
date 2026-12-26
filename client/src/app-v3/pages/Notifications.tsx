import { OfferNotificationPreferences } from "../components/Offers";
import { useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import { useAuth } from "@/_core/hooks/useAuth";
import { useWebPush } from "@/hooks/useWebPush";
import { trpc } from "@/lib/trpc";
import { isNativeApp } from "@/lib/platform";
import { needsHomeScreen } from "@/lib/webAlerts";
import { SheetShell } from "@/components/ui/overlays/sheet-shell";
import {
  Action,
  Feedback,
  Panel,
  Row,
  Screen,
  Section,
  Status,
} from "../design/primitives";
import {
  Bell,
  CalendarCheck,
  CreditCard,
  MessageCircle,
  Package,
  Tag,
} from "lucide-react";
import { LiveStage } from "../design/live";
type Template = inferRouterOutputs<AppRouter>["notifications"]["list"][number];
const kinds = {
  confirmation: "Confirmation",
  reminder: "Reminder",
  follow_up: "Follow-up",
  birthday: "Birthday",
  promotional: "Promotional",
  aftercare: "Aftercare",
  preparation: "Preparation",
  custom: "Custom",
};
export default function Notifications() {
  const { user } = useAuth();
  const artist = user?.role === "artist" || user?.role === "admin";
  const supplier = user?.role === "merchant";
  return (
    <Screen
      title="Notifications"
      subtitle={
        supplier
          ? "Stay up to date with your store"
          : "Stay up to date with your bookings"
      }
      back={supplier ? "/account-settings" : "/settings"}
    >
      <DeviceNotifications
        kind={supplier ? "supplier" : artist ? "artist" : "client"}
      />
      {user?.role === "client" && <OfferNotificationPreferences />}
      {artist && <Templates />}
    </Screen>
  );
}
type Kind = keyof typeof SAMPLES;
function DeviceNotifications({ kind }: { kind: Kind }) {
  const push = useWebPush();
  const active = push.status === "granted" && !!push.subscription;
  return (
    <Section title="This device">
      <LockPreview on={active} kind={kind} />
      <Panel>
        <div className="v3-inline">
          <h2>Push notifications</h2>
          <Status tone={active ? "success" : "neutral"}>
            {active ? "On" : push.status === "loading" ? "Checking…" : "Off"}
          </Status>
        </div>
        <p>
          {kind === "supplier"
            ? "New orders, low stock and messages, even when you’re away from the app."
            : "Booking updates and messages, even when you’re away from the app."}
        </p>
        {push.needsTap && (
          <p>
            Notifications were on here, but this device has stopped getting
            them. Turn them on again to get them back.
          </p>
        )}
        {push.status === "denied" ? (
          <p>
            Notifications are blocked. Allow them in your{" "}
            {isNativeApp() ? "phone’s" : "browser or device"} settings, then
            reopen the app.
          </p>
        ) : push.status === "unsupported" &&
          !isNativeApp() &&
          needsHomeScreen() ? (
          <HomeScreenSteps />
        ) : push.status === "unsupported" ? (
          <p>
            {isNativeApp()
              ? "Notifications aren’t available in this version of the app yet."
              : "This browser can’t show notifications. Try updating it. On an iPhone or iPad, that means iOS 16.4 or later."}
          </p>
        ) : !active ? (
          <Action
            disabled={push.isSubscribing || push.status === "loading"}
            onClick={() => push.subscribe()}
          >
            {push.isSubscribing ? "Turning on…" : "Turn on notifications"}
          </Action>
        ) : (
          <>
            <Action
              tone="secondary"
              disabled={push.isTesting || push.isTurningOff}
              onClick={() => push.sendTestPush()}
            >
              {push.isTesting ? "Sending…" : "Send a test to me"}
            </Action>
            <Action
              tone="quiet"
              disabled={push.isTurningOff}
              onClick={() => push.turnOff()}
            >
              {push.isTurningOff ? "Turning off…" : "Turn off on this device"}
            </Action>
          </>
        )}
      </Panel>
    </Section>
  );
}
/** An iPhone or iPad only lets a website send notifications once it is on the Home Screen. */
function HomeScreenSteps() {
  return (
    <>
      <p>
        On an iPhone or iPad, notifications work once Tattoi is on your Home
        Screen:
      </p>
      <ol>
        <li>Tap Share in your browser.</li>
        <li>Choose Add to Home Screen.</li>
        <li>Open Tattoi from its new icon and sign in.</li>
        <li>Come back to this page and turn on notifications.</li>
      </ol>
      <p>This needs iOS 16.4 or later.</p>
    </>
  );
}
const SAMPLES = {
  artist: [
    [MessageCircle, "Mia Chen", "Could we add a few more leaves around the elbow?"],
    [CalendarCheck, "New request", "Elena asked about a half sleeve"],
    [CreditCard, "Deposit paid", "Maya paid her deposit for 3 Nov"],
  ],
  client: [
    [MessageCircle, "Rory Vale", "Your design is ready to look at"],
    [CalendarCheck, "Quote ready", "Pick a time for your half sleeve"],
    [CreditCard, "Payment requested", "The balance for your sitting on 3 Nov"],
  ],
  supplier: [
    [Package, "New order", "2 items to pack"],
    [Tag, "Running low", "Black ink 30 ml: 3 left"],
    [MessageCircle, "Rory Vale", "Do you have this in a larger size?"],
  ],
} as const;
/** Your lock screen as it will look: alerts arrive when push is on, and nothing does when it's off. */
function LockPreview({ on, kind }: { on: boolean; kind: Kind }) {
  const now = new Date();
  return (
    <LiveStage
      className="iosm-lockprev"
      label={on ? "Lock screen with Tattoi alerts arriving" : "Lock screen with no Tattoi alerts"}
    >
      <span className="iosm-lp-time">
        {now
          .toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })
          .replace(/\s?(am|pm)/i, "")}
      </span>
      <span className="iosm-lp-date">
        {now.toLocaleDateString("en-AU", {
          weekday: "long",
          day: "numeric",
          month: "long",
        })}
      </span>
      <span className="iosm-lp-stack">
        {on ? (
          SAMPLES[kind].map(([Icon, title, body], i) => (
            <span className="iosm-lp-note" key={title} style={{ ["--i" as string]: i }}>
              <i>
                <Icon />
              </i>
              <span>
                <b>{title}</b>
                {body}
              </span>
              <small>now</small>
            </span>
          ))
        ) : (
          <span className="iosm-lp-note empty">
            <i>
              <Bell />
            </i>
            <span>
              <b>Nothing will come through</b>
              {kind === "supplier"
                ? "Turn on notifications to see orders and messages here"
                : "Turn on notifications to see bookings and messages here"}
            </span>
          </span>
        )}
      </span>
    </LiveStage>
  );
}
function Templates() {
  const query = trpc.notifications.list.useQuery();
  const [selected, setSelected] = useState<Template | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Section
      title="Saved message templates"
      action={<Action onClick={() => setSelected("new")}>Add template</Action>}
    >
      <p className="v3-muted">
        Prepare reusable wording for your client communications. Saving a
        template does not schedule a delivery.
      </p>
      <Feedback
        loading={query.isLoading}
        error={query.error}
        onRetry={() => query.refetch()}
      />
      {query.data?.map(t => (
        <Row
          key={t.id}
          title={t.title}
          detail={
            kinds[t.templateType] + " · " + (t.enabled ? "Enabled" : "Disabled")
          }
          onClick={() => setSelected(t)}
        />
      ))}
      {!query.isLoading && !query.error && !query.data?.length && (
        <Feedback empty="Add your first template for confirmations, preparation or aftercare." />
      )}
      <SheetShell
        isOpen={selected !== null}
        onClose={() => {
          if (!busy) setSelected(null);
        }}
        title={selected === "new" ? "Add template" : "Edit template"}
      >
        {selected && (
          <TemplateEditor
            key={selected === "new" ? "new" : selected.id}
            template={selected === "new" ? undefined : selected}
            onBusy={setBusy}
            onSaved={() => {
              setSelected(null);
              void query.refetch();
            }}
          />
        )}
      </SheetShell>
    </Section>
  );
}
function TemplateEditor({
  template,
  onSaved,
  onBusy,
}: {
  template?: Template;
  onSaved: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const [draft, setDraft] = useState({
    templateType: template?.templateType || "confirmation",
    title: template?.title || "",
    content: template?.content || "",
    timing: template?.timing || "",
    enabled: template ? !!template.enabled : true,
  });
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const create = trpc.notifications.create.useMutation();
  const update = trpc.notifications.update.useMutation();
  const remove = trpc.notifications.delete.useMutation();
  const busy = create.isPending || update.isPending || remove.isPending;
  async function save(deleting = false) {
    if (busy) return;
    onBusy(true);
    setError("");
    try {
      if (deleting && template) await remove.mutateAsync(template.id);
      else if (template)
        await update.mutateAsync({ ...draft, id: template.id });
      else await create.mutateAsync(draft);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save. Try again.");
    } finally {
      onBusy(false);
    }
  }
  return (
    <form
      className="v3-form"
      onSubmit={e => {
        e.preventDefault();
        void save();
      }}
    >
      <LiveStage
        className={`iosm-msgprev${draft.enabled ? "" : " off"}`}
        label="How this message reads"
      >
        <small>
          {kinds[draft.templateType as keyof typeof kinds]}
          {draft.timing ? ` · ${draft.timing}` : ""}
          {draft.enabled ? "" : " · disabled"}
        </small>
        <span className="iosm-lp-note">
          <i>
            <MessageCircle />
          </i>
          <span>
            <b>{draft.title || "Your title"}</b>
            {draft.content || "Start typing your message to see it here."}
          </span>
          <small>now</small>
        </span>
      </LiveStage>
      <label>
        Purpose
        <select
          aria-label="Purpose"
          value={draft.templateType}
          onChange={e =>
            setDraft({
              ...draft,
              templateType: e.target.value as Template["templateType"],
            })
          }
        >
          {Object.entries(kinds).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Title
        <input
          required
          value={draft.title}
          onChange={e => setDraft({ ...draft, title: e.target.value })}
        />
      </label>
      <label>
        Message
        <textarea
          required
          rows={6}
          value={draft.content}
          onChange={e => setDraft({ ...draft, content: e.target.value })}
        />
      </label>
      <label>
        Timing note
        <input
          value={draft.timing}
          onChange={e => setDraft({ ...draft, timing: e.target.value })}
          placeholder="For example, 24 hours before"
        />
      </label>
      <label className="v3-inline">
        <input
          type="checkbox"
          style={{ width: "auto", minHeight: 0 }}
          checked={draft.enabled}
          onChange={e => setDraft({ ...draft, enabled: e.target.checked })}
        />
        Enable template
      </label>
      {error && <p role="alert">{error}</p>}
      <Action type="submit" disabled={busy}>
        {busy ? "Saving…" : "Save template"}
      </Action>
      {template &&
        (confirmDelete ? (
          <Panel>
            <p>Delete this saved template? This cannot be undone.</p>
            <Action tone="danger" disabled={busy} onClick={() => save(true)}>
              Delete template
            </Action>
            <Action
              tone="quiet"
              disabled={busy}
              onClick={() => setConfirmDelete(false)}
            >
              Keep template
            </Action>
          </Panel>
        ) : (
          <Action tone="quiet" onClick={() => setConfirmDelete(true)}>
            Delete template
          </Action>
        ))}
    </form>
  );
}
