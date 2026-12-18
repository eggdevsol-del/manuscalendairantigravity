import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button, Check, StatusLine, Toggle } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icons";
import { Ring } from "../Ring";
import { SheetFoot } from "../Sheet";
import { readableError } from "../useConfirmed";
import { useReducedMotion } from "../motion";
import {
  boldRuns,
  formLines,
  formTitle,
  oneSigning,
  previousSigning,
  questionsOf,
  SAVED_SIGNATURE_MAX,
  signedData,
  signingOrder,
  validSignature,
  type Answer,
  type FormRow,
} from "./forms";
import { artistWord, capital, fmtWhen } from "./bookingView";
import {
  NO_INK,
  SignaturePad,
  hasInk,
  signaturePng,
  type Ink,
  type SignaturePadHandle,
} from "./SignaturePad";
import "./client.css";

export interface FormsSigningProps {
  /** The forms still to sign, as forms.getPendingForms returns them. */
  pendingForms: FormRow[];
  /** The sitting these forms are for: shows what was signed for it once nothing is pending. */
  appointmentId?: number | null;
  artistName?: string | null;
  /** "Sitting 1 of 2, Thu 24 Dec, 10:00 am". */
  sittingLine?: string | null;
  /** After each form is recorded (refetch what shows the count). */
  onSuccess?: () => void;
  /** Close the sheet or panel this sits in. */
  onClose?: () => void;
  /** Inside a FlowSheet: the sign button rides in the sticky sheet foot. */
  inSheet?: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

/** A line of the artist's form text, with its **bold** runs. */
function Line({ text }: { text: string }) {
  if (!text.trim()) return <span className="tf-mb-gap" aria-hidden="true" />;
  return (
    <p className="tf-mb-form-line">
      {boldRuns(text).map((r, i) =>
        r.bold ? (
          <strong key={i}>{r.text}</strong>
        ) : (
          <Fragment key={i}>{r.text}</Fragment>
        )
      )}
    </p>
  );
}

function YesNo({
  id,
  text,
  value,
  onChange,
  disabled,
  artist,
}: {
  id: string;
  text: string;
  value: Answer | undefined;
  onChange: (v: Answer) => void;
  disabled?: boolean;
  artist: string;
}) {
  return (
    <div className={cx("tf-mb-q", value && "is-answered")} data-q={id}>
      <div className="tf-mb-q-row">
        <span className="tf-mb-q-text" id={`tf-mb-q-${id}`}>
          {text}
        </span>
        <span
          className="tf-mb-yn-pair"
          role="group"
          aria-labelledby={`tf-mb-q-${id}`}
        >
          {(["no", "yes"] as const).map(v => (
            <button
              key={v}
              type="button"
              className="tf-mb-yn"
              aria-pressed={value === v}
              disabled={disabled}
              onClick={() => onChange(v)}
            >
              {v === "yes" ? "Yes" : "No"}
            </button>
          ))}
        </span>
      </div>
      <p className="tf-mb-q-note" aria-live="polite">
        {value === "yes"
          ? `${capital(artist)} will see this and check with you before starting.`
          : ""}
      </p>
    </div>
  );
}

/** The answers as they were signed, read from the stored form text. */
export function AnswerList({
  content,
  answers,
  photo,
}: {
  content: string | null;
  answers: Record<string, Answer>;
  photo?: boolean | null;
}) {
  const qs = questionsOf({ content, formType: "medical_release" });
  return (
    <ul className="tf-mb-answers">
      {qs.map(q => (
        <li
          key={q.id}
          className={answers[q.id] === "yes" ? "is-yes" : undefined}
        >
          <span className="tf-grow">{q.text}</span>
          <span className="tf-mb-answer">
            {answers[q.id] === "yes" ? (
              <i className="tf-dot tf-dot--waiting" aria-hidden="true" />
            ) : null}
            {answers[q.id] === "yes"
              ? "Yes"
              : answers[q.id] === "no"
                ? "No"
                : "Not answered"}
          </span>
        </li>
      ))}
      {photo != null ? (
        <li>
          <span className="tf-grow">Sharing photos of your tattoo</span>
          <span className="tf-mb-answer">{photo ? "OK" : "Please do not"}</span>
        </li>
      ) : null}
    </ul>
  );
}

/** A form's title and its text word for word, folded behind a "Read the …" button. */
function FormText({
  form,
  open,
  onToggle,
  headingId,
}: {
  form: FormRow;
  open: boolean;
  onToggle: () => void;
  headingId?: string;
}) {
  const what =
    form.formType === "procedure_consent" ? "the consent form" : "this form";
  return (
    <>
      <h2 className="tf-over" id={headingId}>
        {formTitle(form)}
      </h2>
      <button
        type="button"
        className="tf-mb-reveal"
        aria-expanded={open}
        aria-controls={`tf-mb-text-${form.id}`}
        onClick={onToggle}
      >
        <span>{open ? `Hide ${what}` : `Read ${what}`}</span>
        <span className="tf-mb-chev" aria-hidden="true">
          <Icon name="down" size={18} />
        </span>
      </button>
      <div
        id={`tf-mb-text-${form.id}`}
        className="tf-mb-form-text"
        hidden={!open}
      >
        {formLines(form.content, form.formType).map((l, i) => (
          <Line key={i} text={l.text} />
        ))}
      </div>
    </>
  );
}

type Mode = "same" | "full" | "changed";

/**
 * The Forms sheet's content: the artist's forms word for word, the medical questions answered with
 * Yes or No, one tick for having read them, an optional photo-sharing switch and one signature for
 * both. The server signs forms one at a time (forms.signForm), so if one is refused the other may
 * already be signed: the sheet says exactly which, and trying again signs only what is left.
 */
export function FormsSigning({
  pendingForms,
  appointmentId,
  artistName,
  sittingLine,
  onSuccess,
  onClose,
  inSheet,
}: FormsSigningProps) {
  const { user } = useAuth();
  const reduced = useReducedMotion();
  const me = trpc.auth.me.useQuery();
  const history = trpc.clientProfile.getConsentForms.useQuery();
  const sign = trpc.forms.signForm.useMutation();
  const saveSignature = trpc.auth.updateProfile.useMutation();
  const utils = trpc.useUtils();

  const [signedNow, setSignedNow] = useState<number[]>([]);
  const titles = useRef<Record<number, string>>({});
  const [failed, setFailed] = useState<{ id: number; message: string } | null>(
    null
  );
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [read, setRead] = useState(false);
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [photoOk, setPhotoOk] = useState(false);
  const [ink, setInk] = useState<Ink>(NO_INK);
  const [useSaved, setUseSaved] = useState(false);
  const [keep, setKeep] = useState(false);
  const [tried, setTried] = useState(false);
  const [mode, setMode] = useState<Mode | null>(null);
  const [done, setDone] = useState<{
    answers: Record<string, Answer>;
    photo: boolean;
    content: string | null;
  } | null>(null);
  const refs = useRef<Record<string, HTMLElement | null>>({});
  const pad = useRef<SignaturePadHandle>(null);

  const artist = artistWord(artistName);
  const Artist = capital(artist);
  const name = user?.name || me.data?.name || "Signed";
  const saved = validSignature(me.data?.savedSignature)
    ? me.data!.savedSignature!
    : null;

  // a form already signed in this sheet stays signed, even before the refetch drops it
  const pending = useMemo(
    () =>
      oneSigning(
        pendingForms.filter(
          (f, i, all) =>
            f.status !== "signed" &&
            !signedNow.includes(f.id) &&
            all.findIndex(o => o.id === f.id) === i
        )
      ),
    [pendingForms, signedNow]
  );
  const medical = pending.find(f => f.formType === "medical_release");
  const consent = pending.find(f => f.formType === "procedure_consent");
  // any other form the artist attached is shown word for word too: nothing is signed unseen
  const extra = pending.filter(
    f => f.formType !== "medical_release" && f.formType !== "procedure_consent"
  );
  const questions = pending.flatMap(f => questionsOf(f));
  /** "both forms", "all 3 forms": what one signature signs. */
  const allForms =
    pending.length === 2 ? "both forms" : `all ${pending.length} forms`;
  const previous = useMemo(
    () =>
      previousSigning(pending, (history.data as FormRow[] | undefined) ?? []),
    [pending, history.data]
  );
  const shown: Mode = mode ?? (previous ? "same" : "full");
  const signature = useSaved && saved ? saved : null;
  const inked = !!signature || hasInk(ink);

  const scrollTo = (el: HTMLElement | null | undefined) =>
    el?.scrollIntoView?.({
      block: "center",
      behavior: reduced ? "auto" : "smooth",
    });

  const missing = (): { text: string; at?: HTMLElement | null } | null => {
    const left = questions.filter(q => !answers[q.id]);
    if (left.length)
      return {
        text:
          left.length === questions.length && questions.length > 1
            ? `Answer the ${plural(questions.length, "question")}`
            : `${plural(left.length, "question")} left to answer`,
        at: refs.current[`q${left[0].id}`],
      };
    if (!read)
      return {
        text: `Tick that you have read ${pending.length > 1 ? allForms : "the form"}`,
        at: refs.current.read,
      };
    if (!inked) return { text: "Add your signature", at: refs.current.sign };
    return null;
  };

  async function submit(input: {
    answers: Record<string, Answer>;
    photo: boolean;
    signature: string;
  }) {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    const order = signingOrder(pending);
    const content =
      order.find(f => f.formType === "medical_release")?.content ?? null;
    for (const form of order) {
      try {
        await sign.mutateAsync({
          formId: form.id,
          signature: input.signature,
          ...(form.formType === "medical_release"
            ? {
                answers: Object.fromEntries(
                  questionsOf(form).map(q => [q.id, input.answers[q.id]])
                ),
              }
            : {}),
          ...(form.formType === "procedure_consent"
            ? { photoPermission: input.photo }
            : {}),
        });
        titles.current[form.id] = formTitle(form);
        setSignedNow(ids => [...ids, form.id]);
      } catch (e) {
        setFailed({ id: form.id, message: readableError(e) });
        setBusy(false);
        refresh();
        return;
      }
    }
    if (keep && !useSaved && input.signature.length <= SAVED_SIGNATURE_MAX)
      saveSignature.mutate(
        { savedSignature: input.signature },
        { onSuccess: () => void utils.auth.me.invalidate() }
      );
    setDone({ answers: input.answers, photo: input.photo, content });
    setBusy(false);
    refresh();
  }
  function refresh() {
    [0, 600, 1500].forEach(delay =>
      setTimeout(() => {
        void utils.appointments.invalidate();
        void utils.forms.invalidate();
        void utils.clientProfile.invalidate();
        void utils.projects.invalidate();
        void utils.dashboard.invalidate();
      }, delay)
    );
    onSuccess?.();
  }

  const Foot = inSheet ? SheetFoot : FootPlain;

  /* ----------------------------------------------------------- signed: just now, or opened again */
  if (done || !pending.length) {
    const rows = ((history.data as FormRow[] | undefined) ?? []).filter(
      f =>
        appointmentId &&
        f.appointmentId === appointmentId &&
        f.status === "signed"
    );
    const med = rows.find(f => f.formType === "medical_release");
    const md = med ? signedData(med) : null;
    const cd = rows.find(f => f.formType === "procedure_consent");
    const answersShown = done?.answers ?? md?.answers ?? null;
    const contentShown = done?.content ?? md?.content ?? med?.content ?? null;
    const photo = done
      ? done.photo
      : cd
        ? (signedData(cd)?.photoPermission ?? null)
        : null;
    const flags = answersShown
      ? Object.values(answersShown).filter(a => a === "yes").length
      : 0;
    const signedAt = rows
      .map(r => r.signedAt)
      .filter(Boolean)
      .sort()
      .pop();
    const nothing = !done && !rows.length && !history.isLoading;
    return (
      <div className="tf-mb-forms">
        <div className={cx("tf-mb-done", done && "is-fresh")} role="status">
          <Ring value={nothing ? 0 : 1} size={96} tone="paid" title="Forms">
            <span className="tf-mb-done-tick" aria-hidden="true">
              <Icon name={nothing ? "sign" : "check"} size={40} />
            </span>
          </Ring>
          <h3 className="tf-title">
            {done
              ? "Signed just now"
              : nothing
                ? "No forms to sign"
                : "Forms signed"}
          </h3>
          <p className="tf-sub tf-mb-centre">
            {nothing
              ? `There is nothing waiting for your signature${sittingLine ? ` for ${sittingLine.charAt(0).toLowerCase()}${sittingLine.slice(1)}` : ""}. Forms appear here once ${artist} has your date held.`
              : `${done ? "Your forms are" : "Everything is"} signed${sittingLine ? ` for ${sittingLine.charAt(0).toLowerCase()}${sittingLine.slice(1)}` : ""}. ${Artist} can see them now.`}
          </p>
        </div>
        {flags ? (
          <div className="tf-mb-why">
            <span className="tf-mb-ico" aria-hidden="true">
              <Icon name="alert" size={20} />
            </span>
            <p className="tf-grow">
              {Artist} will check {plural(flags, "answer")} with you before
              starting. Nothing else to do.
            </p>
          </div>
        ) : null}
        {answersShown && contentShown ? (
          <div className="tf-card">
            <h2 className="tf-over">Your answers</h2>
            <AnswerList
              content={contentShown}
              answers={answersShown}
              photo={photo}
            />
          </div>
        ) : null}
        {signedAt && !done ? (
          <p className="tf-cap tf-mb-centre">
            Signed {fmtWhen(signedAt)}. If something changes before your
            sitting, message {artist}.
          </p>
        ) : done ? (
          <p className="tf-cap tf-mb-centre">
            If something changes before your sitting, message {artist}.
          </p>
        ) : null}
        {onClose ? (
          <Foot>
            <Button kind="primary" big block onClick={onClose}>
              Done
            </Button>
          </Foot>
        ) : null}
      </div>
    );
  }

  const partial = failed
    ? (() => {
        const ok = signedNow.map(id => titles.current[id]).filter(Boolean);
        const bad =
          pendingForms.find(f => f.id === failed.id) ??
          pending.find(f => f.id === failed.id);
        return (
          <div className="tf-mb-why tf-mb-why--bad" role="alert">
            <span className="tf-mb-ico" aria-hidden="true">
              <Icon name="alert" size={20} />
            </span>
            <div className="tf-grow">
              <p>
                {ok.length ? `${ok.join(" and ")} is signed. ` : ""}
                {bad ? formTitle(bad) : "A form"} was not signed:{" "}
                {failed.message}
              </p>
              <p className="tf-cap">
                Each form is signed on its own, so trying again signs only what
                is left.
              </p>
            </div>
          </div>
        );
      })()
    : null;

  /* ----------------------------------------------------------- later sittings: nothing changed */
  if (shown === "same" && previous) {
    return (
      <div className="tf-mb-forms">
        <div className="tf-mb-forms-intro">
          <h3 className="tf-title">
            Anything changed since{" "}
            {fmtWhen(previous.signedAt).replace(/,.*$/, "")}?
          </h3>
          <p className="tf-sub">
            {sittingLine ? `${sittingLine}. ` : ""}
            {Artist}&rsquo;s forms are word for word the ones you signed then.
            These are your answers from last time.
          </p>
        </div>
        <div className="tf-card">
          <AnswerList
            content={medical?.content ?? null}
            answers={previous.answers}
            photo={consent ? previous.photoPermission : null}
          />
        </div>
        {[consent, ...extra].map(f =>
          f ? (
            <section
              key={f.id}
              className="tf-card tf-mb-consent"
              aria-label={formTitle(f)}
            >
              <FormText
                form={f}
                open={!!open[f.id]}
                onToggle={() => setOpen(o => ({ ...o, [f.id]: !o[f.id] }))}
              />
            </section>
          ) : null
        )}
        {partial}
        {saved ? (
          <div className="tf-card tf-mb-saved-sig">
            <span className="tf-mb-strong">Your saved signature</span>
            <img
              src={saved}
              alt="Your saved signature"
              className="tf-mb-sig-img"
            />
          </div>
        ) : null}
        <p className="tf-cap tf-mb-centre">
          Signing again confirms the same answers and the same consent form,
          word for word{saved ? ", with your saved signature" : ""}.
        </p>
        <Foot>
          <div className="tf-stack tf-stack--tight">
            <Button
              kind="primary"
              big
              block
              disabled={busy}
              onClick={() => {
                if (saved)
                  void submit({
                    answers: previous.answers,
                    photo: previous.photoPermission,
                    signature: saved,
                  });
                else {
                  setAnswers(previous.answers);
                  setPhotoOk(previous.photoPermission);
                  setMode("changed");
                }
              }}
            >
              {busy
                ? "Signing…"
                : saved
                  ? "Nothing changed, sign"
                  : "Nothing changed, add my signature"}
            </Button>
            <Button
              kind="quiet"
              block
              disabled={busy}
              onClick={() => {
                setAnswers({});
                setPhotoOk(previous.photoPermission);
                setMode("full");
              }}
            >
              Something changed
            </Button>
          </div>
        </Foot>
      </div>
    );
  }

  /* ----------------------------------------------------------- the full forms */
  const total = questions.length + 2;
  const count =
    questions.filter(q => answers[q.id]).length +
    (read ? 1 : 0) +
    (inked ? 1 : 0);
  const miss = missing();
  const both = pending.length > 1;
  return (
    <div className="tf-mb-forms">
      <div className="tf-mb-forms-intro tf-line">
        <Ring
          value={count / total}
          size={52}
          tone="paid"
          ariaLabel={`${count} of ${total} done`}
        >
          <span className="tf-mb-ring-glyph" aria-hidden="true">
            <Icon name="edit" size={18} />
          </span>
        </Ring>
        <div className="tf-grow">
          <div className="tf-mb-strong">
            {mode === "changed"
              ? "Update what changed"
              : both
                ? `${pending.length === 2 ? "Two" : pending.length} forms, one signature`
                : formTitle(pending[0])}
          </div>
          <div className="tf-sub">
            {sittingLine ? `${sittingLine}. ` : ""}
            {count} of {total} done
          </div>
        </div>
      </div>
      {mode === "changed" && previous ? (
        <div>
          <Button
            kind="quiet"
            small
            icon="back"
            onClick={() => {
              setMode("same");
              setRead(false);
              setInk(NO_INK);
              setTried(false);
            }}
          >
            Nothing changed after all
          </Button>
        </div>
      ) : null}
      {partial}

      {medical ? (
        <section className="tf-card tf-mb-qs" aria-labelledby="tf-mb-medical">
          <h2 className="tf-over" id="tf-mb-medical">
            {formTitle(medical)}
          </h2>
          {questions.length > 1 ? (
            <Button
              block
              icon="check"
              disabled={busy}
              onClick={() => {
                setAnswers(
                  Object.fromEntries(questions.map(q => [q.id, "no" as Answer]))
                );
                setTimeout(() => scrollTo(refs.current.read), 30);
              }}
            >
              None of these apply
            </Button>
          ) : null}
          {formLines(medical.content, medical.formType).map((l, i) =>
            l.kind === "question" ? (
              <div
                key={i}
                ref={el => {
                  refs.current[`q${l.id}`] = el;
                }}
              >
                <YesNo
                  id={`${medical.id}-${l.id}`}
                  text={l.text}
                  value={answers[l.id]}
                  disabled={busy}
                  artist={artist}
                  onChange={v => setAnswers(a => ({ ...a, [l.id]: v }))}
                />
              </div>
            ) : (
              <Line key={i} text={l.text} />
            )
          )}
        </section>
      ) : null}

      {consent ? (
        <section
          className="tf-card tf-mb-consent"
          aria-labelledby="tf-mb-consent"
        >
          <FormText
            form={consent}
            headingId="tf-mb-consent"
            open={!!open[consent.id]}
            onToggle={() =>
              setOpen(o => ({ ...o, [consent.id]: !o[consent.id] }))
            }
          />
          <div className="tf-mb-share">
            <div className="tf-grow">
              <div className="tf-mb-strong" id="tf-mb-photo">
                OK to share photos of my tattoo
              </div>
              <div className="tf-sub">
                Optional. Saying no does not change your booking.
              </div>
            </div>
            <Toggle
              checked={photoOk}
              labelledBy="tf-mb-photo"
              disabled={busy}
              onChange={setPhotoOk}
            />
          </div>
        </section>
      ) : null}

      {extra.map(f => (
        <section
          key={f.id}
          className="tf-card tf-mb-consent"
          aria-label={formTitle(f)}
        >
          <FormText
            form={f}
            open={!!open[f.id]}
            onToggle={() => setOpen(o => ({ ...o, [f.id]: !o[f.id] }))}
          />
        </section>
      ))}

      <div
        className={cx("tf-card tf-mb-read", tried && !read && "is-nudge")}
        ref={el => {
          refs.current.read = el;
        }}
      >
        <Check
          checked={read}
          labelledBy="tf-mb-read-text"
          disabled={busy}
          onChange={setRead}
        />
        <span
          className="tf-grow"
          id="tf-mb-read-text"
          onClick={() => !busy && setRead(r => !r)}
        >
          I have read {both ? allForms : "this form"}, my answers are true, and
          I agree to sign {both ? "these versions" : "this version"}.
        </span>
      </div>

      <div
        className="tf-card"
        ref={el => {
          refs.current.sign = el;
        }}
      >
        {saved ? (
          <div className="tf-mb-share tf-mb-share--top">
            <div className="tf-grow">
              <div className="tf-mb-strong" id="tf-mb-use-saved">
                Use my saved signature
              </div>
              {useSaved ? (
                <img
                  src={saved}
                  alt="Your saved signature"
                  className="tf-mb-sig-img"
                />
              ) : null}
            </div>
            <Toggle
              checked={useSaved}
              labelledBy="tf-mb-use-saved"
              disabled={busy}
              onChange={setUseSaved}
            />
          </div>
        ) : null}
        {!useSaved ? (
          <>
            <SignaturePad
              ref={pad}
              ink={ink}
              onChange={setInk}
              name={name}
              disabled={busy}
              note={both ? `One signature signs ${allForms}.` : undefined}
            />
            <label className="tf-mb-keep">
              <Check
                checked={keep}
                label="Save this signature for next time"
                disabled={busy}
                onChange={setKeep}
              />
              <span>Save this signature for next time</span>
            </label>
          </>
        ) : null}
      </div>

      <Foot>
        <div className="tf-stack tf-stack--tight">
          <Button
            kind="primary"
            big
            block
            aria-disabled={!!miss || busy}
            className={cx(miss && "is-waiting")}
            onClick={() => {
              if (busy) return;
              if (miss) {
                setTried(true);
                scrollTo(miss.at);
                if (miss.text === "Add your signature") pad.current?.focus();
                return;
              }
              const png = signature ?? signaturePng(ink, name);
              if (!validSignature(png)) {
                setFailed({
                  id: pending[0].id,
                  message:
                    "The signature could not be read. Clear it and sign again.",
                });
                return;
              }
              void submit({ answers, photo: photoOk, signature: png });
            }}
          >
            {busy ? "Signing…" : both ? `Sign ${allForms}` : "Sign this form"}
          </Button>
          <p
            className={cx(
              "tf-hint tf-mb-centre",
              miss ? tried && "tf-hint--bad" : "tf-hint--good"
            )}
            aria-live="polite"
          >
            {miss
              ? miss.text
              : `Ready. This signs ${both ? allForms : "the form"}.`}
          </p>
        </div>
      </Foot>
      {onClose && !inSheet ? (
        <Button kind="quiet" block onClick={onClose} disabled={busy}>
          Finish later
        </Button>
      ) : null}
    </div>
  );
}

function FootPlain({ children }: { children: ReactNode }) {
  return <div className="tf-mb-foot-plain">{children}</div>;
}
