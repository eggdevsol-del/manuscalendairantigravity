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
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "me", name: "Sam Carter" } }),
}));
vi.mock("@/lib/trpc", () => {
  const inv = { invalidate: vi.fn() };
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
      forms: { signForm: { useMutation: () => ({ mutateAsync: m.sign }) } },
      useUtils: () => ({
        appointments: inv,
        forms: inv,
        clientProfile: inv,
        projects: inv,
        dashboard: inv,
        auth: { me: inv },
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

  it("signs the medical form with its answers and the consent with the photo choice", async () => {
    m.sign.mockResolvedValue({ success: true });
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
    expect(m.sign).toHaveBeenCalledTimes(2);
    expect(m.sign.mock.calls[0][0]).toEqual({
      formId: 62,
      signature: SIG,
      answers: { "1": "no", "2": "no", "3": "no", "4": "no", "5": "no" },
    });
    expect(m.sign.mock.calls[1][0]).toEqual({
      formId: 61,
      signature: SIG,
      photoPermission: true,
    });
    expect(screen.getByText("Signed just now")).toBeTruthy();
  });

  it("says exactly which form was signed when the other is refused, and retries only what is left", async () => {
    m.sign
      .mockResolvedValueOnce({ success: true })
      .mockRejectedValueOnce(new Error("This form has already been signed."));
    render(<FormsSigning pendingForms={forms} artistName="Kai Nakamura" />);
    answerAllNo();
    tickRead();
    useSaved();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign both forms" }));
    });
    expect(screen.getByRole("alert").textContent).toMatch(
      /Medical History & Release is signed\. Tattoo Procedure Consent was not signed: This form has already been signed\./
    );
    m.sign.mockResolvedValue({ success: true });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign this form" }));
    });
    expect(m.sign).toHaveBeenCalledTimes(3);
    expect(m.sign.mock.calls[2][0].formId).toBe(61);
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
    m.sign.mockResolvedValue({ success: true });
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
    expect(m.sign.mock.calls[0][0].answers["5"]).toBe("yes");
    expect(m.sign).toHaveBeenCalledTimes(2);
  });

  it("signs only one sitting's forms, one of each kind, and shows every form it signs", async () => {
    m.sign.mockResolvedValue({ success: true });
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
    expect(m.sign.mock.calls.map(c => c[0].formId)).toEqual([62, 61, 63]);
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
