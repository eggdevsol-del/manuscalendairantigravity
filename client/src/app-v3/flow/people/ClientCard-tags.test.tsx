import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  workspace: null as any,
  refetch: vi.fn(),
  setTag: vi.fn(),
  invalidateClients: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("../quote", () => ({ openQuote: vi.fn() }));
vi.mock("../sitting", () => ({ openSitting: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      conversations: { getClients: { invalidate: m.invalidateClients } },
    }),
    conversations: {
      createClient: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
      removeClient: {
        useMutation: () => ({ mutateAsync: m.remove, isPending: false }),
      },
    },
    projects: {
      clientConversationSummary: {
        useQuery: () => ({ data: null, isLoading: false }),
      },
      clientWorkspace: {
        useQuery: () => ({
          data: m.workspace,
          error: null,
          isLoading: false,
          refetch: m.refetch,
        }),
      },
    },
    clientProfile: {
      addClientNote: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
      },
      deleteClientNote: {
        useMutation: () => ({ mutateAsync: vi.fn() }),
      },
      setClientTag: {
        useMutation: () => ({ mutateAsync: m.setTag, isPending: false }),
      },
    },
  },
}));

import { ToastHost, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import {
  AddPersonSheet,
  offerUndoAdd,
  resetPersonRemoval,
} from "./AddPersonSheet";
import { ClientCard, ClientCardBody, resetNoteDrafts } from "./ClientCard";

const workspace = {
  client: { id: "c1", name: "Mara Lind", email: null, phone: null },
  profileAvailable: true,
  conversationId: 7,
  sessions: [],
  notes: [],
  forms: [],
  tags: ["Latex allergy", "Left-handed"],
  keptEmail: null,
};

function mount(listed: Record<string, unknown> = { profileAvailable: true }) {
  const location = memoryLocation({ path: "/clients" });
  render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <div className="tf-root">
        <ToastHost />
        <ClientCardBody clientId="c1" listed={{ id: "c1", ...listed }} />
      </div>
    </Router>
  );
}
const chips = () => within(screen.getByRole("group", { name: "Tag choices" }));
const chip = (name: string) => chips().getByRole("button", { name });

beforeEach(() => {
  m.workspace = { ...workspace };
  m.refetch.mockReset();
  m.setTag.mockReset();
  m.invalidateClients.mockReset();
  resetNoteDrafts();
});
afterEach(() => {
  resetHeld();
  act(() => {
    resetPersonRemoval();
    resetToasts();
  });
});

