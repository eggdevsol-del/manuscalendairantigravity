import { trpc } from "@/lib/trpc";
import { Button } from "../controls";
import { FlowSheet } from "../Sheet";
import { FormsSigning } from "./FormsSigning";
import type { FormRow } from "./forms";
import "./client.css";

export interface FormsSheetProps {
  open: boolean;
  onClose: () => void;
  /** The sitting whose forms these are. */
  appointmentId: number | null;
  artistName?: string | null;
  sittingLine?: string | null;
  /** Called after the forms are recorded, to refresh what shows the count. */
  onSigned?: () => void;
}

/**
 * The Forms sheet: every pending form of the sitting (consent, medical and any other the artist uses,
 * such as Queensland's Form 9), each shown word for word, answered and signed together in one go.
 */
export function FormsSheet({
  open,
  onClose,
  appointmentId,
  artistName,
  sittingLine,
  onSigned,
}: FormsSheetProps) {
  const forms = trpc.forms.getPendingForms.useQuery(
    { appointmentId: appointmentId ?? undefined },
    { enabled: open && !!appointmentId }
  );
  const rows = (forms.data ?? []) as FormRow[];
  const title =
    forms.data && !rows.length ? "Your forms" : "Before your sitting";
  return (
    <FlowSheet open={open} onClose={onClose} title={title} tall>
      {forms.isLoading ? (
        <p className="tf-sub" role="status">
          Opening your forms…
        </p>
      ) : forms.error ? (
        <div className="tf-stack" role="alert">
          <p className="tf-sub">
            Your forms could not be opened. Check your connection and try again.
          </p>
          <Button onClick={() => void forms.refetch()}>Try again</Button>
        </div>
      ) : (
        <FormsSigning
          key={appointmentId ?? 0}
          pendingForms={rows}
          appointmentId={appointmentId}
          artistName={artistName}
          sittingLine={sittingLine}
          onSuccess={onSigned}
          onClose={onClose}
          inSheet
        />
      )}
    </FlowSheet>
  );
}
