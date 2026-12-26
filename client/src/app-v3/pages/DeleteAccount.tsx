import { useAuth } from "@/_core/hooks/useAuth";
import { SUPPORT_EMAIL } from "@shared/support";
import { Link } from "wouter";
import { ActionLink, Panel, Screen } from "../design/primitives";
import {
  DELETION_KEEPS,
  DELETION_REMOVES,
  DELETION_REMOVES_BY_ROLE,
  DELETION_SETTLE_FIRST,
  DELETION_WHY_KEPT,
} from "./accountDeletionWords";

/** /delete-account. Public: app stores link here, so it must work without signing in. */
export default function DeleteAccount() {
  const { user } = useAuth();
  const settings =
    user?.role === "merchant" ? "/account-settings" : "/settings";
  return (
    <Screen title="Delete your Tattoi account" publicView={!user}>
      <Panel>
        <h2>Ask by email</h2>
        <p>
          You don’t need the app or your password. Email{" "}
          <a
            href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Delete my Tattoi account")}`}
          >
            {SUPPORT_EMAIL}
          </a>{" "}
          from the address on your account and ask us to delete it. We may check
          who you are first.
        </p>
      </Panel>
      <Panel>
        <h2>Do it yourself in Tattoi</h2>
        <p>
          Sign in, open Settings, then “Your data and account”. Type DELETE and
          confirm. You can download your data there first.
        </p>
        {user ? (
          <ActionLink href={`${settings}?section=danger-zone`}>
            Your data and account
          </ActionLink>
        ) : (
          <ActionLink href="/login">Sign in</ActionLink>
        )}
      </Panel>
      <div className="legal-copy">
        <Panel>
          <h2>Settle these first</h2>
          <ul>
            {DELETION_SETTLE_FIRST.map(item => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p>If you can’t settle something yourself, email us.</p>
        </Panel>
        <Panel>
          <h2>What is deleted</h2>
          <p>{DELETION_REMOVES}</p>
          {DELETION_REMOVES_BY_ROLE.map(line => (
            <p key={line}>{line}</p>
          ))}
        </Panel>
        <Panel>
          <h2>What we keep</h2>
          <ul>
            {DELETION_KEEPS.map(item => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p>{DELETION_WHY_KEPT}</p>
          <p>
            Read the <Link href="/privacy">Privacy Policy</Link>.
          </p>
        </Panel>
      </div>
    </Screen>
  );
}
