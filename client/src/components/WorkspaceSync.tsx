import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { invalidateWorkspace } from "@/lib/workspaceSync";
import { isNativeApp } from "@/lib/platform";
import { syncAlerts } from "@/lib/webAlerts";
import { AlertsNotice } from "./AlertsPrompt";

/** A single account-scoped freshness check catches remote payments and missed updates. */
export function WorkspaceSync() {
  const { user, isSessionChecked, error } = useAuth();
  const client = useQueryClient();
  const utils = trpc.useUtils();
  // Signed out for certain. A failed check, such as opening Tattoi offline, says nothing either way.
  const signedOut =
    !user &&
    (!error || (error as { data?: { code?: string } }).data?.code === "UNAUTHORIZED");
  const previous = useRef<string | null>(null);
  const account = useRef<string | null>(null);
  const revision = trpc.system.workspaceRevision.useQuery(undefined, {
    enabled: !!user && ["artist", "client"].includes(user.role),
    refetchInterval: 3000, refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always", refetchOnReconnect: "always", retry: false,
  });
  const subscribe = trpc.push.subscribe.useMutation();
  useEffect(() => {
    if (!isSessionChecked) return;
    if (account.current !== (user?.id || null)) {
      previous.current = null;
      void client.resetQueries({ predicate: q => Array.isArray(q.queryKey[0]) && !["auth", "system", "push"].includes(String(q.queryKey[0][0])) });
      account.current = user?.id || null;
    }
    let cancelled = false;
    async function bind() {
      if (isNativeApp() || !("serviceWorker" in navigator)) return;
      const registration = await navigator.serviceWorker.ready;
      if (cancelled || (!user && !signedOut)) return;
      registration.active?.postMessage({ type: "NOTIFICATION_OWNER", userId: user?.id || "" });
      if (!user || user.role === "master_dev") return;
      await syncAlerts({
        userId: user.id,
        getKey: async () =>
          (await utils.push.getPublicKey.fetch(undefined, { staleTime: Infinity })).publicKey,
        save: input => subscribe.mutateAsync(input),
      });
    }
    const retryBinding = () => { void bind().catch(() => {}); };
    const onWorker = (event: MessageEvent) => {
      if (event.data?.type === "ALERTS_CHANGED") retryBinding();
    };
    const workers = isNativeApp() ? undefined : navigator.serviceWorker;
    workers?.addEventListener?.("message", onWorker);
    retryBinding();
    window.addEventListener("online", retryBinding);
    window.addEventListener("focus", retryBinding);
    return () => {
      cancelled = true;
      window.removeEventListener("online", retryBinding);
      window.removeEventListener("focus", retryBinding);
      workers?.removeEventListener?.("message", onWorker);
    };
  }, [user?.id, isSessionChecked, signedOut, client]);
  useEffect(() => {
    if (!revision.data) return;
    const next = `${user?.id}:${revision.data.revision}`;
    if (previous.current && previous.current !== next) void invalidateWorkspace(client);
    previous.current = next;
  }, [revision.data, user?.id, client]);
  return user ? <AlertsNotice key={user.id} userId={user.id} role={user.role} /> : null;
}
