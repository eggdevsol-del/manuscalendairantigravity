import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const m = vi.hoisted(() => ({
  requests: vi.fn(),
  appointments: vi.fn(),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      appointments: { invalidate: m.appointments },
      clientProfile: { getMyPaymentRequests: { invalidate: m.requests } },
    }),
  },
}));

import { usePayRefresh } from "./usePay";

describe("refreshing after a payment", () => {
  it("reads the client's payment requests again while a payment confirms", () => {
    renderHook(() => usePayRefresh(true));
    expect(m.requests).toHaveBeenCalled();
    expect(m.appointments).toHaveBeenCalled();
  });

  it("reads nothing while no payment is confirming", () => {
    m.requests.mockClear();
    renderHook(() => usePayRefresh(false));
    expect(m.requests).not.toHaveBeenCalled();
  });
});
