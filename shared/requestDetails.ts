/* What a tattoo request says about size and service, shared by the form that writes it
   (client flow/public/request.ts) and the quote that starts from it (flow/quote/quotePlan.ts). */

/** Sizes as chips: the value is what the artist reads, the sub line is the guide under the chip. */
export const REQUEST_SIZES = [
  { value: "Tiny (under 5 cm)", label: "Tiny", sub: "under 5 cm" },
  { value: "Small (5-10 cm)", label: "Small", sub: "5-10 cm" },
  { value: "Medium (10-20 cm)", label: "Medium", sub: "10-20 cm" },
  { value: "Large (20-30 cm)", label: "Large", sub: "20-30 cm" },
  { value: "Half sleeve", label: "Half sleeve", sub: "upper or lower" },
  { value: "Full sleeve", label: "Full sleeve", sub: "shoulder to wrist" },
] as const;

/** "Extra large" is only on requests from the older form. */
export type RequestSize =
  | (typeof REQUEST_SIZES)[number]["label"]
  | "Extra large";

/** Lower case, with hyphens and underscores as spaces: "half-sleeve" reads as "half sleeve". */
export const plainWords = (value: unknown): string =>
  String(value ?? "")
    .toLowerCase()
    .replace(/[-_\s]+/g, " ")
    .trim();

/** The size a request names, from today's wording, its label, or the older form's ("medium"). */
export function requestSize(value: unknown): RequestSize | null {
  const said = plainWords(value);
  if (!said) return null;
  if (said === "extra large") return "Extra large";
  return (
    REQUEST_SIZES.find(
      size => plainWords(size.value) === said || plainWords(size.label) === said
    )?.label ?? null
  );
}

const SERVICE_LINE = "Requested service: ";

/** The line a request's words end with when the client asked for one of the artist's services. */
export const requestedServiceLine = (service: string): string =>
  SERVICE_LINE + service;

/**
 * The service a request's words end with, or "". Only the closing line is read (a picked time may
 * follow it), so the client's own words never pose as a choice.
 */
export function requestedServiceOf(text: unknown): string {
  const lines = String(text ?? "")
    .trim()
    .split("\n");
  if (lines.length && lines[lines.length - 1].startsWith("Preferred time: "))
    lines.pop();
  const last = lines[lines.length - 1] ?? "";
  return last.startsWith(SERVICE_LINE)
    ? last.slice(SERVICE_LINE.length).trim()
    : "";
}

/** What a request was filed under, or null when it is only the stored name every request from the public
    form gets ("Tattoo Consultation"), which nobody chose and nobody should read. */
export const requestType = (stored: string | null | undefined): string | null =>
  !stored?.trim() || plainWords(stored) === "tattoo consultation"
    ? null
    : stored;
