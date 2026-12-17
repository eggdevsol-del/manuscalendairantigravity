import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button, TextField } from "../controls";
import { Icon } from "../icons";
import { FlowSheet } from "../Sheet";
import { toast } from "../Toast";
import { readableError } from "../useConfirmed";
import { normName } from "./peopleData";

export interface AddPersonSheetProps {
  open: boolean;
  onClose: () => void;
  /** A name to start with, such as the words of a search that found no one. */
  initialName?: string;
  /** Everyone already in the list, to catch the same name typed twice. */
  people: { id: string; name: string }[];
  /** Their card opens next: the card with their name on it is the confirmation. */
  onAdded: (clientId: string, existing: boolean, name: string) => void;
  trapBack?: boolean;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Add someone with just a name. An email or phone number can go in too, but nothing else is asked. */
export function AddPersonSheet({
  open,
  onClose,
  initialName = "",
  people,
  onAdded,
  trapBack,
}: AddPersonSheetProps) {
  return (
    <FlowSheet
      open={open}
      onClose={onClose}
      title="Add someone"
      trapBack={trapBack}
      className="tf-sheet--person-add"
    >
      {open ? (
        <AddPersonForm
          initialName={initialName}
          people={people}
          onAdded={onAdded}
        />
      ) : null}
    </FlowSheet>
  );
}

export function useAddPerson(
  people: { id: string; name: string }[],
  onAdded: (clientId: string, existing: boolean, name: string) => void
) {
  const create = trpc.conversations.createClient.useMutation();
  const add = async (input: {
    name: string;
    email?: string;
    phone?: string;
  }): Promise<string | null> => {
    const name = input.name.trim().replace(/\s+/g, " ");
    const email = input.email?.trim() || null;
    const phone = input.phone?.trim() || null;
    // with no email the server makes a new record every time, so the same name is caught here
    if (!email) {
      const had = people.find(p => normName(p.name) === normName(name));
      if (had) {
        toast(`${had.name} is already in your people`);
        onAdded(had.id, true, had.name);
        return null;
      }
    }
    try {
      const conversation = await create.mutateAsync({ name, email, phone });
      const clientId = (conversation as { clientId?: string } | null)?.clientId;
      if (!clientId) return "They were added, but their card could not open.";
      onAdded(clientId, false, name);
      return null;
    } catch (error) {
      return readableError(error);
    }
  };
  return { add, busy: create.isPending };
}

function AddPersonForm({
  initialName,
  people,
  onAdded,
}: Pick<AddPersonSheetProps, "initialName" | "people" | "onAdded">) {
  const [name, setName] = useState(initialName ?? "");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [contact, setContact] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { add, busy } = useAddPerson(people, onAdded);
  const nameRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setTimeout(
      () => nameRef.current?.querySelector("input")?.focus(),
      360
    );
    return () => clearTimeout(t);
  }, []);
  const badEmail = !!email.trim() && !EMAIL.test(email.trim());
  const go = async () => {
    if (busy) return;
    if (!name.trim()) {
      setProblem("Type their name first.");
      return;
    }
    if (badEmail) {
      setProblem("That email address does not look complete.");
      return;
    }
    setProblem(null);
    const failed = await add({ name, email, phone });
    if (failed) setProblem(failed);
  };
  return (
    <form
      className="tf-ppl-add"
      onSubmit={e => {
        e.preventDefault();
        void go();
      }}
    >
      <div ref={nameRef}>
        <TextField
          label="Name"
          placeholder="First and last name"
          autoComplete="name"
          autoCapitalize="words"
          enterKeyHint="done"
          maxLength={60}
          value={name}
          onChange={v => {
            setName(v);
            if (problem) setProblem(null);
          }}
          tone={problem && !badEmail ? "bad" : undefined}
          hint={
            <span role="status">
              {problem && !badEmail
                ? problem
                : "A name is enough. Notes and a booking come next, on their card."}
            </span>
          }
        />
      </div>
      {contact ? (
        <>
          <TextField
            label="Email (optional)"
            type="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={v => {
              setEmail(v);
              if (problem) setProblem(null);
            }}
            tone={badEmail && problem ? "bad" : undefined}
            hint={
              badEmail && problem
                ? problem
                : "If they already have an account with you, it is used."
            }
          />
          <TextField
            label="Phone (optional)"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            value={phone}
            onChange={setPhone}
          />
        </>
      ) : (
        <button
          type="button"
          className="tf-ppl-add-more"
          onClick={() => setContact(true)}
        >
          <Icon name="plus" size={18} />
          Add an email or phone number
        </button>
      )}
      <Button kind="primary" big block type="submit" disabled={busy}>
        {busy ? "Adding" : "Add to your people"}
      </Button>
    </form>
  );
}
