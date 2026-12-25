import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtistSetupContext } from "@/features/onboarding/ArtistSetupContext";
const mocks = vi.hoisted(() => ({ mutate: vi.fn(), onSaved: vi.fn(), user: { id: "qa-artist", role: "artist" }, settings: {} as Record<string, unknown> }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/trpc", () => ({ trpc: {
  artistSettings: { get: { useQuery: () => ({ data: mocks.settings, isLoading: false }) }, upsert: { useMutation: () => ({ mutate: mocks.mutate, isPending: false }) } },
  useUtils: () => ({ artistSettings: { invalidate: vi.fn() } }),
} }));
vi.mock("@/components/tooltip-tour/TourHelp", () => ({ TourHelp: () => null }));
import { BusinessEditor } from "./SettingsEditors";
const editor = () => <ArtistSetupContext.Provider value={{ step: "business", onSaved: mocks.onSaved, progress: <p>Finish setup · 1 of 5 complete</p> }}><BusinessEditor /></ArtistSetupContext.Provider>;
beforeEach(() => { sessionStorage.clear(); vi.clearAllMocks(); mocks.settings = {}; });
describe("business setup form", () => {
  it("shows setup progress within the page and removes redirecting navigation", () => {
    render(editor());
    expect(screen.getByText("Finish setup · 1 of 5 complete").closest(".v3-screen")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
    expect(screen.queryByRole("link", { name: "tattoi" })).toBeNull();
  });
  it("restores unsaved business details after remounting", () => {
    const first = render(editor());
    fireEvent.change(screen.getByLabelText("Business name"), { target: { value: "My solo studio" } });
    fireEvent.change(screen.getByLabelText("Studio address (required)"), { target: { value: "Test address" } });
    first.unmount();
    render(editor());
    expect((screen.getByLabelText("Business name") as HTMLInputElement).value).toBe("My solo studio");
    expect((screen.getByLabelText("Studio address (required)") as HTMLInputElement).value).toBe("Test address");
  });
  it("does not share a setup draft with another account", () => {
    const first = render(editor());
    fireEvent.change(screen.getByLabelText("Business name"), { target: { value: "Private draft" } });
    first.unmount();
    mocks.user.id = "other-artist";
    render(editor());
    expect((screen.getByLabelText("Business name") as HTMLInputElement).value).toBe("");
    mocks.user.id = "qa-artist";
  });
});

/* A new account is stored as Brisbane, so that is what the server sends before this form is first saved. */
describe("the time zone in Business details", () => {
  const NEW_ACCOUNT = { id: 0, businessCountry: "AU", businessAddress: null, timeZone: "Australia/Brisbane" };
  const phone = (timeZone: string | (() => never)) => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...real.call(this), timeZone: typeof timeZone === "string" ? timeZone : timeZone() };
    });
  };
  const zone = () => (screen.getByLabelText(/^Time zone/) as HTMLSelectElement).value;
  const country = (value: string) => fireEvent.change(screen.getByLabelText("Country"), { target: { value } });
  const save = () => {
    fireEvent.submit(document.querySelector("form")!);
    return mocks.mutate.mock.calls.at(-1)![0];
  };
  afterEach(() => vi.restoreAllMocks());

  it.each(["Australia/Perth", "Australia/Sydney", "Pacific/Auckland", "Australia/Lord_Howe"])("starts first setup from a phone in %s", timeZone => {
    phone(timeZone);
    mocks.settings = NEW_ACCOUNT;
    render(editor());
    expect(zone()).toBe(timeZone);
    expect(save()).toMatchObject({ timeZone });
  });

  it("switches to Auckland when New Zealand is chosen, and back again", () => {
    phone("Australia/Perth");
    mocks.settings = NEW_ACCOUNT;
    render(editor());
    country("NZ");
    expect(zone()).toBe("Pacific/Auckland");
    expect(save()).toMatchObject({ businessCountry: "NZ", timeZone: "Pacific/Auckland" });
    country("AU");
    expect(zone()).toBe("Australia/Perth");
  });

  it.each([["UTC"], [() => { throw new Error("no zone"); }]])("uses Brisbane only when the phone's zone cannot be read", unread => {
    phone(unread as string);
    mocks.settings = NEW_ACCOUNT;
    render(editor());
    expect(zone()).toBe("Australia/Brisbane");
  });

  it("never changes a saved zone by itself", () => {
    phone("Australia/Perth");
    // an artist past setup, saved as Brisbane, on a phone that is elsewhere
    mocks.settings = { ...NEW_ACCOUNT, id: 7, businessAddress: "1 Queen St, Brisbane" };
    const live = render(<BusinessEditor />);
    expect(zone()).toBe("Australia/Brisbane");
    country("NZ");
    expect(zone()).toBe("Australia/Brisbane");
    expect(save()).toMatchObject({ timeZone: "Australia/Brisbane" });
    live.unmount();
    // the same for one who has not saved an address but is not in setup
    mocks.settings = { ...NEW_ACCOUNT, id: 7 };
    const settings = render(<BusinessEditor />);
    expect(zone()).toBe("Australia/Brisbane");
    settings.unmount();
    // and in setup once the details, or another zone, are saved
    mocks.settings = { ...NEW_ACCOUNT, id: 7, timeZone: "Australia/Hobart" };
    render(editor());
    expect(zone()).toBe("Australia/Hobart");
  });
});
