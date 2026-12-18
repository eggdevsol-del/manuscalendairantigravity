import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({ remind: vi.fn(), invalidate: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ projects: { summary: { invalidate: m.invalidate } } }),
    forms: {
      remind: {
        useMutation: () => ({
          isPending: false,
          mutate: (
            vars: unknown,
            opts: {
              onSuccess?: (d: unknown) => void;
              onError?: (e: unknown) => void;
            }
          ) => {
            try {
              opts.onSuccess?.(m.remind(vars));
            } catch (error) {
              opts.onError?.(error);
            }
          },
        }),
      },
    },
  },
}));

import { NeedsBody } from "../home/HomeGroups";
import type { HomeSitting, Need } from "../home/homeData";
import { FormsReminderLine, isFormsReminder } from "../thread/Cards";
import { ToastHost, resetToasts } from "../Toast";
import { remindAnswer } from "./RemindForms";

const sitting = {
  id: 4,
  first: "Hana",
  name: "Hana Sato",
  start: Date.UTC(2027, 1, 4, 0),
  end: Date.UTC(2027, 1, 4, 4),
} as unknown as HomeSitting;
const need = (kind: Need["kind"]): Need => ({
  id: `${kind}-4`,
  kind,
  tone: "waiting",
  sitting,
  title:
    kind === "forms" ? "Hana has not signed the forms" : "Hana has not arrived",
  detail: "Half sleeve, tomorrow 10:00 am",
  short: "Hana’s forms",
});

function mount(children: React.ReactNode) {
  const location = memoryLocation({ path: "/home" });
  return render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <div className="tf-root">
        <ToastHost />
        {children}
      </div>
    </Router>
  );
}

beforeEach(() => {
  m.invalidate.mockReset();
  m.remind.mockReset();
  m.remind.mockReturnValue({ remindedAt: "2027-02-03T05:00:00.000Z" });
});
afterEach(() => {
  act(() => resetToasts());
});

describe("Needs you", () => {
  it("offers Remind them beside Open on unsigned forms only", () => {
    mount(<NeedsBody needs={[need("forms"), need("late")]} onOpen={vi.fn()} />);
    expect(
      screen.getAllByRole("button", { name: /^Open: / }).map(b => b.textContent)
    ).toEqual(["Open", "Open"]);
    expect(
      screen.getAllByRole("button", { name: "Remind Hana to sign the forms" })
    ).toHaveLength(1);
  });

  it("reminds once and says so in a toast", () => {
    mount(<NeedsBody needs={[need("forms")]} onOpen={vi.fn()} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Remind Hana to sign the forms" })
    );
    expect(m.remind).toHaveBeenCalledWith({ appointmentId: 4 });
    expect(screen.getByText("Reminder sent")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Reminder sent to Hana" })
    ).toBeDisabled();
  });

  it("reads the forms again when the server says they are all signed", () => {
    m.remind.mockImplementation(() => {
      throw Object.assign(new Error("All forms are signed"), {
        data: { code: "CONFLICT" },
      });
    });
    mount(<NeedsBody needs={[need("forms")]} onOpen={vi.fn()} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Remind Hana to sign the forms" })
    );
    expect(screen.getByText("All forms are signed")).toBeTruthy();
    expect(m.invalidate).toHaveBeenCalledTimes(1);
  });

  it("leaves the forms alone when a reminder is refused for another reason", () => {
    m.remind.mockImplementation(() => {
      throw Object.assign(
        new Error("You reminded them at 9:00 am on Wed 3 Feb."),
        { data: { code: "TOO_MANY_REQUESTS" } }
      );
    });
    mount(<NeedsBody needs={[need("forms")]} onOpen={vi.fn()} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Remind Hana to sign the forms" })
    );
    expect(m.invalidate).not.toHaveBeenCalled();
  });

  it("shows the server's rate-limit words as they are", () => {
    m.remind.mockImplementation(() => {
      throw Object.assign(
        new Error("You reminded them at 9:00 am on Wed 3 Feb."),
        { data: { code: "TOO_MANY_REQUESTS" } }
      );
    });
    mount(<NeedsBody needs={[need("forms")]} onOpen={vi.fn()} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Remind Hana to sign the forms" })
    );
    expect(
      screen.getByText("You reminded them at 9:00 am on Wed 3 Feb.")
    ).toBeTruthy();
  });
});

describe("remindAnswer", () => {
  it("keeps calm refusals in the server's words and masks anything else", () => {
    expect(remindAnswer(null)).toEqual({
      tone: "paid",
      text: "Reminder sent",
    });
    expect(
      remindAnswer({
        message: "All forms are signed",
        data: { code: "CONFLICT" },
      })
    ).toEqual({ tone: "waiting", text: "All forms are signed" });
    expect(
      remindAnswer({
        message: "Error: boom at /srv/server.ts:12:3",
        data: { code: "INTERNAL_SERVER_ERROR" },
      })
    ).toEqual({
      tone: "attention",
      text: "That did not go through. Try again",
    });
  });
});

describe("the reminder line in a thread", () => {
  const metadata = {
    type: "forms_reminder",
    appointmentId: 4,
    pendingForms: 2,
  };
  const text =
    "Reminder sent: 2 forms to sign before the sitting on Thu 4 Feb, 10:00 am.";

  it("is recognised by its metadata", () => {
    expect(isFormsReminder(metadata)).toBe(true);
    expect(isFormsReminder({ type: "payment_request" })).toBe(false);
    expect(isFormsReminder(null)).toBe(false);
  });

  it("gives the client the way to their forms", () => {
    mount(
      <FormsReminderLine
        text={text}
        metadata={metadata}
        side="client"
        conversationId={11}
      />
    );
    expect(
      screen.getByRole("note", { name: "Forms reminder" })
    ).toHaveTextContent(text);
    expect(
      screen.getByRole("link", { name: "Sign the forms for this sitting" })
    ).toHaveAttribute("href", "/projects/11?session=4&action=forms");
  });

  it("shows the artist only that it was sent", () => {
    mount(
      <FormsReminderLine
        text={text}
        metadata={metadata}
        side="artist"
        conversationId={11}
      />
    );
    expect(screen.getByRole("note")).toHaveTextContent(text);
    expect(screen.queryByRole("link")).toBeNull();
  });
});
