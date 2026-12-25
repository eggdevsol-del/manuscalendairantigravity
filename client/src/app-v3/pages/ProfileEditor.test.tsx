import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  mutate: vi.fn(),
  onSuccess: null as any,
  user: {} as any,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: m.user, loading: false, refresh: vi.fn() }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    auth: {
      updateProfile: {
        useMutation: (options: any) => {
          m.onSuccess = options.onSuccess;
          return { mutate: m.mutate, reset: vi.fn(), isPending: false };
        },
      },
    },
    upload: {
      uploadImage: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
  },
}));
vi.mock("@/components/tooltip-tour/TourHelp", () => ({ TourHelp: () => null }));
import { AccountEditor } from "./SettingsEditors";

const born = () => screen.getByLabelText(/^Date of birth/) as HTMLInputElement;
const save = () => {
  fireEvent.submit(document.querySelector("form")!);
  return m.mutate.mock.calls.at(-1)?.[0];
};
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  m.user = {
    id: "mika",
    name: "Mika",
    role: "artist",
    birthday: "1990-04-02 00:00:00",
    gender: "female",
  };
});

describe("emptying a field on the profile", () => {
  it("sends the empty values, so they are removed", () => {
    render(<AccountEditor />);
    fireEvent.change(born(), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Gender"), {
      target: { value: "" },
    });
    expect(save()).toMatchObject({ birthday: "", gender: "" });
  });

  it("tells a client their date of birth stays, and asks for one", () => {
    m.user = { ...m.user, role: "client" };
    render(<AccountEditor />);
    expect(born()).toBeRequired();
    expect(
      screen.getByText(/You can change your date of birth but not remove it/)
    ).toBeVisible();
  });

  it("does not ask a client who never gave one", () => {
    m.user = { ...m.user, role: "client", birthday: null };
    render(<AccountEditor />);
    expect(born()).not.toBeRequired();
    // left out, as the server reads "unchanged"
    expect(save().birthday).toBeUndefined();
  });
});

describe("a profile form opened with old account details", () => {
  it("sends neither a date of birth nor a gender nobody changed here", () => {
    m.user = { ...m.user, birthday: null, gender: null };
    render(<AccountEditor />);
    fireEvent.change(screen.getByLabelText("Phone"), {
      target: { value: "0400 000 000" },
    });
    const sent = save();
    expect(sent.phone).toBe("0400 000 000");
    expect(sent.birthday).toBeUndefined();
    expect(sent.gender).toBeUndefined();
  });

  it("shows what was given elsewhere once it is read, so a client is not stopped", () => {
    m.user = { ...m.user, role: "client", birthday: null, gender: null };
    const view = render(<AccountEditor />);
    fireEvent.change(screen.getByLabelText("Phone"), {
      target: { value: "0400 000 000" },
    });
    // Book now saved it to the account, and auth.me was read again
    m.user = { ...m.user, birthday: "1990-04-02 00:00:00", gender: "other" };
    view.rerender(<AccountEditor />);
    expect(born().value).toBe("1990-04-02");
    expect(screen.getByLabelText("Gender")).toHaveValue("other");
    expect(screen.getByLabelText("Phone")).toHaveValue("0400 000 000");
    expect(document.querySelector("form")!.checkValidity()).toBe(true);
    expect(save().birthday).toBeUndefined();
  });

  it("keeps a change made here when the account is read again", () => {
    const view = render(<AccountEditor />);
    fireEvent.change(born(), { target: { value: "1991-05-06" } });
    m.user = { ...m.user, birthday: "1990-04-03 00:00:00", gender: "male" };
    view.rerender(<AccountEditor />);
    const sent = save();
    expect(sent.birthday).toBe("1991-05-06");
    expect(sent.gender).toBeUndefined();
  });

  it("can empty a gender it has just saved, before the account is read again", async () => {
    m.user = { ...m.user, gender: null };
    render(<AccountEditor />);
    const pick = (value: string) =>
      fireEvent.change(screen.getByLabelText("Gender"), { target: { value } });
    pick("female");
    const sent = save();
    expect(sent.gender).toBe("female");
    await act(async () => m.onSuccess({}, sent));
    pick("");
    expect(save().gender).toBe("");
  });
});
