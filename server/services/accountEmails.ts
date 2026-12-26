/** Emails about signing in. A stub until its words are written. */
import {
  unwrittenEmail,
  type AccountEmailKind,
  type EmailBuilders,
} from "./outboxHandlers";

export const accountEmails: EmailBuilders<AccountEmailKind> = {
  password_reset_email: unwrittenEmail,
};
