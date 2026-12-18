import { useEffect, useRef } from "react";
import { Button, Steps } from "../controls";
import { Icon } from "../icons";
import { Postcard } from "../Photo";
import { Ring } from "../Ring";
import { SheetFoot } from "../Sheet";
import { ClaimAccount } from "./ClaimAccount";
import { sizeLabel } from "./request";

/** What was just sent, kept on this screen only: the postcard is drawn from it, not fetched. */
export interface SentRequest {
  idea: string;
  size: string;
  when: string;
  photo: string | null;
  /** The sender's first name, as the artist will see it. */
  sender: string;
  /** Signed in: the conversation the request opened. */
  conversationId?: number;
  /** Signed out: the token auth.claimLead takes, and the email it was sent with. */
  leadToken?: string;
  email?: string;
  existingUser?: boolean;
}

export const requestSteps = (first: string) => [
  "Send your idea",
  `${first} quotes`,
  "Pay the deposit",
  "Date held",
];

export function RequestSent({
  artistName,
  sent,
  onDone,
}: {
  artistName: string;
  sent: SentRequest;
  onDone: () => void;
}) {
  const first = artistName.trim().split(/\s+/)[0] || artistName;
  const top = useRef<HTMLDivElement>(null);
  // the sheet body was scrolled down to Send: start Sent at its top, and say it
  useEffect(() => {
    const body = top.current?.closest(".tf-sheet-body");
    if (body) body.scrollTop = 0;
    top.current?.focus({ preventScroll: true });
  }, []);
  const when = sent.when.charAt(0).toLowerCase() + sent.when.slice(1);
  return (
    <>
      <div className="pa-sent-top" ref={top} tabIndex={-1} role="status">
        <Ring value={1} size={64} tone="paid" ariaLabel="Request sent">
          <Icon name="check" size={30} />
        </Ring>
        <h3 className="tf-figure">Sent</h3>
        <p className="tf-figure-cap">
          {first} will read your idea and reply in your messages.
        </p>
      </div>
      <div className="pa-sent-card">
        <Postcard
          src={sent.photo}
          idea={sent.photo ? undefined : sent.idea}
          name={sent.sender}
          sub={`${sizeLabel(sent.size)}, ${when}`}
          // the stamp would sit over the first words of an idea-only card
          tag={sent.photo ? "New" : undefined}
          mini
          label={`Your request as ${first} sees it: ${sizeLabel(sent.size)}, ${when}`}
        />
        <div className="pa-sent-words">
          <span className="tf-over">What {first} sees</span>
          {sent.photo ? (
            <p className="tf-clamp" style={{ ["--lines" as string]: 5 }}>
              {sent.idea}
            </p>
          ) : (
            // the card already carries the idea: say what it is rather than repeat it
            <p className="tf-sub">
              Your idea, size and timing, the way it lands in {first}’s
              requests.
            </p>
          )}
        </div>
      </div>
      <div className="tf-card pa-sent-steps">
        <Steps
          labels={requestSteps(first)}
          current={1}
          label="Where your request is up to"
        />
        <p className="tf-sub">
          When the quote arrives you get a price and dates. Paying the deposit
          holds them. Nothing is paid until then.
        </p>
      </div>
      {sent.leadToken ? (
        <>
          <p className="pa-sent-link">
            <span className="pa-fact-icon" aria-hidden="true">
              <Icon name="link" size={20} />
            </span>
            <span>
              Your request is saved. To follow it and see {first}’s reply,{" "}
              {sent.existingUser ? "sign in" : "make an account"} with{" "}
              <strong>{sent.email}</strong>.
            </span>
          </p>
          <ClaimAccount
            token={sent.leadToken}
            email={sent.email ?? ""}
            existing={!!sent.existingUser}
            hideEmail
          />
          <SheetFoot>
            <Button big onClick={onDone}>
              Back to {first}’s page
            </Button>
          </SheetFoot>
        </>
      ) : (
        <SheetFoot>
          <Button
            kind="primary"
            big
            href={
              sent.conversationId
                ? `/chat/${sent.conversationId}`
                : "/conversations"
            }
          >
            Open your messages
          </Button>
        </SheetFoot>
      )}
    </>
  );
}
