import { useArtistSetup } from "@/features/onboarding/ArtistSetupContext";
import { trpc } from "@/lib/trpc";
import { resolveDepositPercentage, resolvePaymentTier } from "@shared/fees";
import { Figure, FlowScreen, Icon, Row, TopBar } from "../flow";
import { HoursCard, ServicesCard } from "../flow/settings";

/**
 * /work-hours: the Hours and Services cards of Settings on a page of their own, for links that come
 * here. In artist setup it shows the one step being set up: the hours step keeps its Save and continue
 * (and the rule that at least one day is a working day), the services step adds the first service.
 */
export default function WorkingHours() {
  const setup = useArtistSetup();
  const settings = trpc.artistSettings.get.useQuery();
  const row = settings.data as
    | { subscriptionTier?: string | null; depositPercentage?: number | null }
    | undefined;
  const hours = !setup || setup.step !== "services";
  const services = !setup || setup.step === "services";
  return (
    <FlowScreen name="work-hours" tourTitle="Working hours & services">
      {setup ? null : <TopBar back="/settings" align="left" />}
      <Figure
        small
        caption={
          setup
            ? hours
              ? "When clients can book you. Save to carry on."
              : "Add what you offer to carry on."
            : "Everything saves as you touch it."
        }
      >
        {setup ? (hours ? "Working hours" : "Services") : "Hours and services"}
      </Figure>
      {hours ? <HoursCard /> : null}
      {services ? <ServicesCard /> : null}
      {/* the deposit is set on its own card in Settings; setup carries on without it */}
      {!setup && row ? (
        <div className="tf-root">
          <div className="tf-card tf-set-card tf-set-more">
            <Row
              href="/settings?show=deposit"
              lead={
                <span className="tf-set-more-icon">
                  <Icon name="money" size={20} />
                </span>
              }
              title="Deposit"
              sub={`${resolveDepositPercentage(
                resolvePaymentTier(row.subscriptionTier),
                row.depositPercentage
              )}% of the price holds the date`}
              chevron
            />
          </div>
        </div>
      ) : null}
    </FlowScreen>
  );
}
