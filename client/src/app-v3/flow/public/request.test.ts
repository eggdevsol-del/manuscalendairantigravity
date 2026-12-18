import { describe, expect, it } from "vitest";
import { UNDERAGE_MESSAGE } from "@shared/age";
import {
  MAX_PHOTOS,
  MAX_PLACEMENT_PHOTOS,
  NOT_SURE,
  blankDraft,
  cleanPhone,
  consultationInput,
  dobInput,
  dobState,
  dobText,
  dropDraft,
  keepDraft,
  missing,
  nextStyles,
  photoCounts,
  photoProblem,
  publicInput,
  readDraft,
  sendHint,
  splitName,
  validEmail,
  validPhone,
  type RequestDraft,
  type RequestPhoto,
} from "./request";

const today = new Date(2026, 11, 18);
const ready = (patch: Partial<RequestDraft> = {}): RequestDraft => ({
  ...blankDraft(),
  idea: "A fine-line fern behind my ear",
  name: "Jo Anne Bloggs",
  email: " Jo@Example.com ",
  phone: "0412 345 678",
  day: "4",
  month: "07",
  year: "1995",
  terms: true,
  ...patch,
});

describe("the person's details", () => {
  it("splits one name on the last space, and needs two words", () => {
    expect(splitName("Jo Anne  Bloggs ")).toEqual({
      firstName: "Jo Anne",
      lastName: "Bloggs",
    });
    expect(splitName("Cher")).toBeNull();
    expect(splitName("   ")).toBeNull();
  });
  it("checks email and an Australian or international mobile", () => {
    expect(validEmail("jo@example.com")).toBe(true);
    expect(validEmail("jo@example")).toBe(false);
    expect(validPhone("(04) 1234-5678")).toBe(true);
    expect(validPhone("+61 412 345 678")).toBe(true);
    expect(validPhone("1234")).toBe(false);
    expect(cleanPhone(" (04) 12.34-5678 ")).toBe("0412345678");
  });
  it("reads three date boxes and says when someone is under 18", () => {
    expect(dobText({ day: "4", month: "7", year: "1995" })).toBe("1995-07-04");
    expect(dobText({ day: "4", month: "7", year: "199" })).toBe("");
    expect(dobState({ day: "4", month: "7", year: "1995" }, today).ok).toBe(
      true
    );
    expect(dobState({ day: "31", month: "02", year: "1995" }, today).text).toBe(
      "That date does not look right"
    );
    expect(dobState({ day: "19", month: "12", year: "2008" }, today)).toEqual({
      tone: "bad",
      ok: false,
      text: UNDERAGE_MESSAGE,
    });
    expect(dobState({ day: "18", month: "12", year: "2008" }, today).ok).toBe(
      true
    );
    expect(dobInput("day", "5")).toBe("05");
    expect(dobInput("month", "a1b2c")).toBe("12");
    expect(dobInput("year", "199512")).toBe("1995");
  });
  it("does not take a second digit that makes an impossible day or month", () => {
    expect(dobInput("day", "37")).toBe("3");
    expect(dobInput("day", "31")).toBe("31");
    expect(dobInput("day", "00")).toBe("0");
    expect(dobInput("month", "19")).toBe("1");
    expect(dobInput("month", "12")).toBe("12");
    expect(dobInput("month", "00")).toBe("0");
  });
});

describe("what is left before sending", () => {
  it("lists every missing thing in order, signed out", () => {
    const left = missing(blankDraft(), false, today);
    expect(left).toEqual(["idea", "name", "email", "phone", "dob", "terms"]);
    expect(sendHint(blankDraft(), left, today)).toBe(
      "6 things left: your idea, name, email, mobile, date of birth, terms"
    );
  });
  it("only needs the idea when signed in", () => {
    expect(missing(blankDraft(), true, today)).toEqual(["idea"]);
    const d = { ...blankDraft(), idea: "A fern" };
    expect(sendHint(d, ["idea"], today)).toBe(
      "Add 4 more characters to your idea"
    );
  });
  it("says so when ready, and gives the under-18 reason on its own", () => {
    expect(missing(ready(), false, today)).toEqual([]);
    expect(sendHint(ready(), [], today)).toBe(
      "Ready to send. There is no payment now."
    );
    const young = ready({ year: "2010" });
    expect(sendHint(young, missing(young, false, today), today)).toBe(
      UNDERAGE_MESSAGE
    );
  });
});

