import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queries: {} as Record<string, { data?: unknown }>,
  mutate: vi.fn(),
  fetch: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: {
      id: "qa-artist",
      role: "artist",
      name: "Mika",
      bio: "Fine line",
      city: "Hobart",
    },
  }),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return () => ({
            data: undefined,
            isLoading: false,
            isFetched: true,
            isError: false,
            isFetching: false,
            refetch: vi.fn(),
            ...mocks.queries[name],
          });
        if (key === "useMutation")
          return () => ({
            mutate: vi.fn(),
            mutateAsync: (input: unknown) => mocks.mutate(name, input),
            reset: vi.fn(),
            isPending: false,
          });
        if (key === "useUtils") return () => node([]);
        if (key === "fetch")
          return (input: unknown) => mocks.fetch(name, input);
        if (key === "invalidate")
          return () => {
            mocks.invalidate(name);
            return Promise.resolve();
          };
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});
import { ToastHost } from "../Toast";
import { BookingCard, cleanSlug } from "./BookingCard";

const funnelCalls = () =>
  mocks.mutate.mock.calls.filter(
    ([name]) => name === "funnel.updateFunnelSettings"
  );

beforeEach(() => {
  mocks.mutate.mockReset();
  mocks.mutate.mockResolvedValue({ success: true });
  mocks.fetch.mockReset();
  mocks.fetch.mockResolvedValue({ available: true });
  mocks.invalidate.mockReset();
  mocks.queries = {
    "funnel.getFunnelSettings": {
      data: { publicSlug: "mika-ink", funnelEnabled: 1, styleOptions: [] },
    },
    "funnel.checkSlugAvailability": { data: { available: true } },
    "artistSettings.get": {
      data: { businessName: "Mika Ink Pty Ltd", displayName: "Mika Ink" },
    },
  };
});

function mount() {
  return render(
    <>
      <BookingCard />
      <ToastHost />
    </>
  );
}

