/* Pure rules for the Forms sheet. The forms are the artist's own templates, stored on each form row,
   so nothing here knows how many questions there are: a medical form's questions are its "N. question"
   lines, exactly as the server checks them (server/routers/forms.ts), and every other line is shown as
   written. A later sitting can be signed with "Nothing changed" only when the artist's forms are word
   for word the ones the client signed before. */

export type Answer = "yes" | "no";

export interface FormRow {
  id: number;
  formType: string;
  title: string | null;
  content: string | null;
  status?: string | null;
  appointmentId?: number | null;
  artistId?: string | null;
  signedAt?: string | null;
  formData?: string | null;
}

export type FormLine =
  | { kind: "question"; id: string; text: string }
  | { kind: "text"; text: string };

const QUESTION = /^(\d+)\.\s(.*)/;

/** A form's content line by line; a medical form's numbered lines are questions to answer. */
export function formLines(
  content: string | null,
  formType: string
): FormLine[] {
  return (content || "").split("\n").map(line => {
    const m = formType === "medical_release" ? QUESTION.exec(line) : null;
    return m
      ? { kind: "question", id: m[1], text: m[2].trim() }
      : { kind: "text", text: line };
  });
}

/** The questions of a medical form, in order. */
export function questionsOf(form: Pick<FormRow, "content" | "formType">) {
  return formLines(form.content, form.formType).filter(
    (l): l is Extract<FormLine, { kind: "question" }> => l.kind === "question"
  );
}

/** Bold runs written as **text**, the way the artist's template marks them. */
export function boldRuns(line: string): { text: string; bold: boolean }[] {
  return line
    .split(/(\*\*[^*]+\*\*)/g)
    .filter(Boolean)
    .map(part =>
      part.startsWith("**") && part.endsWith("**")
        ? { text: part.slice(2, -2), bold: true }
        : { text: part, bold: false }
    );
}

/** A form's title without the template's bold marks. */
export const formTitle = (f: Pick<FormRow, "title" | "formType">) =>
  (f.title || "").replace(/\*\*/g, "").trim() ||
  (f.formType === "medical_release"
    ? "Medical history"
    : f.formType === "form_9"
      ? "Form 9"
      : "Tattoo consent");

/** What was stored when a form was signed (server/routers/forms.ts writes it). */
export interface SignedData {
  answers: Record<string, Answer>;
  photoPermission: boolean;
  content: string | null;
}
export function signedData(form: Pick<FormRow, "formData">): SignedData | null {
  if (!form.formData) return null;
  try {
    const d = JSON.parse(form.formData);
    const answers: Record<string, Answer> = {};
    for (const [k, v] of Object.entries(d?.answers ?? {}))
      if (v === "yes" || v === "no") answers[k] = v;
    return {
      answers,
      photoPermission: d?.photoPermission === true,
      content: typeof d?.content === "string" ? d.content : null,
    };
  } catch {
    return null;
  }
}

/** The order the sheet shows and sends forms in: medical first, then the rest by id. */
export function signingOrder<T extends Pick<FormRow, "formType" | "id">>(
  forms: T[]
): T[] {
  const rank = (f: T) => (f.formType === "medical_release" ? 0 : 1);
  return [...forms].sort((a, b) => rank(a) - rank(b) || a.id - b.id);
}

/**
 * The forms one signing covers: those of one sitting and one artist (the first form's), at most one
 * of each kind, in signing order. Answers are keyed by question number, so forms from two sittings,
 * or two medical forms, are never signed together from one set of answers; the rest wait for their
 * own sheet. Forms whose sitting was deleted share no sitting, so the artist keeps two artists' forms
 * apart, as forms.signForms requires.
 */
export function oneSigning<
  T extends Pick<FormRow, "formType" | "id" | "appointmentId"> & {
    artistId?: string | null;
  },
