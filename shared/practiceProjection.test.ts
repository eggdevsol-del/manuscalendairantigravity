import { describe, expect, it } from "vitest";
import { seedPractice } from "./practice";
import { queryPracticeControl } from "./practiceControls";
import { projectPracticeStep } from "./practiceProjection";

describe("the practice tracking step", () => {
  it("ships a paid order the way the server records it: still paid, with tracking", () => {
    const s = seedPractice("2027-02-10");
    projectPracticeStep(s, "supplies.checkout", {});
    const paid = queryPracticeControl(
      s,
      "supplierOrders.getSupplierOrders",
      {}
    );
    expect(paid).toHaveLength(1);
    expect(paid[0].status).toBe("paid");
    s.sandbox!.supplyOrders.push({ ...paid[0], id: 2, status: "abandoned" });

    projectPracticeStep(s, "supplies.tracking", {});
    const [shipped, closed] = queryPracticeControl(
      s,
      "supplierOrders.getSupplierOrders",
      {}
    );
    expect(shipped).toMatchObject({
      status: "paid",
      fulfilmentStatus: "shipped",
      trackingNumber: "DEMO-001",
      estimatedDeliveryAt: null,
    });
    // never a made-up arrival date, and an unpaid order is not shipped
    expect(closed.status).toBe("abandoned");
    expect(closed.fulfilmentStatus).toBeUndefined();
  });
});
