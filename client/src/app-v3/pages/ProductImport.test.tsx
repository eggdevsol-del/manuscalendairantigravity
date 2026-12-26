import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  proofData: undefined as any,
  progress: undefined as any,
  steps: vi.fn(),
  start: vi.fn(),
  file: vi.fn(),
  create: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "seller", role: "merchant" } }),
}));
vi.mock("./Integrations", () => ({
  ShopifyCatalogue: () => <p>Shopify panel</p>,
}));
vi.mock("@/lib/trpc", () => {
  const invalidate = vi.fn();
  const query = (data: () => any) => () => ({
    data: data(),
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  });
  const mutation =
    (mutate: any, data: () => any = () => undefined) =>
    (options?: any) => ({
      mutate: (input: any) => {
        const result = mutate(input);
        options?.onSuccess?.(result, input);
      },
      mutateAsync: async (input: any) => mutate(input),
      data: data(),
      error: null,
      isPending: false,
      reset: vi.fn(),
    });
  return {
    trpc: {
      useUtils: () => ({
        storefront: { getProducts: { invalidate } },
        catalogue: { needsCount: { invalidate } },
        merchantAuth: { getDashboardStats: { invalidate } },
      }),
      merchantAuth: {
        getMerchantProfile: { useQuery: query(() => ({ country: "NZ" })) },
        getSyncStatus: {
          useQuery: (_input: any, { enabled }: any) => ({
            data: enabled ? f.progress : undefined,
            error: null,
          }),
        },
      },
      catalogue: {
        storeProofSteps: { useMutation: mutation(f.steps, () => f.proofData) },
        importStore: { useMutation: mutation(f.start) },
        importFile: { useMutation: mutation(f.file) },
      },
      storefront: { createProduct: { useMutation: mutation(f.create) } },
      upload: { uploadImage: { useMutation: mutation(vi.fn()) } },
    },
  };
});
import ProductImport from "./ProductImport";

const open = (way?: string) => {
  render(<ProductImport />);
  if (way)
    fireEvent.click(
      screen.getByRole(
        screen.queryByRole("tab", { name: way }) ? "tab" : "button",
        { name: way }
      )
    );
};
beforeEach(() => {
  vi.clearAllMocks();
  f.proofData = undefined;
  f.progress = undefined;
  f.start.mockReturnValue({ jobId: 4 });
  window.history.replaceState({}, "", "/merchant/import?store=ink.example.com");
});

describe("from a store address", () => {
  it("fills in the address it was opened with, and has no test mode or password boxes", () => {
    open();
    expect(screen.getByLabelText("Store address")).toHaveValue(
      "ink.example.com"
    );
    expect(document.body.textContent).not.toMatch(/test mode/i);
    expect(document.querySelector('input[type="password"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(f.steps).toHaveBeenCalledWith({ storeUrl: "ink.example.com" });
  });
  it("shows the code, and starts only once the rights box is ticked", () => {
    f.proofData = {
      host: "ink.example.com",
      storeUrl: "https://ink.example.com",
      code: "tattoi-abc",
      proven: false,
    };
    open();
    expect(screen.getAllByText("tattoi-abc").length).toBeGreaterThan(0);
    const go = screen.getByRole("button", { name: "Check code and import" });
    expect(go).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /This is my store/ }));
    fireEvent.click(go);
    expect(f.start).toHaveBeenCalledWith({
      storeUrl: "https://ink.example.com",
      confirmsRights: true,
    });
  });
  it("says what came in, what needs a count and what was left out", () => {
    f.proofData = {
      host: "ink.example.com",
      storeUrl: "https://ink.example.com",
      code: "tattoi-abc",
      proven: true,
    };
    f.progress = {
      status: "complete",
      message: "2 products imported.",
      result: {
        created: 2,
        updated: 0,
        hidden: 0,
        needCount: 1,
        skippedCount: 1,
      },
      skipped: [
        { title: "Bundle", reason: "Tattoi cannot sell this kind of product." },
      ],
    };
    open();
    fireEvent.click(screen.getByRole("checkbox", { name: /This is my store/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import products" }));
    expect(document.body.textContent).toContain(
      "2 products added, hidden for now."
    );
    expect(document.body.textContent).toContain(
      "does not say how many it has of 1 option"
    );
    expect(document.body.textContent).toContain("1 item left out");
  });
});

it("keeps connecting Shopify as one of the ways", () => {
  open("Connect Shopify");
  expect(screen.getByText("Shopify panel")).toBeInTheDocument();
});

it("checks a file before saving it, and saves only what is new or changed", async () => {
  f.file.mockImplementation(({ products }: any) =>
    products.map((p: any) => ({
      key: p.key,
      title: p.title,
      status: p.title === "Soap" ? "exists" : "new",
    }))
  );
  open("Upload a file");
  expect(document.body.textContent).toContain("Prices must be in NZD.");
  fireEvent.change(screen.getByLabelText(/CSV file/), {
    target: {
      files: [
        new File(["Product name,Price\nInk,20\nSoap,5\nBad,x"], "p.csv", {
          type: "text/csv",
        }),
      ],
    },
  });
  await screen.findByText("1 product ready to save");
  expect(f.file).toHaveBeenCalledTimes(1);
  expect(f.file.mock.calls[0][0].dryRun).toBe(true);
  expect(document.body.textContent).toContain("1 could not be read");
  fireEvent.click(screen.getByRole("checkbox", { name: /I may use/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save 1 product" }));
  await screen.findByText("1 product saved");
  expect(f.file.mock.calls[1][0]).toMatchObject({
    dryRun: false,
    replaceStock: false,
    products: [{ title: "Ink" }],
  });
});

it("saves a typed product hidden, in cents", async () => {
  open("Type it in");
  const type = (label: RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type(/^Product name/, "Ink");
  type(/^Price/, "19.99");
  type(/^Stock/, "3");
  type(/^Delivery price for each item/, "9.50");
  fireEvent.click(screen.getByRole("button", { name: "Save product" }));
  await waitFor(() => expect(f.create).toHaveBeenCalled());
  expect(f.create.mock.calls[0][0]).toMatchObject({
    title: "Ink",
    priceCents: 1999,
    inventoryCount: 3,
    shippingCents: 950,
    isActive: false,
  });
  expect(screen.getByText(/Ink is saved, hidden for now/)).toBeInTheDocument();
});
