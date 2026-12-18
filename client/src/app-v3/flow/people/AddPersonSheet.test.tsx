import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  create: vi.fn(),
  remove: vi.fn(),
  invalidateClients: vi.fn(),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      conversations: { getClients: { invalidate: m.invalidateClients } },
    }),
    conversations: {
      createClient: {
        useMutation: () => ({ mutateAsync: m.create, isPending: false }),
      },
      removeClient: {
        useMutation: () => ({ mutateAsync: m.remove, isPending: false }),
      },
    },
  },
}));

import { ToastHost, resetToasts } from "../Toast";
import {
  AddPersonSheet,
  onPersonRemoved,
  resetPersonRemoval,
  useAddPerson,
} from "./AddPersonSheet";

const onAdded = vi.fn();
function mount(people = [{ id: "c1", name: "Mara Lind" }]) {
  const location = memoryLocation({ path: "/clients" });
  return render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <ToastHost />
      <AddPersonSheet
        open
        onClose={vi.fn()}
        people={people}
        onAdded={onAdded}
      />
    </Router>
  );
}
const typeName = (value: string) =>
  fireEvent.change(screen.getByLabelText("Name"), { target: { value } });
const submit = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Add to your people" }));
  });
};

beforeEach(() => {
  onAdded.mockReset();
  m.create.mockReset();
  m.remove.mockReset();
  m.invalidateClients.mockReset();
});
afterEach(() => {
  act(() => {
    resetPersonRemoval();
    resetToasts();
  });
});

describe("Add someone", () => {
  it("needs a name and sends nothing without one", async () => {
    mount();
    typeName("   ");
    await submit();
    expect(screen.getByText("Type their name first.")).toBeTruthy();
    expect(m.create).not.toHaveBeenCalled();
  });

  it("asks the server to look for the same person, then opens the new card with Undo", async () => {
    m.create.mockResolvedValue({ id: 9, clientId: "client_9" });
    mount();
    typeName(" Theo  Grant ");
    await submit();
    expect(m.create).toHaveBeenCalledWith({
      name: "Theo Grant",
      email: null,
      phone: null,
      checkDuplicates: true,
      allowDuplicate: false,
    });
    expect(onAdded).toHaveBeenCalledWith("client_9", false, "Theo Grant");
    expect(screen.getByText("Theo Grant added")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("shows who is already there, and opens their card", async () => {
    m.create.mockResolvedValue({
      duplicateOf: { clientId: "c4", name: "Theo Grant", conversationId: 4 },
    });
    mount();
    typeName("Theo Grant");
    await submit();
    expect(screen.getByText("Already in your list")).toBeTruthy();
    expect(onAdded).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Add to your people" })
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open card" }));
    expect(onAdded).toHaveBeenCalledWith("c4", true, "Theo Grant");
  });

  it("adds a separate record when asked to", async () => {
    m.create
      .mockResolvedValueOnce({
        duplicateOf: { clientId: "c4", name: "Theo Grant", conversationId: 4 },
      })
      .mockResolvedValueOnce({ id: 10, clientId: "c10" });
    mount();
    typeName("Theo Grant");
    await submit();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add anyway" }));
    });
    expect(m.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: "Theo Grant", allowDuplicate: true })
    );
    expect(onAdded).toHaveBeenCalledWith("c10", false, "Theo Grant");
  });

  it("catches the same name in the list already loaded without asking the server", async () => {
    mount();
    typeName("mara  LIND");
    await submit();
    expect(m.create).not.toHaveBeenCalled();
    expect(screen.getByText("Already in your list")).toBeTruthy();
    expect(
      screen.getByText(/Mara Lind looks like the same person/)
    ).toBeTruthy();
  });

  it("goes back to the form when the name is changed", async () => {
    mount();
    typeName("Mara Lind");
    await submit();
    typeName("Mara Linden");
    expect(screen.queryByText("Already in your list")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Add to your people" })
    ).toBeTruthy();
  });

  it("shows the server's words when it refuses", async () => {
    m.create.mockRejectedValue(
      Object.assign(new Error("Add a name"), { data: { code: "BAD_REQUEST" } })
    );
    mount();
    typeName("x");
    await submit();
    expect(screen.getByText("Add a name")).toBeTruthy();
  });
});

