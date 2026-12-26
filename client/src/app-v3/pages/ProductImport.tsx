import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { ActionLink, Feedback, Screen, Tabs } from "../design/primitives";
import { ProductFileImport } from "../components/ProductFileImport";
import { ProductTypeIn } from "../components/ProductTypeIn";
import { StoreAddressImport } from "../components/StoreAddressImport";
import { ShopifyCatalogue } from "./Integrations";

const WAYS = [
  "Store address",
  "Connect Shopify",
  "Upload a file",
  "Type it in",
] as const;
type Way = (typeof WAYS)[number];

/** /merchant/import. A supplier's ways to bring products in. ?store=<address> fills in the address. */
export default function ProductImport() {
  const profile = trpc.merchantAuth.getMerchantProfile.useQuery();
  const [way, setWay] = useState<Way>("Store address");
  const [store] = useState(
    () => new URLSearchParams(window.location.search).get("store") || ""
  );
  const currency = profile.data?.country === "NZ" ? "NZD" : "AUD";
  return (
    <Screen
      title="Add your products"
      subtitle="New products start hidden"
      back="/merchant/products"
      action={<ActionLink href="/merchant/products">Your products</ActionLink>}
    >
      <Feedback
        loading={profile.isLoading}
        error={profile.error}
        onRetry={() => profile.refetch()}
      />
      {profile.data && (
        <>
          <Tabs
            items={WAYS}
            value={way}
            onChange={setWay}
            label="How to add products"
          />
          {way === "Store address" && <StoreAddressImport initialUrl={store} />}
          {way === "Connect Shopify" && <ShopifyCatalogue />}
          {way === "Upload a file" && <ProductFileImport currency={currency} />}
          {way === "Type it in" && <ProductTypeIn currency={currency} />}
        </>
      )}
    </Screen>
  );
}
