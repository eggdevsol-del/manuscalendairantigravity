import { SUPPORT_EMAIL } from "../../shared/support";
import { emailContent, subjectLine, type EmailButton } from "./emailLayout";
interface EmailPayload {
  to: string;
  subject: string;
  /** Plain words. The web version is made from them (emailLayout.ts). */
  body: string;
  /** The one thing to do next. */
  button?: EmailButton | null;
  /** Where a reply goes. Tattoi's support address when left out. */
  replyTo?: string;
}
/**
 * permanent: trying again would get the same answer. temporary: worth trying again.
 * quota: the account has used its emails; the daily count starts again at midnight UTC.
 * account: the key, the sending domain or EMAIL_FROM is wrong. The same email goes once that is fixed.
 */
export type EmailFailure = "permanent" | "temporary" | "quota" | "account";
/** An email the service did not take. It holds a status and a code, never an address or any wording. */
export class EmailSendError extends Error {
  constructor(
    readonly kind: EmailFailure,
    /** HTTP status; 0 when there was no answer. */
    readonly status: number,
    /** Resend's name for the error, e.g. "validation_error". */
    readonly code: string
  ) {
    super("Email could not be delivered. Please try again later.");
    this.name = "EmailSendError";
  }
  /** For the queue's lastError: "Email service: permanent, 422 validation_error". */
  get detail(): string {
    return `Email service: ${this.kind}, ${this.status || "no answer"} ${this.code}`;
  }
}
/** True when this server can send email. Never say one was sent while this is false. */
export const emailAvailable = (): boolean =>
  !!process.env.RESEND_API_KEY && !!process.env.EMAIL_FROM;
export function requireEmailDelivery(): void {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM)
    throw new Error(`Email delivery is unavailable. Email ${SUPPORT_EMAIL} for help.`);
}
/** Resend's error name, or a plain word when it is not one: anything else could repeat the address. */
async function errorCode(response: Response): Promise<string> {
  try {
    const name = ((await response.json()) as { name?: unknown } | null)?.name;
    if (typeof name === "string" && /^[a-z0-9_]{1,60}$/.test(name)) return name;
  } catch {
    /* no readable answer */
  }
  return "unknown";
}
function failureKind(status: number, code: string): EmailFailure {
  if (/^(daily|monthly)_quota_exceeded$/.test(code)) return "quota";
  if ([408, 409, 425, 429].includes(status) || status >= 500)
    return "temporary";
  if (status === 401 || status === 403 || code === "invalid_from_address")
    return "account";
  return "permanent";
}
/** The account fault already logged, so a full queue logs it once. Forgotten when an email goes out. */
let loggedFault = "";
function logAccountFault(status: number, code: string): void {
  const fault = `${status} ${code}`;
  if (fault === loggedFault) return;
  loggedFault = fault;
  console.error(
    `[Email] The email service refused this account (${fault}). Check RESEND_API_KEY, EMAIL_FROM and that the sending domain is verified. Queued emails keep being tried until they are too old to send.`
  );
}
/** Send via Resend. Never log recipients, recovery links or message bodies. */
export async function sendEmail(payload: EmailPayload, idempotencyKey?: string): Promise<void> {
  requireEmailDelivery();
  const { text, html } = emailContent(payload);
  let response: Response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: [payload.to],
        reply_to: payload.replyTo?.trim() || SUPPORT_EMAIL,
        subject: subjectLine(payload.subject),
        text,
        html,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new EmailSendError("temporary", 0, "no_response");
  }
  if (response.ok) {
    loggedFault = "";
    return;
  }
  const code = await errorCode(response);
  // The key was already used for this email with other words, so the first try did go out.
  if (response.status === 409 && idempotencyKey && code === "invalid_idempotent_request")
    return;
  const kind = failureKind(response.status, code);
  if (kind === "account") logAccountFault(response.status, code);
  throw new EmailSendError(kind, response.status, code);
}