describe("Undo after an add", () => {
  const added = async () => {
    m.create.mockResolvedValue({ id: 9, clientId: "client_9" });
    mount();
    typeName("Theo Grant");
    await submit();
  };

  it("removes them, drops them from the list and closes their card", async () => {
    m.remove.mockResolvedValue({ removed: true });
    const gone = vi.fn();
    const stop = onPersonRemoved(gone);
    await added();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    await waitFor(() => expect(gone).toHaveBeenCalledWith("client_9"));
    expect(m.remove).toHaveBeenCalledTimes(1);
    expect(m.remove).toHaveBeenCalledWith({ clientId: "client_9" });
    expect(m.invalidateClients).toHaveBeenCalled();
    expect(screen.getByText("Theo Grant removed")).toBeTruthy();
    stop();
  });

  it("sends the removal once when more than one sheet is on the page", async () => {
    m.remove.mockResolvedValue({ removed: true });
    m.create.mockResolvedValue({ id: 9, clientId: "client_9" });
    // People and another screen can each draw the sheet (and so a removal host) at once
    render(
      <AddPersonSheet
        open={false}
        onClose={vi.fn()}
        people={[]}
        onAdded={vi.fn()}
      />
    );
    mount();
    typeName("Theo Grant");
    await submit();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    await waitFor(() =>
      expect(screen.getByText("Theo Grant removed")).toBeTruthy()
    );
    expect(m.remove).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Theo Grant stays in your people")).toBeNull();
  });

  it("keeps them, calmly, when something already happened with them", async () => {
    m.remove.mockRejectedValue(
      Object.assign(
        new Error("Tattoi keeps people with messages, bookings or payments."),
        { data: { code: "CONFLICT" } }
      )
    );
    const gone = vi.fn();
    const stop = onPersonRemoved(gone);
    await added();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    await waitFor(() =>
      expect(
        screen.getByText(
          "Tattoi keeps people with messages, bookings or payments."
        )
      ).toBeTruthy()
    );
    expect(gone).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    stop();
  });

  it("says calmly that they stay when this record cannot be taken back", async () => {
    m.remove.mockRejectedValue(
      Object.assign(new Error("gone"), { data: { code: "NOT_FOUND" } })
    );
    const gone = vi.fn();
    const stop = onPersonRemoved(gone);
    await added();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    await waitFor(() =>
      expect(screen.getByText("Theo Grant stays in your people")).toBeTruthy()
    );
    expect(m.invalidateClients).toHaveBeenCalled();
    expect(screen.queryByText("gone")).toBeNull();
    expect(gone).not.toHaveBeenCalled();
    stop();
  });

  it("offers no Undo when the add reached someone who was already their client", async () => {
    m.create.mockResolvedValue({ id: 9, clientId: "usr_sam" });
    mount();
    typeName("Sam Reid");
    await submit();
    expect(onAdded).toHaveBeenCalledWith("usr_sam", false, "Sam Reid");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(m.remove).not.toHaveBeenCalled();
  });
});

describe("useAddPerson without a sheet (the search's quick add)", () => {
  it("opens the card of someone already there", async () => {
    m.create.mockResolvedValue({
      duplicateOf: { clientId: "c4", name: "Theo Grant", conversationId: 4 },
    });
    const added = vi.fn();
    const { result } = renderHook(() => useAddPerson([], added));
    render(<ToastHost />);
    await act(async () => {
      expect(await result.current.add({ name: "Theo" })).toBeNull();
    });
    expect(added).toHaveBeenCalledWith("c4", true, "Theo Grant");
    expect(
      screen.getByText("Theo Grant is already in your people")
    ).toBeTruthy();
  });
});
