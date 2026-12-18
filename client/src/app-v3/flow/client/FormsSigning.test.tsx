import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CONSENT_TEMPLATE,
  DEFAULT_MEDICAL_TEMPLATE,
} from "@shared/formTemplates";

const SIG = "data:image/png;base64,iVBORw0KGgo=";
const m = vi.hoisted(() => ({
  history: [] as unknown[],
  sign: vi.fn(),
  save: vi.fn(),
  invalidate: vi.fn(),
  // each list the sheet refreshes, so a test can say which were read again
  refetched: [] as string[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "me", name: "Sam Carter" } }),
}));
vi.mock("@/lib/trpc", () => {
  const inv = (name: string) => ({
    invalidate: () => {
      m.refetched.push(name);
      return m.invalidate();
    },
  });
  return {
    trpc: {
      auth: {
        me: {
          useQuery: () => ({
            data: { name: "Sam Carter", savedSignature: SIG },
          }),
        },
        updateProfile: { useMutation: () => ({ mutate: m.save }) },
      },
      clientProfile: {
        getConsentForms: {
          useQuery: () => ({ data: m.history, isLoading: false }),
        },
      },
      forms: { signForms: { useMutation: () => ({ mutateAsync: m.sign }) } },
      useUtils: () => ({
        appointments: inv("appointments"),
        forms: inv("forms"),
        clientProfile: inv("clientProfile"),
        projects: inv("projects"),
        dashboard: inv("dashboard"),
        auth: { me: inv("auth.me") },
      }),
    },
  };
});
import { FormsSigning } from "./FormsSigning";

const forms = [
  {
    id: 61,
    formType: "procedure_consent",
    title: "Tattoo Procedure Consent",
    content: DEFAULT_CONSENT_TEMPLATE,
    status: "pending",
    appointmentId: 501,
    artistId: "kai",
  },
  {
    id: 62,
    formType: "medical_release",
    title: "Medical History & Release",
    content: DEFAULT_MEDICAL_TEMPLATE,
    status: "pending",
    appointmentId: 501,
    artistId: "kai",
  },
];