describe("BookingCard: the link name", () => {
  it("makes what is typed into a link name", () => {
    expect(cleanSlug("Mika Ink!")).toBe("mikaink");
    expect(cleanSlug("mika-INK_2")).toBe("mika-ink2");
  });

  it("never saves a new name by itself, and says which old links still work", async () => {
    mount();
    const input = screen.getByLabelText("Your link");
    fireEvent.change(input, { target: { value: "mika-tattoo" } });
    await waitFor(() =>
      expect(screen.getByText("This name is free")).toBeVisible()
    );
    expect(funnelCalls()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Change link" }));
    const sheet = await screen.findByRole("dialog", {
      name: "Change your link",
    });
    // /shop/ and /events/ follow an old name too (storefront.ts uses findArtistBySlug)
    expect(sheet).toHaveTextContent(
      /mika-ink, still opens your page, booking form, shop and events, and no one else can take it/
    );
    expect(sheet).not.toHaveTextContent(/keeps bringing people/);
    expect(sheet).not.toHaveTextContent(/stops working/);
    expect(funnelCalls()).toEqual([]);
    await act(async () => {
      fireEvent.click(
        within(sheet).getByRole("button", { name: "Change my link" })
      );
    });
    expect(funnelCalls()).toEqual([
      ["funnel.updateFunnelSettings", { publicSlug: "mika-tattoo" }],
    ]);
  });

  it("will not offer a name someone else has", async () => {
    mocks.queries["funnel.checkSlugAvailability"] = {
      data: { available: false },
    };
    mount();
    fireEvent.change(screen.getByLabelText("Your link"), {
      target: { value: "taken-name" },
    });
    await waitFor(() =>
      expect(
        screen.getByText("Someone already has this link name")
      ).toBeVisible()
    );
    expect(screen.getByRole("button", { name: "Change link" })).toBeDisabled();
  });

  it("says so when the name was taken between the check and the change", async () => {
    // what the client really receives: the server masks its own message
    mocks.mutate.mockRejectedValue(
      new Error("Something couldn’t be saved or loaded. Please try again.")
    );
    mocks.fetch.mockResolvedValue({ available: false });
    mount();
    fireEvent.change(screen.getByLabelText("Your link"), {
      target: { value: "mika-tattoo" },
    });
    await waitFor(() =>
      expect(screen.getByText("This name is free")).toBeVisible()
    );
    fireEvent.click(screen.getByRole("button", { name: "Change link" }));
    const sheet = await screen.findByRole("dialog", {
      name: "Change your link",
    });
    await act(async () => {
      fireEvent.click(
        within(sheet).getByRole("button", { name: "Change my link" })
      );
    });
    expect(within(sheet).getByRole("alert")).toHaveTextContent(
      "Someone else has that link name now"
    );
    expect(mocks.fetch).toHaveBeenCalledWith("funnel.checkSlugAvailability", {
      slug: "mika-tattoo",
    });
    expect(mocks.invalidate).toHaveBeenCalledWith(
      "funnel.checkSlugAvailability"
    );
    expect(screen.getByLabelText("Your link")).toHaveValue("mika-tattoo");
  });

  it("shows the plain error when the name is still free", async () => {
    mocks.mutate.mockRejectedValue(
      new Error("Something couldn’t be saved or loaded. Please try again.")
    );
    mount();
    fireEvent.change(screen.getByLabelText("Your link"), {
      target: { value: "mika-tattoo" },
    });
    await waitFor(() =>
      expect(screen.getByText("This name is free")).toBeVisible()
    );
    fireEvent.click(screen.getByRole("button", { name: "Change link" }));
    const sheet = await screen.findByRole("dialog", {
      name: "Change your link",
    });
    await act(async () => {
      fireEvent.click(
        within(sheet).getByRole("button", { name: "Change my link" })
      );
    });
    expect(within(sheet).getByRole("alert")).not.toHaveTextContent(
      "Someone else"
    );
    expect(within(sheet).getByRole("alert")).toHaveTextContent(/try again/i);
  });

  it("reads the saved name as the artist's own link", () => {
    mount();
    expect(screen.getByText("This is your link")).toBeVisible();
  });

  it("says when the server reads a typed name as the artist's own, and offers no change", async () => {
    mocks.queries["funnel.getFunnelSettings"] = {
      data: { publicSlug: "Mika-Ink", funnelEnabled: 1 },
    };
    mocks.queries["funnel.checkSlugAvailability"] = {
      data: { available: true, reason: "own" },
    };
    mount();
    fireEvent.change(screen.getByLabelText("Your link"), {
      target: { value: "mika-ink" },
    });
    await waitFor(() =>
      expect(screen.getByText("This is your link")).toBeVisible()
    );
    expect(screen.getByRole("button", { name: "Change link" })).toBeDisabled();
  });

  it("says why a name cannot be used before asking the server", async () => {
    mount();
    const input = screen.getByLabelText("Your link");
    fireEvent.change(input, { target: { value: "settings" } });
    expect(
      screen.getByText("This name is kept for a Tattoi page. Try another")
    ).toBeVisible();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Change link" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "mika--ink" } });
    expect(
      screen.getByText(
        "Use 3 to 50 letters, numbers and single hyphens, starting and ending with a letter or number"
      )
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Change link" })).toBeDisabled();
  });

  it("says it couldn't check, not that the name is taken, when the check fails", async () => {
    mocks.queries["funnel.checkSlugAvailability"] = {
      data: undefined,
      isError: true,
    } as never;
    mount();
    fireEvent.change(screen.getByLabelText("Your link"), {
      target: { value: "mika-tattoo" },
    });
    await waitFor(() =>
      expect(
        screen.getByText("Couldn’t check this name. Try again in a moment")
      ).toBeVisible()
    );
    expect(screen.queryByText(/already has this link name/)).toBeNull();
    expect(screen.getByRole("button", { name: "Change link" })).toBeDisabled();
  });

  it("shows the server's words when someone took the name in the same moment", async () => {
    mocks.mutate.mockRejectedValue(
      Object.assign(
        new Error("Someone just took that link name. Try another."),
        { data: { code: "CONFLICT" } }
      )
    );
    mount();
    fireEvent.change(screen.getByLabelText("Your link"), {
      target: { value: "mika-tattoo" },
    });
    await waitFor(() =>
      expect(screen.getByText("This name is free")).toBeVisible()
    );
    fireEvent.click(screen.getByRole("button", { name: "Change link" }));
    const sheet = await screen.findByRole("dialog", {
      name: "Change your link",
    });
    await act(async () => {
      fireEvent.click(
        within(sheet).getByRole("button", { name: "Change my link" })
      );
    });
    expect(within(sheet).getByRole("alert")).toHaveTextContent(
      "Someone just took that link name. Try another."
    );
    // the server said what happened, so the name is not asked about again
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("says plainly that with bookings off the page stays up, closed", () => {
    mocks.queries["funnel.getFunnelSettings"] = {
      data: { publicSlug: "mika-ink", funnelEnabled: 0 },
    };
    const { container } = mount();
    expect(
      screen.getByRole("switch", { name: "Taking bookings" })
    ).not.toBeChecked();
    expect(
      screen.getByText(
        "Your page stays up and says bookings are closed, with its request button turned off until you turn this back on."
      )
    ).toBeVisible();
    expect(container.querySelector(".tf-set-pg-cta")).toHaveTextContent(
      "Bookings are currently closed"
    );
    expect(container.textContent).not.toMatch(/not found|cannot be found/i);
  });
});

describe("BookingCard: the preview", () => {
  it("shows what the live page shows: display name, the bio, @link", () => {
    const { container } = mount();
    const phone = container.querySelector(".tf-set-phone")!;
    expect(phone).toHaveTextContent("Mika Ink");
    expect(phone).not.toHaveTextContent("Pty Ltd");
    expect(phone).toHaveTextContent("@mika-ink");
    expect(phone).toHaveTextContent("Fine line");
    expect(phone.querySelector(".tf-set-pg-cta")).toHaveTextContent(
      "Request a booking"
    );
  });

  it("shows the city only when the page shows it, and keywords", () => {
    mocks.queries["artistSettings.get"] = {
      data: { displayName: null, showCity: 0, keywords: "Fine line, Floral" },
    };
    const { container } = mount();
    const phone = container.querySelector(".tf-set-phone")!;
    expect(phone).toHaveTextContent("Mika");
    expect(phone).toHaveTextContent("Fine line · Floral");
    expect(phone).not.toHaveTextContent("Hobart");
  });

  it("shows the city when the page is set to show it", () => {
    mocks.queries["artistSettings.get"] = { data: { showCity: 1 } };
    const { container } = mount();
    expect(container.querySelector(".tf-set-phone")).toHaveTextContent(
      "Hobart"
    );
  });
});

describe("BookingCard: Show my studio name and address", () => {
  const studioSwitch = () =>
    screen.getByRole("switch", { name: "Show my studio name and address" });
  const studioSaves = () =>
    mocks.mutate.mock.calls.filter(
      ([name, input]) =>
        name === "artistSettings.upsert" &&
        "showStudioAddress" in (input as object)
    );

  it("is off by default and says the page shows no address", () => {
    mount();
    expect(studioSwitch()).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText(/^Off: your page shows no address/)
    ).toBeInTheDocument();
    expect(studioSaves()).toEqual([]);
  });

  it("saves 1 at once and says what the page will show", async () => {
    mocks.queries["artistSettings.get"] = {
      data: {
        businessName: "Mika Ink",
        businessAddress: "4 Elizabeth St, Hobart",
      },
    };
    mount();
    await act(async () => {
      fireEvent.click(studioSwitch());
    });
    expect(studioSaves()).toEqual([
      ["artistSettings.upsert", { showStudioAddress: 1 }],
    ]);
    expect(mocks.invalidate).toHaveBeenCalledWith("feed");
  });

  it("shows the saved choice with the studio, and turns it off with 0", async () => {
    mocks.queries["artistSettings.get"] = {
      data: {
        businessName: "Mika Ink",
        businessAddress: "4 Elizabeth St, Hobart",
        showStudioAddress: 1,
      },
    };
    mount();
    expect(studioSwitch()).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByText("Your page shows Mika Ink, 4 Elizabeth St, Hobart.")
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(studioSwitch());
    });
    expect(studioSaves()).toEqual([
      ["artistSettings.upsert", { showStudioAddress: 0 }],
    ]);
  });

  it("says where to add the studio when none is saved", () => {
    mocks.queries["artistSettings.get"] = { data: { showStudioAddress: 1 } };
    mount();
    expect(
      screen.getByText(
        "On, but you have no studio name or address yet. Add them in Business details."
      )
    ).toBeInTheDocument();
  });

  it("puts the switch back and says so when saving fails", async () => {
    mocks.mutate.mockRejectedValue(new Error("offline"));
    mount();
    await act(async () => {
      fireEvent.click(studioSwitch());
    });
    expect(studioSwitch()).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText("Showing your studio did not save. Try again.")
    ).toBeInTheDocument();
  });
});
