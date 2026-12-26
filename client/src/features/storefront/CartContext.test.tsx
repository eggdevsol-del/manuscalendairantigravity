import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import * as cart from "./CartContext";

it("empties the cart for a paid order once, not each time its page is opened", () => {
  localStorage.clear();
  const Provider = cart.CartProvider as any;
  const open = () =>
    renderHook(() => cart.useCart(), {
      wrapper: ({ children }: any) => (
        <Provider storeId="seller">{children}</Provider>
      ),
    });
  const add = (page: ReturnType<typeof open>) =>
    act(() =>
      page.result.current.addItem({
        productId: 1,
        artistId: "seller",
        title: "Needles",
        priceCents: 1000,
        quantity: 1,
      } as any)
    );
  const first = open();
  add(first);
  act(() => first.result.current.clearPaidCart(5));
  expect(first.result.current.items).toEqual([]);
  // shopping again, then opening order 5's page once more
  add(first);
  act(() => first.result.current.clearPaidCart(5));
  expect(first.result.current.items).toHaveLength(1);
  act(() => first.result.current.clearPaidCart(6));
  expect(first.result.current.items).toEqual([]);
});
