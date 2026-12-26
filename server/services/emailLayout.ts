/**
 * How every email looks. The words are written once, as plain text; this makes the plain version and a
 * simple web version of the same words, with at most one button. Everything a person typed is escaped,
 * so a name or a message can never add a link, a picture or a script.
 */
import { publicOrigin } from "../_core/publicOrigin";

export type EmailButton = { label: string; url: string };

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** A web address as the browser would read it, or null for anything else (javascript:, mailto:). */
function webAddress(value: string): URL | null {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** This site's own address, or null when APP_URL is not set. */
function ownOrigin(): string | null {
  try {
    return publicOrigin();
  } catch {
    return null;
  }
}

const SUBJECT_MAX = 200;
/** One line: a name can never add another header or push the subject off the screen. */
export const subjectLine = (subject: string) =>
  subject.replace(/\s+/g, " ").trim().slice(0, SUBJECT_MAX);

/**
 * The two versions of an email. With no button given, a line that is only a link to this site becomes
 * one; links anywhere else stay as plain words, because a person may have typed them.
 */
export function emailContent(email: {
  body: string;
  button?: EmailButton | null;
}): { text: string; html: string } {
  let button =
    email.button && webAddress(email.button.url) ? email.button : null;
  const text = button
    ? `${email.body.trimEnd()}\n\n${button.label}:\n${button.url}`
    : email.body;
  const origin = ownOrigin();
  const paragraphs = email.body
    .split(/\n\s*\n/)
    .map(part =>
      part
        .split("\n")
        .filter(line => {
          const link = webAddress(line.trim());
          if (button || !link || !origin || link.origin !== origin) return true;
          button = { label: "Open in Tattoi", url: line.trim() };
          return false;
        })
        .map(escapeHtml)
        .join("<br>")
        .trim()
    )
    .filter(Boolean)
    .map(part => `<p style="margin:0 0 16px">${part}</p>`);
  const link = button
    ? `<p style="margin:24px 0 12px"><a href="${escapeHtml(button.url)}" style="display:inline-block;padding:13px 22px;border-radius:999px;background:#211f1c;color:#ffffff;text-decoration:none;font-weight:600">${escapeHtml(button.label)}</a></p>` +
      `<p style="margin:0 0 16px;font-size:13px;color:#6b665f;word-break:break-all">Or copy this link: ${escapeHtml(button.url)}</p>`
    : "";
  const html =
    `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>` +
    `<body style="margin:0;padding:24px 16px;background:#ffffff;color:#211f1c;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5">` +
    `<div style="max-width:520px;margin:0 auto">${paragraphs.join("")}${link}` +
    `<p style="margin:24px 0 0;font-size:13px;color:#6b665f">Sent by Tattoi</p></div></body></html>`;
  return { text, html };
}
