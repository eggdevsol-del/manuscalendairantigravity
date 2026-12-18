import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { payMarkKey, writePayMark } from "@/app-v3/flow/pay/usePay";

const request = {
  id: 9,
  appointmentId: 501,
  amountCents: 60000,
  token: "pr_kai_balance",
  createdAt: null,
  sessionDate: null,
  serviceName: "Japanese sleeve",
  artistName: "Kai Nakamura",
};

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u_client", role: "client" } }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    clientProfile: {
      getMyPaymentRequests: { useQuery: () => ({ data: [request] }) },
    },
  },
}));

import { PaymentRequestBanner } from "./PaymentRequestBanner";

const at = (path: string) =>
  render(
    <Router hook={memoryLocation({ path }).hook}>
      <PaymentRequestBanner />
    </Router>
  );

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

describe("the payment request notice", () => {
  it("names the requested balance as a balance, to the cent, and offers a review", () => {
    at("/home");
    expect(screen.getByText("Kai Nakamura · A$600.00 balance")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review" })).toBeTruthy();
    expect(screen.queryByText(/Pay \$600/)).toBeNull();
  });

  it.each([
    "/pay/pr_kai_balance",
    "/deposit/dep_1",
    "/balance/501",
    "/chat/102",
  ])("stays out of the way on %s, which shows the payment itself", path => {
    at(path);
    expect(screen.queryByText("Payment requested")).toBeNull();
  });

  it("does not invite a second payment while one sent from this tab is confirming", () => {
    writePayMark(payMarkKey.request("pr_kai_balance"), 62040);
    at("/home");
    expect(screen.queryByText("Payment requested")).toBeNull();
    cleanup();
    sessionStorage.clear();
    writePayMark(payMarkKey.balance(501), 62040);
    at("/home");
    expect(screen.queryByText("Payment requested")).toBeNull();
  });
});
