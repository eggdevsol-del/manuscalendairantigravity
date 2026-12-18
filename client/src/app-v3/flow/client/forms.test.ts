import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONSENT_TEMPLATE,
  DEFAULT_MEDICAL_TEMPLATE,
} from "@shared/formTemplates";
import { careArcs, careOf, steps } from "./aftercare";
import {
  boldRuns,
  formLines,
  oneSigning,
  previousSigning,
  questionsOf,
  signingOrder,
  validSignature,
  type FormRow,
} from "./forms";
import { signatureSize } from "./SignaturePad";

const med = (p: Partial<FormRow> = {}): FormRow => ({
  id: 2,
  formType: "medical_release",
  title: "Medical",
  content: DEFAULT_MEDICAL_TEMPLATE,
  status: "pending",
  appointmentId: 502,
  artistId: "kai",
  ...p,
});
const con = (p: Partial<FormRow> = {}): FormRow => ({
  id: 1,
  formType: "procedure_consent",
  title: "Consent",
  content: DEFAULT_CONSENT_TEMPLATE,
  status: "pending",
  appointmentId: 502,
  artistId: "kai",
  ...p,
});
const signedWith = (
  form: FormRow,
  answers: Record<string, string>,
  photo = false,
  at = "2026-12-10 01:00:00"
): FormRow => ({
  ...form,
  id: form.id + 100,
  appointmentId: 501,
  status: "signed",
  signedAt: at,
  formData: JSON.stringify({
    answers,
    photoPermission: photo,
    content: form.content,
  }),
});

describe("the artist's forms", () => {
  it("reads a medical form's numbered lines as its questions, as the server does", () => {
    expect(questionsOf(med()).map(q => q.id)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
    ]);
    expect(questionsOf(con())).toEqual([]);
    const lines = formLines(
      "Intro\n1. Any allergies?\nThanks",
      "medical_release"
    );
    expect(lines).toEqual([
      { kind: "text", text: "Intro" },
      { kind: "question", id: "1", text: "Any allergies?" },
      { kind: "text", text: "Thanks" },
    ]);
  });
  it("keeps bold runs and signs medical first", () => {
    expect(boldRuns("**A** b")).toEqual([
      { text: "A", bold: true },
      { text: " b", bold: false },
    ]);
    expect(signingOrder([con(), med()]).map(f => f.formType)).toEqual([
      "medical_release",
      "procedure_consent",
    ]);
  });
  it("only takes a PNG data URL the server accepts", () => {
    expect(validSignature("data:image/png;base64,AAAA")).toBe(true);
    expect(validSignature("Sam Carter")).toBe(false);
    expect(validSignature("data:image/png;base64," + "A".repeat(500000))).toBe(
      false
    );
  });
});

describe("Nothing changed", () => {
  const yes = { "1": "no", "2": "no", "3": "no", "4": "no", "5": "yes" };
  it("repeats the last signing with the same artist when the forms are word for word the same", () => {
    const all = [signedWith(med(), yes), signedWith(con(), {}, true)];
    expect(previousSigning([med(), con()], all)).toEqual({
      signedAt: "2026-12-10 01:00:00",
      answers: yes,
      photoPermission: true,
    });
  });
  it("is not offered when the artist changed a form, or for another artist", () => {
    const changed = [
      signedWith(
        med({ content: DEFAULT_MEDICAL_TEMPLATE + "\n6. New question?" }),
        yes
      ),
      signedWith(con(), {}),
    ];
    expect(previousSigning([med(), con()], changed)).toBeNull();
    const other = [
      signedWith(med({ artistId: "lena" }), yes),
      signedWith(con({ artistId: "lena" }), {}),
    ];
    expect(previousSigning([med(), con()], other)).toBeNull();
    expect(
      previousSigning(
        [med(), con()],
        [signedWith(med(), { "1": "no" }), signedWith(con(), {})]
      )
    ).toBeNull();
  });
});

describe("aftercare", () => {
  const phases = [
    {
      id: 1,
      fromDay: 1,
      toDay: 2,
      label: "Fresh",
      instruction:
        "Keep the wrap on 4 hours. Wash with unscented soap, pat dry, no cream yet.",
    },
    {
      id: 2,
      fromDay: 3,
      toDay: 6,
      label: "Settling",
      instruction: "Ointment twice daily.",
    },
    {
      id: 3,
      fromDay: 7,
      toDay: 14,
      label: "Peeling",
      instruction: "Do not pick.",
    },
  ];
  it("finds today's phase in the artist's template", () => {
    const c = careOf({
      phases: [...phases].reverse(),
      totalDays: 14,
      daysSince: 10,
      isHealed: false,
    });
    expect(c.phases.map(p => p.id)).toEqual([1, 2, 3]);
    expect(c.index).toBe(2);
    expect(
      careOf({ phases, totalDays: 14, daysSince: 40, isHealed: true })
    ).toMatchObject({ day: 14, healed: true });
  });
  it("splits an instruction into its sentences, as written", () => {
    expect(steps(phases[0].instruction)).toEqual([
      "Keep the wrap on 4 hours.",
      "Wash with unscented soap, pat dry, no cream yet.",
    ]);
    expect(steps("Thin layer of ointment twice daily")).toEqual([
      "Thin layer of ointment twice daily",
    ]);
  });
  it("draws one arc per phase and marks today", () => {
    const c = careOf({ phases, totalDays: 14, daysSince: 10, isHealed: false });
    const { arcs, marker } = careArcs(c, 232, 12);
    expect(arcs).toHaveLength(3);
    expect(arcs.map(a => a.fill)).toEqual([1, 1, 0.5]);
    expect(arcs[2].now).toBe(true);
    expect(marker).not.toBeNull();
  });
});

describe("one signing", () => {
  it("covers one sitting's forms, one of each kind, and leaves the rest", () => {
    const f = (id: number, formType: string, appointmentId: number) => ({
      id,
      formType,
      appointmentId,
    });
    expect(
      oneSigning([
        f(4, "procedure_consent", 501),
        f(3, "medical_release", 501),
        f(5, "medical_release", 501),
        f(6, "procedure_consent", 502),
      ]).map(x => x.id)
    ).toEqual([3, 4]);
  });
});

describe("the stored signature", () => {
  it("keeps the pad's shape instead of stretching it", () => {
    expect(
      signatureSize({ strokes: [], typed: false, aspect: 326 / 154 })
    ).toEqual({
      w: 600,
      h: 283,
    });
    expect(signatureSize({ strokes: [], typed: true })).toEqual({
      w: 600,
      h: 180,
    });
    expect(signatureSize({ strokes: [], typed: false, aspect: 20 }).h).toBe(
      120
    );
  });
});
