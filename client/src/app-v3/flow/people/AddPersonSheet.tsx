import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { trpc } from "@/lib/trpc";
import { Button, Card, TextField } from "../controls";
import { Icon } from "../icons";
import { FlowSheet } from "../Sheet";
import { toast, undoPill } from "../Toast";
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

/** Someone already in the artist's list who looks like the person being added. */
export interface DuplicateFound {
  clientId: string;
  name: string;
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
    <>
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
      <PersonRemovalHost />
    </>
  );
}

/* ---------------------------------------------------------------- Undo after an add */
/* Undo on the pill takes back someone just added. The pill lives outside React, so the removal is
   handed to the host the sheet draws (it stays on the page while the sheet is closed), which sends
   it and then tells the list and any open card that the person is gone. */
type Removal = { clientId: string; name: string };
let pending: Removal | null = null;
/** The removal a host has already sent. Every open sheet draws a host, but only one may send. */
let sending: Removal | null = null;
let hosts = 0;
const listeners = new Set<() => void>();
const removedListeners = new Set<(clientId: string) => void>();
const emit = () => listeners.forEach(fn => fn());
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Called with the id of each person taken back by Undo, once they are gone. */
export function onPersonRemoved(fn: (clientId: string) => void) {
  removedListeners.add(fn);
  return () => {
    removedListeners.delete(fn);
  };
}

/** Forget a removal on its way (tests). */
export function resetPersonRemoval() {
  pending = null;
  sending = null;
  emit();
}

/** The Undo pill for someone just added. Undo removes them, unless something already happened with them. */
export function offerUndoAdd(clientId: string, name: string) {
  undoPill(
    `${name} added`,
    () => {
      if (hosts === 0) return { ok: false, error: "That could not be undone" };
      pending = { clientId, name };
      emit();
    },
    { undone: `Removing ${name}` }
  );
}

function PersonRemovalHost() {
  const job = useSyncExternalStore(
    subscribe,
    () => pending,
    () => null
  );
  useEffect(() => {
    hosts++;
    return () => {
      hosts--;
    };
  }, []);
  return job ? <RemoveRunner key={job.clientId} job={job} /> : null;
}

const codeOf = (error: unknown) =>
  (error as { data?: { code?: string } } | null)?.data?.code;

function RemoveRunner({ job }: { job: Removal }) {
  const remove = trpc.conversations.removeClient.useMutation();
  const utils = trpc.useUtils();
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current || sending === job) return;
    sent.current = true;
    sending = job;
    const done = () => {
      if (sending === job) sending = null;
      if (pending?.clientId === job.clientId) {
        pending = null;
        emit();
      }
    };
    remove
      .mutateAsync({ clientId: job.clientId })
      .then(() => {
        removedListeners.forEach(fn => fn(job.clientId));
        toast(`${job.name} removed`);
      })
      .catch(error => {
        // Something already happened with them (a message, a booking), or this record cannot be
        // taken back from here: they stay, and a calm word replaces "Removing".
        const code = codeOf(error);
        if (code === "CONFLICT") toast(readableError(error));
        else if (code === "NOT_FOUND")
          toast(`${job.name} stays in your people`);
        else toast(readableError(error), { tone: "attention" });
      })
      .finally(() => {
        void utils.conversations.getClients.invalidate();
        done();
      });
  }, [job, remove, utils]);
  return null;
}

/* ---------------------------------------------------------------- adding */
export function useAddPerson(
  people: { id: string; name: string }[],
  onAdded: (clientId: string, existing: boolean, name: string) => void
) {
  const create = trpc.conversations.createClient.useMutation();
  /**
   * Adds them, or finds them already there. With `onDuplicate` a likely twin is handed back for the
   * person to choose; without it their card opens. Resolves to a problem to show, or null.
   */
  const add = async (
    input: {
      name: string;
      email?: string;
      phone?: string;
      /** They saw who was already there and want a separate record anyway. */
      allowDuplicate?: boolean;
    },
    onDuplicate?: (found: DuplicateFound) => void
  ): Promise<string | null> => {
    const name = input.name.trim().replace(/\s+/g, " ");
    const email = input.email?.trim() || null;
    const phone = input.phone?.trim() || null;
    const allowDuplicate = !!input.allowDuplicate;
    const found = (twin: DuplicateFound) => {
      if (onDuplicate) onDuplicate(twin);
      else {
        toast(`${twin.name} is already in your people`);
        onAdded(twin.clientId, true, twin.name);
      }
      return null;
    };
    // the same name in the list already loaded is caught here, before asking the server
    if (!allowDuplicate && !email) {
      const had = people.find(p => normName(p.name) === normName(name));
      if (had) return found({ clientId: had.id, name: had.name });
    }
    try {
      const result = await create.mutateAsync({
        name,
        email,
        phone,
        checkDuplicates: true,
        allowDuplicate,
      });
      const twin = result?.duplicateOf;
      if (twin)
        return found({
          clientId: twin.clientId,
          name: twin.name?.trim() || name,
        });
      const clientId = result?.clientId;
      if (!clientId) return "They were added, but their card could not open.";
      onAdded(clientId, false, name);
      // Only a record this add just made can be taken back. An account that was already the
      // artist's client comes back under its own id, and Undo would leave it standing.
      if (clientId.startsWith("client_")) offerUndoAdd(clientId, name);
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
  const [twin, setTwin] = useState<DuplicateFound | null>(null);
  const { add, busy } = useAddPerson(people, onAdded);
  const nameRef = useRef<HTMLDivElement>(null);
  const twinRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setTimeout(
      () => nameRef.current?.querySelector("input")?.focus(),
      360
    );
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (twin) twinRef.current?.querySelector("button")?.focus();
  }, [twin]);
  const badEmail = !!email.trim() && !EMAIL.test(email.trim());
  const go = async (allowDuplicate = false) => {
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
    setTwin(null);
    const failed = await add({ name, email, phone, allowDuplicate }, setTwin);
    if (failed) setProblem(failed);
  };
  const edited = () => {
    if (problem) setProblem(null);
    if (twin) setTwin(null);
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
            edited();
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
              edited();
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
            onChange={v => {
              setPhone(v);
              edited();
            }}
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
      {twin ? (
        <div ref={twinRef}>
          <Card className="tf-ppl-notice" role="status" aria-live="polite">
            <p className="tf-h">Already in your list</p>
            <p className="tf-sub">
              {twin.name} looks like the same person. Open their card, or add a
              separate record if this is someone else.
            </p>
            <Button
              kind="primary"
              block
              onClick={() => onAdded(twin.clientId, true, twin.name)}
            >
              Open card
            </Button>
            <Button block disabled={busy} onClick={() => void go(true)}>
              {busy ? "Adding" : "Add anyway"}
            </Button>
          </Card>
        </div>
      ) : (
        <Button kind="primary" big block type="submit" disabled={busy}>
          {busy ? "Adding" : "Add to your people"}
        </Button>
      )}
    </form>
  );
}
