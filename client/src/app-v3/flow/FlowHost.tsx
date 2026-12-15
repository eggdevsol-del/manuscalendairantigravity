import { createContext, useContext, type ReactNode } from "react";
import { useRouter } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { landingFor } from "../design/primitives";
import { NavProvider } from "./nav";
import { SheetHost } from "./Sheet";

const HostedRouter = createContext<unknown>(null);

/**
 * What the Flow kit needs around the routes: the navigation record (Back, direction, scroll) and
 * the place sheets named in the address are drawn. One per router: mounted again under the same
 * router it does nothing, so the shared routes can carry it for the practice walkthrough, whose
 * router is kept in memory, without doubling it in the live app.
 */
export function FlowHost({ children }: { children: ReactNode }) {
  const router = useRouter();
  const hosted = useContext(HostedRouter);
  const { user } = useAuth();
  if (hosted === router) return <>{children}</>;
  return (
    <HostedRouter.Provider value={router}>
      <NavProvider home={landingFor(user?.role)}>
        {children}
        <SheetHost />
      </NavProvider>
    </HostedRouter.Provider>
  );
}