beforeEach(() => {
  m.history = [];
  m.sign.mockReset();
  m.save.mockReset();
  m.invalidate.mockReset();
  m.refetched = [];
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

const answerAllNo = () =>
  fireEvent.click(screen.getByRole("button", { name: "None of these apply" }));
const tickRead = () =>
  fireEvent.click(
    screen.getByRole("checkbox", { name: /I have read both forms/ })
  );
const useSaved = () =>
  fireEvent.click(
    screen.getByRole("switch", { name: "Use my saved signature" })
  );

describe("the Forms sheet", () => {
  it("shows the artist's forms word for word, with one Yes and No pair per question", () => {
    render(<FormsSigning pendingForms={forms} artistName="Kai Nakamura" />);
    expect(
      screen.getByText(
        "Do you have any heart conditions, epilepsy, or diabetes?"
      )
    ).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Yes" })).toHaveLength(5);
    // the consent text is there, folded away until asked for
    const reveal = screen.getByRole("button", {
      name: "Read the consent form",
    });
    expect(reveal.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(reveal);
    expect(
      screen.getByText(
        /I understand that a tattoo is an irreversible modification/
      )
    ).toBeTruthy();
    expect(screen.getByText("Answer the 5 questions")).toBeTruthy();
  });

  it("says what is missing and sends nothing until everything is done", async () => {
    render(<FormsSigning pendingForms={forms} artistName="Kai Nakamura" />);
    const sign = screen.getByRole("button", { name: "Sign both forms" });
    fireEvent.click(sign);
    expect(m.sign).not.toHaveBeenCalled();
    answerAllNo();
    expect(screen.getByText("Tick that you have read both forms")).toBeTruthy();
    tickRead();
    expect(screen.getByText("Add your signature")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Yes" })[4]);
    expect(
      screen.getByText("Kai will see this and check with you before starting.")
    ).toBeTruthy();
  });

  it("signs both forms in one call, with the medical answers and the photo choice", async () => {
    m.sign.mockResolvedValue({ signed: 2 });
    render(
      <FormsSigning
        pendingForms={forms}
        artistName="Kai Nakamura"
        appointmentId={501}
      />
    );
    answerAllNo();
    fireEvent.click(
      screen.getByRole("switch", { name: "OK to share photos of my tattoo" })
    );
    tickRead();
    useSaved();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign both forms" }));
    });
    expect(m.sign).toHaveBeenCalledTimes(1);
    expect(m.sign.mock.calls[0][0]).toEqual({
      formIds: [62, 61],
      signature: SIG,
      answers: { "1": "no", "2": "no", "3": "no", "4": "no", "5": "no" },
      photoPermission: true,
    });
    expect(screen.getByText("Signed just now")).toBeTruthy();
  });

  it("says nothing was signed when the forms are refused, and tries again with all of them", async () => {
    m.sign.mockRejectedValueOnce(
      new Error(
        "These forms are already signed. Contact your artist to record an amendment."
      )
    );
    const onSuccess = vi.fn();
    render(
      <FormsSigning
        pendingForms={forms}
        artistName="Kai Nakamura"
        onSuccess={onSuccess}
      />
    );
    answerAllNo();
    tickRead();
    useSaved();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign both forms" }));
    });
    expect(screen.getByRole("alert").textContent).toMatch(
      /^Nothing was signed: These forms are already signed\. Contact your artist to record an amendment\.Your forms are signed together, so none is signed until all of them are\.$/
    );
    // what is pending is read again everywhere it shows, the page's own list (clientProfile) included,
    // without the success callback that closes some panels; the answers stay as given
    expect(m.refetched).toEqual(
      expect.arrayContaining([
        "appointments",
        "forms",
        "clientProfile",
        "projects",
      ])
    );
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.queryByText("Signed just now")).toBeNull();
    m.sign.mockResolvedValue({ signed: 2 });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign both forms" }));
    });
    expect(m.sign).toHaveBeenCalledTimes(2);
    expect(m.sign.mock.calls[1][0].formIds).toEqual([62, 61]);
    expect(screen.getByText("Signed just now")).toBeTruthy();
  });

  it("shows a form added since the sheet opened, and asks for the tick again", async () => {
    m.sign.mockRejectedValueOnce(
      new Error("Your forms changed. Refresh and sign again.")
    );
    const nine = {
      id: 63,
      formType: "form_9",
      title: "",
      content: "I am over 18 and not affected by alcohol or drugs.",
      status: "pending",
      appointmentId: 501,
      artistId: "kai",
    };
    const { rerender } = render(
      <FormsSigning pendingForms={forms} artistName="Kai Nakamura" />
    );
    answerAllNo();
    tickRead();
    useSaved();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign both forms" }));
    });
    expect(screen.getByRole("alert").textContent).toMatch(
      /Your forms changed\. Refresh and sign again\./
    );
    // the refetch brings the artist's Form 9
    rerender(
      <FormsSigning pendingForms={[...forms, nine]} artistName="Kai Nakamura" />
    );
    expect(screen.getByRole("heading", { name: "Form 9" })).toBeTruthy();
    // the refusal has done its work: it no longer asks for a refresh that has happened
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Read this form" }));
    expect(
      screen.getByText("I am over 18 and not affected by alcohol or drugs.")
    ).toBeTruthy();
    const read = screen.getByRole("checkbox", {
      name: /I have read all 3 forms/,
    });
    expect(read.getAttribute("aria-checked")).toBe("false");
    m.sign.mockResolvedValue({ signed: 3 });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign all 3 forms" }));
    });
    expect(m.sign).toHaveBeenCalledTimes(1);
    fireEvent.click(read);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign all 3 forms" }));
    });
    expect(m.sign).toHaveBeenCalledTimes(2);
    expect(m.sign.mock.calls[1][0].formIds).toEqual([62, 61, 63]);
  });

  it("offers Nothing changed when the same artist's forms were signed before", async () => {
    m.history = [
      {
        ...forms[1],
        id: 162,
        appointmentId: 500,
        status: "signed",
        signedAt: "2026-12-01 01:00:00",
        formData: JSON.stringify({
          answers: { 1: "no", 2: "no", 3: "no", 4: "no", 5: "yes" },
          photoPermission: false,
          content: DEFAULT_MEDICAL_TEMPLATE,
        }),
      },
      {
        ...forms[0],
        id: 161,
        appointmentId: 500,
        status: "signed",
        signedAt: "2026-12-01 01:00:00",
        formData: JSON.stringify({
          answers: {},
          photoPermission: false,
          content: DEFAULT_CONSENT_TEMPLATE,
        }),
      },
    ];
    m.sign.mockResolvedValue({ signed: 2 });
    render(<FormsSigning pendingForms={forms} artistName="Kai Nakamura" />);
    expect(screen.getByText(/Anything changed since/)).toBeTruthy();
    // the consent being signed again can be read right there
    fireEvent.click(
      screen.getByRole("button", { name: "Read the consent form" })
    );
    expect(
      screen.getByText(
        /I understand that a tattoo is an irreversible modification/
      )
    ).toBeTruthy();
    expect(
      screen.getByText(/the same consent form,\s+word for word/)
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Nothing changed, sign" })
      );
    });
    expect(m.sign).toHaveBeenCalledTimes(1);
    expect(m.sign.mock.calls[0][0]).toMatchObject({
      formIds: [62, 61],
      signature: SIG,
      photoPermission: false,
    });
    expect(m.sign.mock.calls[0][0].answers["5"]).toBe("yes");
  });

  it("signs only one sitting's forms, one of each kind, and shows every form it signs", async () => {
    m.sign.mockResolvedValue({ signed: 3 });
    const other = { ...forms[1], id: 72, appointmentId: 502 };
    const nine = {
      id: 63,
      formType: "form_9",
      title: "Studio policy",
      content: "Arrive ten minutes early.",
      status: "pending",
      appointmentId: 501,
      artistId: "kai",
    };
    render(
      <FormsSigning
        pendingForms={[...forms, other, nine]}
        artistName="Kai Nakamura"
        appointmentId={501}
      />
    );
    expect(screen.getByText("3 forms, one signature")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Read this form" }));
    expect(screen.getByText("Arrive ten minutes early.")).toBeTruthy();
    answerAllNo();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /I have read all 3 forms/ })
    );
    useSaved();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign all 3 forms" }));
    });
    expect(m.sign).toHaveBeenCalledTimes(1);
    expect(m.sign.mock.calls[0][0].formIds).toEqual([62, 61, 63]);
  });

  it('never cuts a missing artist name to "Your"', () => {
    render(<FormsSigning pendingForms={forms} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Yes" })[0]);
    expect(
      screen.getByText(
        "Your artist will see this and check with you before starting."
      )
    ).toBeTruthy();
  });
});
