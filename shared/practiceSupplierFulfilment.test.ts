import { describe, expect, it } from "vitest";
import { seedPractice } from "./practice";
import {
  CONTROL_MUTATIONS,
  PracticeRefusal,
  mutatePracticeControl,
  queryPracticeControl,
} from "./practiceControls";
import { projectPracticeStep } from "./practiceProjection";

/** A practice record with one paid supply order, as the checkout step leaves it. */
function paidOrder() {
  const s = seedPractice("2027-02-10");
  projectPracticeStep(s, "supplies.checkout", {});
  const [order] = queryPracticeControl(
    s,
    "supplierOrders.getSupplierOrders",
    {}
  );
  expect(order.status).toBe("paid");
  return { s, order };
}

const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error as PracticeRefusal;
  }
  throw new Error("expected a refusal");
};

describe("practice twins for the supplier order actions", () => {
  it("registers both actions the Orders card calls", () => {
    expect(CONTROL_MUTATIONS).toContain("supplierOrders.sendOrderToSupplier");
    expect(CONTROL_MUTATIONS).toContain(
      "supplierOrders.markSupplierOrderDelivered"
    );
  });

  it("marks a paid practice order arrived, once, and the status read says so", () => {
    const { s, order } = paidOrder();
    const first = mutatePracticeControl(
      s,
      "supplierOrders.markSupplierOrderDelivered",
      { orderId: order.id }
    );
    expect(first.data.fulfilmentStatus).toBe("delivered");
    const again = mutatePracticeControl(
      first.state,
      "supplierOrders.markSupplierOrderDelivered",
      { orderId: order.id }
    );
    expect(again.data.deliveredAt).toBe(first.data.deliveredAt);
    expect(
      queryPracticeControl(
        again.state,
        "supplierOrders.getSupplierOrderStatus",
        { orderId: order.id }
      )
    ).toMatchObject({
      status: "paid",
      fulfilmentStatus: "delivered",
      deliveredAt: first.data.deliveredAt,
    });
    // the record handed in is left as it was
    expect(s.sandbox!.supplyOrders[0].fulfilmentStatus).toBeUndefined();
  });

  it("refuses to mark an unpaid or missing order, as the server does", () => {
    const { s, order } = paidOrder();
    s.sandbox!.supplyOrders[0] = { ...order, status: "abandoned" };
    const unpaid = refusal(() =>
      mutatePracticeControl(s, "supplierOrders.markSupplierOrderDelivered", {
        orderId: order.id,
      })
    );
    expect(unpaid).toBeInstanceOf(PracticeRefusal);
    expect(unpaid.code).toBe("CONFLICT");
    expect(unpaid.message).toBe("Only a paid order can be marked as arrived.");
    expect(
      refusal(() =>
        mutatePracticeControl(s, "supplierOrders.markSupplierOrderDelivered", {
          orderId: 99,
        })
      ).code
    ).toBe("NOT_FOUND");
  });

  it("never sends a practice order to a supplier, and says so calmly", () => {
    const { s, order } = paidOrder();
    const refused = refusal(() =>
      mutatePracticeControl(s, "supplierOrders.sendOrderToSupplier", {
        orderId: order.id,
      })
    );
    expect(refused.code).toBe("CONFLICT");
    expect(refused.message).toBe("Practice orders are not sent to suppliers.");
    expect(s.revision).toBe(0);
  });

  it("reads every fulfilment field, empty until something happens", () => {
    const { s, order } = paidOrder();
    expect(
      queryPracticeControl(s, "supplierOrders.getSupplierOrderStatus", {
        orderId: order.id,
      })
    ).toMatchObject({
      fulfilmentStatus: null,
      supplierNotifiedAt: null,
      trackingNumber: null,
      trackingUrl: null,
      trackingCompany: null,
      shippedAt: null,
      estimatedDeliveryAt: null,
      deliveredAt: null,
    });
  });
});
