import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { Link, useLocation } from "wouter";
import { usePractice } from "@/features/practice/PracticeContext";
import { useWebPush } from "@/hooks/useWebPush";
import { isNativeApp } from "@/lib/platform";
import { trpc } from "@/lib/trpc";
import {
  alertsAsked,
  alertsChoice,
  needsHomeScreen,
  rememberAlerts,
  rememberAsked,
} from "@/lib/webAlerts";
import { Action, ActionLink, Panel } from "@/app-v3/design/primitives";

const WORDS = {
  artist: {
    title: "Know when a client replies",
    detail: "Get new requests, messages and payments on this device.",
  },
  client: {
    title: "Know when your artist replies",
    detail: "Get messages and booking updates on this device.",
  },
  merchant: {
    title: "Know when an order comes in",
    detail:
      "Get new orders, low stock and messages on this device, even when Tattoi is closed.",
  },
};

/**
 * Whether to offer notifications to this person here, and what the answer does. The browser's own
 * question only ever opens on a tap. Saying no is remembered; Settings, Notifications has it from then on.
 */
function useAlertsOffer(userId: string) {
  const practice = usePractice();
  const push = useWebPush();
  const [asked] = useState(() => alertsAsked(userId));
  const [closed, setClosed] = useState(false);

  const active = push.status === "granted" && !!push.subscription;
  // an iPhone browser cannot turn them on until Tattoi is on the Home Screen: show how
  const how =
    push.status === "unsupported" && !isNativeApp() && needsHomeScreen();
  const possible = push.status === "default" || push.status === "granted";
  // on here already, and being put back after an update: nothing to ask
  const returning =
    push.status === "granted" &&
    !push.needsTap &&
    alertsChoice(userId) === "on";
  return {
    show:
      !practice &&
      push.checked &&
      !closed &&
      !active &&
      !returning &&
      (how || possible) &&
      (!asked || push.needsTap),
    how,
    needsTap: push.needsTap,
    busy: push.isSubscribing,
    turnOn: () => {
      rememberAsked(userId);
      void push.subscribe();
    },
    close: () => {
      rememberAsked(userId);
      // they would rather leave them off than turn them back on
      if (push.needsTap) rememberAlerts(userId, false);
      setClosed(true);
    },
  };
}

function wordsFor(role: keyof typeof WORDS, needsTap: boolean) {
  return needsTap
    ? {
        title: "Turn notifications back on",
        detail: "They were on here, but this device has stopped getting them.",
      }
    : WORDS[role];
}

/** On the supplier's home page, until they turn notifications on or say not now. */
export function SupplierAlertsCard({ userId }: { userId: string }) {
  const offer = useAlertsOffer(userId);
  if (!offer.show) return null;
  const words = wordsFor("merchant", offer.needsTap);
  return (
    <section aria-label="Notifications">
      <Panel>
        <h2>{words.title}</h2>
        <p>{words.detail}</p>
        <div className="v3-inline">
          {offer.how ? (
            <ActionLink href="/account-settings?section=notifications">
              Show me how
            </ActionLink>
          ) : (
            <Action disabled={offer.busy} onClick={offer.turnOn}>
              {offer.busy ? "Turning on…" : "Turn on"}
            </Action>
          )}
          <Action tone="quiet" onClick={offer.close}>
            Not now
          </Action>
        </div>
      </Panel>
    </section>
  );
}

const HOME: Record<string, string> = {
  artist: "/dashboard",
  admin: "/dashboard",
  client: "/home",
};
const FIRST_LOOK_MS = 1500;
const LOOK_AGAIN_MS = 4000;

/**
 * For artists and clients: one small notice on their home page, once they have a conversation to hear
 * about. It waits for any other notice or open sheet, covers nothing, and is offered once.
 */
export function AlertsNotice({
  userId,
  role,
}: {
  userId: string;
  role: string;
}) {
  // nobody else is asked here, so nothing is read for them
  return HOME[role] ? <HomeNotice userId={userId} role={role} /> : null;
}

function HomeNotice({ userId, role }: { userId: string; role: string }) {
  const offer = useAlertsOffer(userId);
  const [path] = useLocation();
  const atHome = path === HOME[role];
  const [shown, setShown] = useState(false);
  const [left, setLeft] = useState(false);
  const conversations = trpc.conversations.list.useQuery(undefined, {
    enabled: offer.show && !offer.needsTap && atHome,
  });
  const useful = offer.needsTap || !!conversations.data?.length;
  const due = offer.show && atHome && useful && !left;

  useEffect(() => {
    if (!due || shown) return;
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      if (document.querySelector(".tattoi-notice, [role=dialog]"))
        timer = setTimeout(look, LOOK_AGAIN_MS);
      else {
        setShown(true);
        rememberAsked(userId);
      }
    };
    timer = setTimeout(look, FIRST_LOOK_MS);
    return () => clearTimeout(timer);
  }, [due, shown, userId]);
  useEffect(() => {
    if (shown && !atHome) setLeft(true);
  }, [shown, atHome]);

  if (!due || !shown) return null;
  const words = wordsFor(
    role === "client" ? "client" : "artist",
    offer.needsTap
  );
  const main =
    "bg-primary border-none rounded-[var(--radius-sm)] text-primary-foreground text-[13px] font-semibold px-[14px] py-2 cursor-pointer shrink-0 disabled:opacity-70";
  return (
    <section
      aria-label="Notifications"
      className="tattoi-notice fixed bottom-[calc(env(safe-area-inset-bottom,0px)+80px)] left-1/2 -translate-x-1/2 w-[calc(100%-32px)] max-w-[420px]"
    >
      <div className="bg-popover/95 backdrop-blur-[12px] border border-border rounded-[var(--radius-md)] p-[14px_16px] flex items-center gap-3 shadow-[0_8px_32px_rgba(0,0,0,0.2)]">
        <Bell size={20} className="shrink-0 text-foreground" aria-hidden />
        <div className="flex-1 min-w-0">
          <p className="m-0 text-[14px] font-semibold text-foreground leading-[1.3]">
            {words.title}
          </p>
          <p className="m-0 text-[12px] text-muted-foreground leading-[1.3]">
            {words.detail}
          </p>
        </div>
        <button
          type="button"
          onClick={offer.close}
          className="bg-transparent border-none text-muted-foreground text-[13px] cursor-pointer p-[4px_6px] shrink-0 hover:text-foreground"
        >
          Not now
        </button>
        {offer.how ? (
          <Link href="/settings?section=notifications" className={main}>
            Show me how
          </Link>
        ) : (
          <button
            type="button"
            disabled={offer.busy}
            onClick={offer.turnOn}
            className={main}
          >
            {offer.busy ? "Turning on…" : "Turn on"}
          </button>
        )}
      </div>
    </section>
  );
}
