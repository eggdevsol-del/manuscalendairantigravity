/**
 * UpcomingWidget.tsx
 * Compact home-page widget showing the next 1-2 upcoming appointments.
 * Now also shows pending payment request banners, with the total the client pays (booking fee
 * included). Lapsed links are not shown.
 * Times are on the sitting's own clock, as in All bookings, and it is named when the reader's device is on
 * another one.
 */
import { Calendar, DollarSign, Clock, CreditCard } from "lucide-react";
import { Button } from "@/components/ui";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { paymentRequestLapsed } from "@/components/PaymentRequestBanner";
import { instant } from "@/features/workspace/bookingPresentation";
import { fmtWhen } from "@/app-v3/flow/client/bookingView";
import { dayDiff } from "@/app-v3/flow/home/zoneTime";
import { ZoneNote } from "@/app-v3/flow/pay/ZoneNote";
import { cardTotalWords } from "@shared/cardTotalWords";

interface UpcomingWidgetProps {
  upcoming: any[];
}

export function UpcomingWidget({ upcoming }: UpcomingWidgetProps) {
  const [, setLocation] = useLocation();

  // Fetch pending payment requests for this client
  const { data: paymentRequests } =
    trpc.clientProfile.getMyPaymentRequests.useQuery(undefined, {
      refetchOnWindowFocus: true,
    });

  // Show max 2 upcoming appointments
  const items = (upcoming || []).slice(0, 2);

  // The list above does not carry each sitting's zone; the client's own bookings do.
  const bookings = trpc.appointments.getClientBookings.useQuery(
    { tab: "upcoming" },
    { enabled: items.length > 0 }
  );
  const zones = new Map(
    bookings.data?.appointments.map(a => [a.id, a.timeZone] as const)
  );

  // Build a map: appointmentId → payment request
  const requestsByApptId = new Map<
    number,
    NonNullable<typeof paymentRequests>[number]
  >();
  // a link past its expiry is gone, even between two reads of the list
  const openRequests = (paymentRequests ?? []).filter(
    pr => !paymentRequestLapsed(pr)
  );
  for (const pr of openRequests) {
    requestsByApptId.set(pr.appointmentId, pr);
  }

  if (items.length === 0 && openRequests.length === 0) return null;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Calendar className="w-4 h-4 text-primary" />
        <h3 className="font-bold text-base">Upcoming</h3>
      </div>

      {items.map(item => {
        const zone = zones.get(item.id);
        // calendar days where the sitting is; not said until its zone is known
        const daysAway = zone
          ? dayDiff(instant(item.date).getTime(), Date.now(), zone)
          : 0;

        const pendingRequest = requestsByApptId.get(item.id);

        return (
          <div
            key={item.id}
            className="relative rounded-2xl bg-card border border-border p-4 overflow-hidden"
          >
            {daysAway <= 5 && daysAway > 0 && (
              <div className="absolute top-0 right-0 px-3 py-1 bg-primary text-primary-foreground text-[10px] font-bold uppercase tracking-wider rounded-bl-xl">
                In {daysAway} day{daysAway !== 1 ? "s" : ""}
              </div>
            )}

            <div className="flex flex-col gap-1">
              <span className="text-xs text-primary font-bold uppercase tracking-wider">
                {zone
                  ? fmtWhen(item.date, zone)
                  : bookings.isLoading
                    ? "Loading the time"
                    : "Open your bookings to see the time"}
              </span>
              {zone && (
                <ZoneNote
                  timeZone={zone}
                  className="text-xs text-muted-foreground"
                />
              )}
              <h4 className="text-base font-bold text-foreground">
                {item.title}
              </h4>
              {item.serviceName && (
                <p className="text-sm text-muted-foreground">
                  {item.serviceName}
                </p>
              )}

              <div className="mt-2 flex items-center gap-4">
                {item.depositAmount > 0 && (
                  <div className="flex flex-col">
                    <span className="text-[10px] text-muted-foreground uppercase tracking-wider">
                      Deposit
                    </span>
                    <span className="text-xs font-medium text-foreground">
                      ${item.depositAmount}
                    </span>
                  </div>
                )}
                <div className="flex flex-col">
                  <span className="text-[10px] text-muted-foreground uppercase tracking-wider">
                    Estimate
                  </span>
                  <span className="text-xs font-medium text-foreground">
                    ${item.price}
                  </span>
                </div>
              </div>

              {/* Payment Request Banner */}
              {pendingRequest && (
                <button
                  onClick={() => setLocation(`/pay/${pendingRequest.token}`)}
                  className="mt-3 w-full flex items-center justify-between rounded-xl px-4 py-3"
                  style={{
                    background: "rgba(242, 202, 92, 0.12)",
                    border: "1px solid rgba(242, 202, 92, 0.3)",
                  }}
                >
                  <div className="flex items-center gap-2">
                    <CreditCard
                      className="w-4 h-4"
                      style={{ color: "#f2ca5c" }}
                    />
                    <span
                      className="text-sm font-semibold"
                      style={{ color: "#f2ca5c" }}
                    >
                      Payment requested ·{" "}
                      {cardTotalWords(pendingRequest.amountCents)}
                    </span>
                  </div>
                  <span
                    className="text-xs font-bold uppercase tracking-wider"
                    style={{ color: "#f2ca5c" }}
                  >
                    Pay now
                  </span>
                </button>
              )}

              {/* Existing balance button — only if no payment request pending */}
              {!pendingRequest &&
                item.remainingBalanceCents > 0 &&
                item.paymentStatus !== "fully_paid" && (
                  <Button
                    onClick={() => setLocation(`/balance/${item.id}`)}
                    className="w-full mt-3 h-auto min-h-9 py-2 whitespace-normal bg-[var(--color-success)] hover:bg-[var(--color-success)] text-white font-bold tracking-wide"
                    size="sm"
                  >
                    <DollarSign className="w-3.5 h-3.5 mr-1.5" />
                    Pay balance: {cardTotalWords(item.remainingBalanceCents)}
                  </Button>
                )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