describe("what is sent", () => {
  it("builds exactly the input funnel.submitPublicBooking accepts", () => {
    const d = ready({ service: "Fine-line piece", placement: "Forearm" });
    expect(
      publicInput(d, { slug: "mia-rossi", referenceUrls: ["https://x/1.jpg"] })
    ).toEqual({
      artistSlug: "mia-rossi",
      requestId: d.requestId,
      firstName: "Jo Anne",
      lastName: "Bloggs",
      email: "jo@example.com",
      phone: "0412345678",
      birthdate: "1995-07-04",
      acceptedTerms: true,
      description:
        "A fine-line fern behind my ear\nRequested service: Fine-line piece",
      styles: [NOT_SURE],
      placement: "Forearm",
      size: "Medium (10-20 cm)",
      timeframe: "Flexible",
      referenceUrls: ["https://x/1.jpg"],
    });
    expect(d.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
  });
  it("leaves style and placement to the server's own lines when signed in", () => {
    const d = ready({ styles: ["Fine line", "Botanical"], placement: "" });
    expect(
      consultationInput(d, {
        artistId: "a1",
        senderName: "Sam Carter",
        referenceUrls: [],
      })
    ).toEqual({
      requestId: d.requestId,
      artistId: "a1",
      subject: "Booking request from Sam Carter",
      description:
        "A fine-line fern behind my ear\nSize: Medium (10-20 cm)\nTimeframe: Flexible",
      placement: undefined,
      style: "Fine line, Botanical",
      referenceUrls: [],
    });
  });
});

describe("photos of where it goes", () => {
  it("are counted apart from inspiration and sent as the placement grid", () => {
    const file = new File(["x"], "a.jpg", { type: "image/jpeg" });
    const photos: RequestPhoto[] = [
      { key: "w", kind: "work", url: "https://x/w.jpg", alt: "Peony" },
      { key: "a", kind: "file", file },
      { key: "b", kind: "file", file, where: true },
    ];
    expect(photoCounts(photos)).toEqual({ ideas: 2, where: 1 });
    expect(MAX_PHOTOS + MAX_PLACEMENT_PHOTOS).toBe(10);
    const input = publicInput(ready(), {
      slug: "mia-rossi",
      referenceUrls: ["https://x/1.jpg"],
      placementUrls: ["https://x/arm.jpg"],
    });
    expect(input.placementUrls).toEqual(["https://x/arm.jpg"]);
    expect(
      "placementUrls" in
        JSON.parse(
          JSON.stringify(
            publicInput(ready(), {
              slug: "mia-rossi",
              referenceUrls: [],
              placementUrls: [],
            })
          )
        )
    ).toBe(false);
  });
});

describe("choosing", () => {
  it("keeps Not sure yet apart from the real styles", () => {
    expect(nextStyles([NOT_SURE], "Fine line")).toEqual(["Fine line"]);
    expect(nextStyles(["Fine line"], "Fine line")).toEqual([NOT_SURE]);
    expect(nextStyles(["Fine line", "Script"], NOT_SURE)).toEqual([NOT_SURE]);
  });
  it("takes photos only, up to 10 MB", () => {
    expect(photoProblem(new File(["x"], "a.jpg", { type: "image/jpeg" }))).toBe(
      null
    );
    expect(
      photoProblem(new File(["x"], "a.pdf", { type: "application/pdf" }))
    ).toBe("Choose photos only.");
    const big = new File(["x"], "b.jpg", { type: "image/jpeg" });
    Object.defineProperty(big, "size", { value: 11 * 1024 * 1024 });
    expect(photoProblem(big)).toBe("Choose photos smaller than 10 MB each.");
  });
  it("keeps a draft per artist in memory until it is sent", () => {
    const d = ready();
    keepDraft("mia", d);
    expect(readDraft("mia")).toBe(d);
    expect(readDraft("kai").idea).toBe("");
    dropDraft("mia");
    expect(readDraft("mia").idea).toBe("");
  });
});
