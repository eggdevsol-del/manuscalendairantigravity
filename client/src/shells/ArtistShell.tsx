import { ArtistRoutes } from "./ArtistRoutes";
import { ArtistSetupGate } from "@/features/onboarding/ArtistSetupGate";
import React from "react";
import { Redirect, Route, Switch, useLocation, useSearch } from "wouter";
import { AnimatedSwitch } from "@/components/AnimatedSwitch";
import { useAppointmentCheckIn } from "@/features/appointments/useAppointmentCheckIn";
import { ArrivalToast } from "@/components/ArrivalToast";
import { toast } from "@/app-v3/flow/Toast";
import { openSitting } from "@/app-v3/flow/sitting/sittingStore";

/** The server marks a no-show only once the sitting has started (server/services/noShow.ts). */
export const NO_SHOW_TOO_EARLY =
  "You can mark a no-show once the sitting has started.";
export default function ArtistShell() {
  return (
    <div className="artist-workspace min-h-screen">
      <ArtistSetupGate>
        <ArtistWorkspace />
      </ArtistSetupGate>
    </div>
  );
}
function ArtistWorkspace() {
  const [path] = useLocation();
  return (
    <div>
      <AnimatedSwitch>
        <Switch>
          <Route path="/practice" component={GuideRecovery} />
          <Route>
            <ArtistRoutes />
          </Route>
        </Switch>
      </AnimatedSwitch>
      {path !== "/practice" && <ArrivalOverlay />}
    </div>
  );
}

function ArrivalOverlay() {
  const [path] = useLocation();
  const [dismissed, setDismissed] = React.useState<number | null>(null);
  const snoozeTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(
    () => () => {
      if (snoozeTimer.current) clearTimeout(snoozeTimer.current);
    },
    []
  );
  const { activeCheckIn, updateAppointment } = useAppointmentCheckIn();

  const activeId = activeCheckIn?.appointment?.id;

  React.useEffect(() => {
    if (activeId && activeId !== dismissed) {
      setDismissed(null);
    }
  }, [activeId, dismissed]);

  // Only show for arrival phase — completion is handled by Stripe balance payment
  if (
    !activeCheckIn ||
    activeCheckIn.phase !== "arrival" ||
    dismissed === activeCheckIn.appointment.id
  ) {
    return null;
  }

  const appointment = activeCheckIn.appointment;
  // asks again in 10 minutes, as "In 10 min" does
  const snooze = () => {
    setDismissed(appointment.id);
    if (snoozeTimer.current) clearTimeout(snoozeTimer.current);
    snoozeTimer.current = setTimeout(
      () =>
        setDismissed(current => (current === appointment.id ? null : current)),
      10 * 60 * 1000
    );
  };
  // The sitting's own page asks the same question on its live card, and so does Home on its Now card.
  if (
    path === "/dashboard" ||
    (appointment.conversationId &&
      path === `/projects/${appointment.conversationId}`)
  )
    return null;

  return (
    <ArrivalToast
      isOpen={true}
      clientName={
        appointment.clientName || appointment.client?.name || "Client"
      }
      onArrived={() => {
        updateAppointment.mutate({
          id: appointment.id,
          clientArrived: 1,
          actualStartTime: new Date().toISOString(),
          status: "confirmed",
        });
        setDismissed(appointment.id);
      }}
      onNo={() => {
        // the arrival question shows from 15 minutes before the start; a no-show can only be marked
        // once it has started, so before then it asks again later instead
        if (Date.now() < new Date(appointment.startTime).getTime()) {
          toast(NO_SHOW_TOO_EARLY, { tone: "waiting" });
          snooze();
          return;
        }
        // the sitting's own no-show step says what was paid and kept, can be undone, and offers to
        // tell the client; closed without an answer, the question comes back in 10 minutes
        openSitting({
          appointmentId: appointment.id,
          conversationId: appointment.conversationId ?? null,
          startsAt: appointment.startTime,
          row: appointment,
          then: "noshow",
        });
        snooze();
      }}
      onDismiss={snooze}
    />
  );
}

/** Recover old walkthrough URLs without holding the artist in a separate workspace. */
function GuideRecovery() {
  const path = new URLSearchParams(useSearch()).get("return");
  const safe =
    path?.startsWith("/") &&
    !path.startsWith("//") &&
    !path.startsWith("/practice");
  return <Redirect to={safe ? path! : "/dashboard"} replace />;
}
