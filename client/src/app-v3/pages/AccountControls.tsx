import { usePractice } from "@/features/practice/PracticeContext";
import { useState } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { SheetShell } from "@/components/ui/overlays/sheet-shell";
import {
  Action,
  Feedback,
  Panel,
  Row,
  Screen,
  Status,
} from "../design/primitives";
import { SUPPORT_EMAIL } from "@shared/support";
import {
  DELETION_KEEPS,
  DELETION_REMOVES,
  DELETION_REMOVES_BY_ROLE,
  DELETION_SETTLE_FIRST,
  DELETION_WHY_KEPT,
} from "./accountDeletionWords";

export function AccountRemoval() {
  const practice = usePractice();
  const { user } = useAuth();
  const [confirm, setConfirm] = useState("");
  const remove = trpc.auth.deleteAccount.useMutation({
    onSuccess: () => {
      if (practice) {
        practice.simulate("Account removal preview");
        return;
      }
      localStorage.removeItem("authToken");
      localStorage.removeItem("user");
      sessionStorage.removeItem("authToken");
      sessionStorage.removeItem("user");
      window.location.assign("/login");
    },
  });
  const exportData = trpc.auth.exportData.useMutation({
    onSuccess: data => {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = `tattoi-data-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    },
  });
  return (
    <Screen
      title="Your data and account"
      back={user?.role === "merchant" ? "/account-settings" : "/settings"}
    >
      <Panel>
        <h2>Download your data</h2>
        <p>
          A file with your profile, business details, bookings, conversations,
          messages and aftercare check-ins. Your password and bank details are
          left out. For forms, payments, requests, orders and anything else we
          hold, email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
        </p>
        <Action
          tone="secondary"
          disabled={exportData.isPending}
          onClick={() =>
            practice
              ? practice.simulate("Data download preview")
              : exportData.mutate()
          }
        >
          {exportData.isPending ? "Preparing your file…" : "Download my data"}
        </Action>
        {exportData.error && <p role="alert">{exportData.error.message}</p>}
        {exportData.isSuccess && <p role="status">Your file has downloaded.</p>}
      </Panel>
      <Panel>
        <h2>Delete your account</h2>
        <p>This cannot be undone.</p>
        <div className="legal-copy">
          <p>{DELETION_REMOVES}</p>
          {user?.role === "artist" && <p>{DELETION_REMOVES_BY_ROLE[0]}</p>}
          {user?.role === "merchant" && <p>{DELETION_REMOVES_BY_ROLE[1]}</p>}
          <p>
            You lose access to your bookings and conversations. The other person
            keeps theirs, shown as from a deleted user.
          </p>
          <h3>What we keep</h3>
          <ul>
            {DELETION_KEEPS.map(item => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p>
            {DELETION_WHY_KEPT}{" "}
            <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          </p>
          <h3>Settle these first</h3>
          <ul>
            {DELETION_SETTLE_FIRST.map(item => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p>
            We will tell you if anything is still open. Deleting your account
            does not refund a payment.
          </p>
        </div>
      </Panel>
      <form
        className="v3-form"
        onSubmit={e => {
          e.preventDefault();
          if (confirm === "DELETE" && !remove.isPending) remove.mutate();
        }}
      >
        <label>
          Type DELETE to confirm
          <input
            autoComplete="off"
            value={confirm}
            disabled={remove.isPending}
            onChange={e => setConfirm(e.target.value)}
          />
        </label>
        {remove.error && (
          <p role="alert" style={{ whiteSpace: "pre-line" }}>
            {remove.error.message}
          </p>
        )}
        <Action
          tone="danger"
          type="submit"
          disabled={confirm !== "DELETE" || remove.isPending}
        >
          {remove.isPending ? "Deleting…" : "Permanently delete account"}
        </Action>
      </form>
    </Screen>
  );
}

export function Consultations() {
  const { user } = useAuth();
  const [, go] = useLocation();
  const query = trpc.consultations.list.useQuery();
  const [selected, setSelected] = useState<number | null>(null);
  const create = trpc.conversations.getOrCreate.useMutation();
  const update = trpc.consultations.update.useMutation();
  const record = query.data?.find(item => item.id === selected);
  const busy = create.isPending || update.isPending;
  async function openConversation() {
    if (!record || !user || busy) return;
    try {
      let id = record.conversationId;
      if (!id && record.artistId && record.clientId)
        id =
          (
            await create.mutateAsync({
              artistId: record.artistId,
              clientId: record.clientId,
            })
          )?.id || null;
      if (!id) return;
      await update.mutateAsync({
        id: record.id,
        conversationId: id,
        viewed: 1,
      });
      go(`/chat/${id}`);
    } catch {}
  }
  return (
    <Screen
      title="Requests"
      subtitle="The idea behind each booking."
      back="/settings"
    >
      <Feedback
        loading={query.isLoading}
        error={query.error}
        onRetry={() => query.refetch()}
      />
      {query.data?.length === 0 && (
        <Feedback empty="New client requests will appear in your inbox." />
      )}
      {query.data?.map(item => (
        <Row
          key={item.id}
          title={item.subject}
          detail={item.client?.name || "Client"}
          trailing={<Status>{item.status}</Status>}
          onClick={() => setSelected(item.id)}
        />
      ))}
      <SheetShell
        isOpen={!!record}
        title={record?.subject || "Request"}
        onClose={() => {
          if (!busy) setSelected(null);
        }}
      >
        {record && (
          <div className="v3-stack">
            <p style={{ whiteSpace: "pre-wrap" }}>{record.description}</p>
            {(create.error || update.error) && (
              <p role="alert">{(create.error || update.error)?.message}</p>
            )}
            <Action
              disabled={busy || !record.clientId || !record.artistId}
              onClick={openConversation}
            >
              {busy ? "Opening…" : "Open conversation"}
            </Action>
          </div>
        )}
      </SheetShell>
    </Screen>
  );
}
