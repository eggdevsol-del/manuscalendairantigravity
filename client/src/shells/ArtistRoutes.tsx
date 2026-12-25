import Products from "@/app-v3/pages/Products";
import { PrivacyPolicy, TermsOfService } from "@/app-v3/pages/Legal";
import Events from "@/app-v3/pages/Events";
import { SupplierOrders as StoreOrders } from "@/app-v3/pages/Supplier";
import Studio from "@/app-v3/pages/Studio";
import Purchases from "@/app-v3/pages/Purchases";
import { SupplyOrders as SupplierOrderHistory } from "@/app-v3/pages/Purchases";
import WaitlistPage from "@/app-v3/pages/Waitlist";
import ProjectSummary from "@/app-v3/pages/Booking";
import BusinessPage, {
  Money as MoneyPage,
  Shopfront,
} from "@/app-v3/pages/Business";
import SuppliesPage from "@/app-v3/pages/Supplies";
import { Redirect, Route, Switch, useSearch } from "wouter";

import LockHome from "@/app-v3/pages/LockHome";
import OffersPage from "@/app-v3/pages/Offers";
import Conversations from "@/app-v3/pages/Inbox";
import Chat from "@/app-v3/pages/Inbox";
import Calendar from "@/app-v3/pages/Calendar";
import Settings from "@/app-v3/pages/Settings";
import ArtistProfileTab from "@/app-v3/pages/ArtistProfile";
import WorkHours from "@/app-v3/pages/WorkingHours";
import Clients from "@/app-v3/pages/Clients";
import BankPayoutsPage from "@/app-v3/pages/Bank";
import PayoutHistory from "@/app-v3/pages/PayoutHistory";
import NotificationsManagement from "@/app-v3/pages/Notifications";
import Subscriptions from "@/app-v3/pages/Plans";
import LeadDetail from "@/app-v3/pages/Lead";
import {
  Operations as Reconciliation,
  ErrorReports as ErrorDashboard,
} from "@/app-v3/pages/Operations";
import NotFound from "@/pages/NotFound";
import { FlowHost } from "@/app-v3/flow/FlowHost";
import { ArtistQuoteHost } from "@/app-v3/flow/quote";
import { SittingSheetHost } from "@/app-v3/flow/sitting";

/** Shared by live and practice workspaces: one set of artist page components. */
export function ArtistRoutes() {
  // the practice walkthrough has its own router, so the kit's host is mounted here as well as in App;
  // the Sitting and Quote sheets are mounted once here, for every artist page
  return (
    <FlowHost>
      <SittingSheetHost />
      <ArtistSwitch />
      <ArtistQuoteHost />
    </FlowHost>
  );
}

/** The Today page is retired. Old links open Home, or the offers page they asked for. */
function OldToday() {
  const promotions = new URLSearchParams(useSearch()).get("promotions") === "1";
  return <Redirect to={promotions ? "/offers" : "/dashboard"} replace />;
}

function ArtistSwitch() {
  return (
    <Switch>
      <Route path="/studio" component={Studio} />
      <Route path="/purchases" component={Purchases} />
      <Route path="/">
        <Redirect to="/dashboard" replace />
      </Route>
      <Route path="/dashboard" component={LockHome} />
      <Route path="/today" component={OldToday} />
      <Route path="/offers" component={OffersPage} />
      <Route path="/business" component={BusinessPage} />
      <Route path="/shopfront" component={Shopfront} />
      <Route path="/products" component={Products} />
      <Route path="/artist-events" component={Events} />
      <Route path="/store-orders" component={StoreOrders} />
      <Route path="/money" component={MoneyPage} />
      <Route path="/supplies" component={SuppliesPage} />
      <Route path="/conversations" component={Conversations} />
      <Route path="/chat/:id" component={Chat} />
      <Route path="/projects/:id" component={ProjectSummary} />
      <Route path="/waitlist" component={WaitlistPage} />
      <Route path="/supply-orders" component={SupplierOrderHistory} />
      <Route path="/calendar" component={Calendar} />
      <Route path="/settings" component={Settings} />
      <Route path="/privacy" component={PrivacyPolicy} />
      <Route path="/terms" component={TermsOfService} />
      <Route path="/artist-profile" component={ArtistProfileTab} />
      <Route path="/work-hours" component={WorkHours} />
      <Route path="/clients" component={Clients} />
      <Route path="/bank-payouts" component={BankPayoutsPage} />
      <Route path="/payout-history" component={PayoutHistory} />
      <Route
        path="/notifications-management"
        component={NotificationsManagement}
      />
      <Route path="/subscriptions" component={Subscriptions} />
      <Route path="/lead/:id" component={LeadDetail} />
      <Route path="/admin/operations" component={Reconciliation} />
      <Route path="/admin/errors" component={ErrorDashboard} />
      <Route component={NotFound} />
    </Switch>
  );
}
