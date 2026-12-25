import { useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { money } from "@/features/workspace/bookingPresentation";
import { formatInTimeZone } from "date-fns-tz";
import { endOfOfferDay, OFFERS_OFF, type OfferRules } from "@shared/offerRules";
import { Action, Feedback, Panel, Problem, Screen, Section } from "../design/primitives";
import { TouchSlider } from "../design/live";
import { parseSchedule } from "../design/calendarDays";
import { useArtistZone } from "../flow/home/useArtistZone";
import { OfferAudience, OfferPreview, PromotionsManager } from "../components/Offers";

const DAY = 86400000;

/** Offers and vouchers, as in the prototype: slide to design a discount and watch the client’s card change, then
 *  create it and choose who receives it. Your existing offers, with their full editor, sit below. */
export default function Offers() {
  const { user } = useAuth();
  const settings = trpc.artistSettings.get.useQuery();
  const offers = trpc.offers.list.useQuery();
  const save = trpc.offers.save.useMutation();
  const utils = trpc.useUtils();
  const [percent, setPercent] = useState(15);
  const [days, setDays] = useState(30);
  const [created, setCreated] = useState<number | null>(null);
  const [sent, setSent] = useState("");
  const services = parseSchedule(settings.data?.services) as {
    name: string;
    price: number;
  }[];
  const service = services.find(s => s.price > 0);
  // the last day is a day on the artist's own calendar, and the offer runs to the end of it
  const { zone, ready } = useArtistZone();
  const until = endOfOfferDay(
    new Date(Date.now() + days * DAY).toISOString(),
    zone
  );
  const untilText = formatInTimeZone(until, zone, "d MMM");
  const rules: OfferRules = {
    name: `${percent}% off your next sitting`,
    description: `${percent}% off a sitting booked by ${untilText}.`,
    kind: "discount",
    valueType: "percentage",
    value: percent,
    currency: "AUD",
    eligibility: "new",
    expiresAt: until,
    sittingFrom: null,
    sittingUntil: null,
    backgroundImageUrl: "",
  };
  const whole = (c: number) => money(c).replace(/\.00$/, "");
  return (
    <Screen
      title="Offers and vouchers"
      back="/business"
      subtitle="Slide to design an offer. The card updates as you go."
    >
      <Feedback
        loading={offers.isLoading}
        error={offers.error}
        onRetry={() => offers.refetch()}
      />
      {offers.data?.enabled === false ? (
        <Panel>
          <p>{OFFERS_OFF}</p>
        </Panel>
      ) : (
        <>
          <OfferPreview
            rules={rules}
            artist={user?.name}
            timeZone={zone}
            note={
              service
                ? `On a ${whole(Math.round(service.price * 100))} ${service.name.toLowerCase()} the client saves ${whole(Math.round(service.price * percent))}`
                : "Add a priced service to see what clients save"
            }
          />
          {sent ? (
            <Panel>
              <p role="status">{sent}</p>
              <Action
                tone="secondary"
                onClick={() => {
                  setSent("");
                  setCreated(null);
                }}
              >
                Design another offer
              </Action>
            </Panel>
          ) : created ? (
            <Section title="Who receives it">
              <OfferAudience
                id={created}
                onDone={message => {
                  setSent(message);
                  void utils.offers.list.invalidate();
                }}
              />
            </Section>
          ) : (
            <>
              <TouchSlider
                label="Discount"
                tone="money"
                value={percent}
                min={5}
                max={50}
                step={5}
                format={v => `${v}% off`}
                onChange={setPercent}
              />
              <TouchSlider
                label="Valid for"
                tone="time"
                value={days}
                min={7}
                max={90}
                format={v => `${v} days`}
                onChange={setDays}
              />
              {settings.error && (
                <Feedback
                  error={settings.error}
                  onRetry={() => settings.refetch()}
                />
              )}
              <Problem error={save.error} />
              <Action
                disabled={save.isPending || !ready || !!settings.error}
                onClick={async () => {
                  const result = await save.mutateAsync({ rules }).catch(() => null);
                  if (result) {
                    setCreated(result.id);
                    void utils.offers.list.invalidate();
                  }
                }}
              >
                {save.isPending ? "Creating…" : "Create this offer"}
              </Action>
            </>
          )}
          <Section title="Your offers">
            <PromotionsManager />
          </Section>
        </>
      )}
    </Screen>
  );
}