describe("tags on the client card", () => {
  it("shows the suggestions and the artist's own tags, the ones they have pressed", () => {
    mount();
    expect(screen.getByRole("heading", { name: "Tags" })).toBeTruthy();
    expect(screen.getAllByText("Only you see these").length).toBe(2);
    expect(chip("Latex allergy").getAttribute("aria-pressed")).toBe("true");
    expect(chip("Blood thinners").getAttribute("aria-pressed")).toBe("false");
    expect(chip("Left-handed").getAttribute("aria-pressed")).toBe("true");
    expect(chip("Your own")).toBeTruthy();
  });

  it("turns a tag on through the server and shows what it answers", async () => {
    m.setTag.mockResolvedValue({
      tags: ["Blood thinners", "Latex allergy", "Left-handed"],
    });
    mount();
    await act(async () => {
      fireEvent.click(chip("Blood thinners"));
    });
    expect(m.setTag).toHaveBeenCalledWith({
      clientId: "c1",
      tag: "Blood thinners",
      on: true,
    });
    expect(chip("Blood thinners").getAttribute("aria-pressed")).toBe("true");
    expect(m.invalidateClients).toHaveBeenCalled();
  });

  it("puts a chip back and says why when the server refuses", async () => {
    m.setTag.mockRejectedValue(
      Object.assign(
        new Error("A client can have up to 20 tags. Remove one first."),
        { data: { code: "BAD_REQUEST" } }
      )
    );
    mount();
    await act(async () => {
      fireEvent.click(chip("Faints"));
    });
    expect(chip("Faints").getAttribute("aria-pressed")).toBe("false");
    expect(
      screen.getByText("A client can have up to 20 tags. Remove one first.")
    ).toBeTruthy();
  });

  it("offers Undo when the artist's own tag is taken off", async () => {
    m.setTag
      .mockResolvedValueOnce({ tags: ["Latex allergy"] })
      .mockResolvedValueOnce({ tags: ["Latex allergy", "Left-handed"] });
    mount();
    await act(async () => {
      fireEvent.click(chip("Left-handed"));
    });
    expect(chips().queryByRole("button", { name: "Left-handed" })).toBeNull();
    expect(screen.getByText("Tag removed")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(m.setTag).toHaveBeenLastCalledWith({
      clientId: "c1",
      tag: "Left-handed",
      on: true,
    });
    expect(chip("Left-handed").getAttribute("aria-pressed")).toBe("true");
  });

  it("adds the artist's own tag, and turns on a suggestion typed in another case", async () => {
    m.setTag.mockResolvedValue({
      tags: ["Latex allergy", "Left-handed", "Prefers quiet"],
    });
    mount();
    fireEvent.click(chip("Your own"));
    const input = screen.getByLabelText("Your own tag");
    fireEvent.change(input, { target: { value: "  prefers   QUIET " } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    });
    expect(m.setTag).toHaveBeenCalledWith({
      clientId: "c1",
      tag: "Prefers quiet",
      on: true,
    });
    expect(screen.queryByLabelText("Your own tag")).toBeNull();
  });

  it("says a tag is already on instead of sending it again", async () => {
    mount();
    fireEvent.click(chip("Your own"));
    fireEvent.change(screen.getByLabelText("Your own tag"), {
      target: { value: "LATEX allergy" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    });
    expect(m.setTag).not.toHaveBeenCalled();
    expect(screen.getByText("“Latex allergy” is already on")).toBeTruthy();
  });

  it("closes the tag field with Escape without adding", () => {
    mount();
    fireEvent.click(chip("Your own"));
    fireEvent.keyDown(screen.getByLabelText("Your own tag"), {
      key: "Escape",
    });
    expect(screen.queryByLabelText("Your own tag")).toBeNull();
    expect(m.setTag).not.toHaveBeenCalled();
  });

  it("shows tags without a way to change them while the person's details are held back", () => {
    mount({ profileAvailable: false });
    expect(
      screen.getByText("Tags open up once they reply to you, book or pay.")
    ).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Tag choices" })).toBeNull();
    expect(
      within(screen.getByRole("group", { name: "Their tags" })).getByText(
        "Latex allergy"
      )
    ).toBeTruthy();
  });

  it("shows no tags section for an older server that sends none", () => {
    m.workspace = { ...workspace, tags: undefined };
    mount();
    expect(screen.queryByRole("heading", { name: "Tags" })).toBeNull();
  });
});

describe("the kept email", () => {
  it("shows the address typed when they were added, when their record has none", () => {
    m.workspace = { ...workspace, keptEmail: "theo@example.com" };
    mount();
    expect(
      screen
        .getByRole("link", { name: "theo@example.com" })
        .getAttribute("href")
    ).toBe("mailto:theo@example.com");
  });

  it("prefers the record's own email", () => {
    m.workspace = {
      ...workspace,
      client: { ...workspace.client, email: "own@example.com" },
      keptEmail: "kept@example.com",
    };
    mount();
    expect(screen.getByRole("link", { name: "own@example.com" })).toBeTruthy();
    expect(screen.queryByText("kept@example.com")).toBeNull();
  });
});

describe("Undo after an add, with their card open", () => {
  it("closes the card once they are removed", async () => {
    m.remove.mockResolvedValue({ removed: true });
    const onClose = vi.fn();
    const location = memoryLocation({ path: "/clients" });
    render(
      <Router hook={location.hook} searchHook={location.searchHook}>
        <ToastHost />
        <AddPersonSheet
          open={false}
          onClose={vi.fn()}
          people={[]}
          onAdded={vi.fn()}
        />
        <ClientCard clientId="c1" open onClose={onClose} trapBack={false} />
      </Router>
    );
    act(() => offerUndoAdd("c1", "Mara Lind"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(m.remove).toHaveBeenCalledWith({ clientId: "c1" });
    expect(onClose).toHaveBeenCalled();
  });
});
