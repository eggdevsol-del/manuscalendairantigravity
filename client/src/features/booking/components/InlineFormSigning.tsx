import { FormsSigning } from "@/app-v3/flow/client/FormsSigning";

type Form = {
  id: number;
  title: string | null;
  content: string | null;
  formType: string;
  status?: string;
  appointmentId?: number | null;
  artistId?: string | null;
};
interface Props {
  pendingForms: Form[];
  initialForm?: Form;
  onSuccess?: () => void;
  onClose?: () => void;
  artistName?: string | null;
}

/**
 * Signing a sitting's consent forms where a page already has its own sheet or panel: the Flow Forms
 * sheet's content (the artist's forms word for word, Yes or No answers, one tick, one signature for
 * both), drawn in the kit so it reads on every wallpaper.
 */
export function InlineFormSigning({
  pendingForms,
  initialForm,
  onSuccess,
  onClose,
  artistName,
}: Props) {
  const forms = [initialForm, ...pendingForms].filter(
    (form, index, all): form is Form =>
      !!form && all.findIndex(other => other?.id === form.id) === index
  );
  return (
    <div className="tf-root">
      <FormsSigning
        pendingForms={forms}
        appointmentId={forms[0]?.appointmentId ?? null}
        artistName={artistName}
        onSuccess={onSuccess}
        onClose={onClose}
      />
    </div>
  );
}