>(forms: T[]): T[] {
  const ordered = signingOrder(forms);
  const sitting = ordered[0]?.appointmentId ?? null;
  const artist = ordered[0]?.artistId ?? null;
  const kinds = new Set<string>();
  return ordered.filter(f => {
    if (
      (f.appointmentId ?? null) !== sitting ||
      (f.artistId ?? null) !== artist ||
      kinds.has(f.formType)
    )
      return false;
    kinds.add(f.formType);
    return true;
  });
}

export interface Previous {
  signedAt: string;
  answers: Record<string, Answer>;
  photoPermission: boolean;
}

/**
 * The client's last signing that this one can repeat: the newest earlier sitting with the same artist
 * where every pending form was signed with word-for-word the same content. Null when anything differs,
 * so a changed template is always read and answered again.
 */
export function previousSigning(
  pending: FormRow[],
  all: FormRow[]
): Previous | null {
  if (!pending.length) return null;
  const artist = pending[0].artistId;
  if (!artist || pending.some(f => f.artistId !== artist)) return null;
  const here = pending[0].appointmentId;
  const signed = all.filter(
    f =>
      f.status === "signed" &&
      f.artistId === artist &&
      f.appointmentId !== here &&
      f.signedAt
  );
  const sittings = Array.from(new Set(signed.map(f => f.appointmentId)));
  const candidates = sittings
    .map(id => {
      const rows = signed.filter(f => f.appointmentId === id);
      const match = pending.map(p =>
        rows.find(
          r =>
            r.formType === p.formType &&
            (signedData(r)?.content ?? r.content) === p.content
        )
      );
      if (match.some(m => !m)) return null;
      const medical = match.find(m => m!.formType === "medical_release");
      const consent = match.find(m => m!.formType === "procedure_consent");
      const md = medical ? signedData(medical) : null;
      const cd = consent ? signedData(consent) : null;
      if (medical && !md) return null;
      const need = pending.flatMap(p => questionsOf(p).map(q => q.id));
      if (need.some(id => !md?.answers[id])) return null;
      const at = match
        .map(m => m!.signedAt!)
        .sort()
        .pop()!;
      return {
        signedAt: at,
        answers: md?.answers ?? {},
        photoPermission: cd?.photoPermission === true,
      };
    })
    .filter((p): p is Previous => !!p)
    .sort((a, b) => (a.signedAt < b.signedAt ? 1 : -1));
  return candidates[0] ?? null;
}

/**
 * What one signature sends to forms.signForms: every form of the signing, signed together or not at
 * all. Only the medical forms' own questions are answered, and the photo choice is sent only when a
 * consent form is there to keep it, the record the server stores for each form.
 */
export function signFormsInput(
  forms: Pick<FormRow, "id" | "formType" | "content">[],
  input: {
    answers: Record<string, Answer>;
    photo: boolean;
    signature: string;
  }
): {
  formIds: number[];
  signature: string;
  answers?: Record<string, Answer>;
  photoPermission?: boolean;
} {
  const ordered = signingOrder(forms);
  const ids = ordered.flatMap(f => questionsOf(f).map(q => q.id));
  const answers = Object.fromEntries(
    ids.filter(id => input.answers[id]).map(id => [id, input.answers[id]])
  );
  return {
    formIds: ordered.map(f => f.id),
    signature: input.signature,
    ...(ids.length ? { answers } : {}),
    ...(ordered.some(f => f.formType === "procedure_consent")
      ? { photoPermission: input.photo }
      : {}),
  };
}

/** The signature the server takes: a PNG data URL under 500,000 characters (forms.signForms). */
export const SIGNATURE_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
export const SIGNATURE_MAX = 500000;
/** auth.updateProfile keeps a saved signature only under 50,000 characters. */
export const SAVED_SIGNATURE_MAX = 50000;
export const validSignature = (s: string | null | undefined): s is string =>
  !!s && s.length <= SIGNATURE_MAX && SIGNATURE_RE.test(s);
