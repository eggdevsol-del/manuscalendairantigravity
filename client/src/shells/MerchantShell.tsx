import Purchases from "@/app-v3/pages/Purchases";
import React from "react";
import { Redirect, Route, Switch, useLocation } from "wouter";

import { AnimatedSwitch } from "@/components/AnimatedSwitch";
import Dashboard, {
  SupplierOrders as MerchantOrders,
  SupplierSettings as MerchantSettings,
} from "@/app-v3/pages/Supplier";

import MerchantProducts from "@/app-v3/pages/Products";
import ProductImport from "@/app-v3/pages/ProductImport";
import Conversations from "@/app-v3/pages/Inbox";
import Chat from "@/app-v3/pages/Inbox";
import NotFound from "@/pages/NotFound";
import Settings from "@/app-v3/pages/Settings";
import SupplierLockHome from "@/app-v3/pages/SupplierHome";

export default function MerchantShell() {
  return (
    <div className="min-h-screen">
      <AnimatedSwitch>
        <Switch>
          <Route path="/purchases" component={Purchases} />
          <Route path="/">
            <Redirect to="/dashboard" replace />
          </Route>
          <Route path="/dashboard" component={SupplierLockHome} />
          <Route path="/merchant/store" component={Dashboard} />
          <Route path="/merchant/orders" component={MerchantOrders} />
          <Route path="/merchant/products" component={MerchantProducts} />
          <Route path="/merchant/import" component={ProductImport} />
          <Route path="/settings" component={MerchantSettings} />
          <Route path="/account-settings" component={Settings} />
          <Route path="/onboarding/merchant">
            <Redirect to="/settings" replace />
          </Route>
          <Route path="/conversations" component={Conversations} />
          <Route path="/chat/:id" component={Chat} />
          <Route path="/merchant">
            <RedirectToDashboard />
          </Route>
          <Route component={NotFound} />
        </Switch>
      </AnimatedSwitch>

    </div>
  );
}

function RedirectToDashboard() {
  const [, setLocation] = useLocation();
  React.useEffect(() => {
    setLocation("/dashboard", { replace: true });
  }, [setLocation]);
  return null;
}
