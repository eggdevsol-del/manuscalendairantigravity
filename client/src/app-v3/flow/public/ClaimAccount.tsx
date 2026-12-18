import { useState } from "react";
import { GoogleLoginButton } from "@/components/auth/GoogleLoginButton";
import { useGoogleAuthReady } from "@/lib/google-auth";
import { trpc } from "@/lib/trpc";
import { Button, Card, TextField } from "../controls";
import { readableError } from "../useConfirmed";

/**
 * After a signed-out request, other ways to follow it than the emailed link: Google with the same
 * email, or the password of an account the sender already has. auth.claimLead links the request only
 * with that proof; a new account is made by the emailed link or Google, never from a typed password.
 * Every refusal reads the same, so nothing here says whether the address has an account.
 */
export function ClaimAccount({
  token,
  email,
  hideEmail = false,
}: {
  token: string;
  email: string;
  /** Ignored: kept for older callers. Every sender sees the same choices. */
  existing?: boolean;
  /** The email is already said just above (the Sent screen). */
  hideEmail?: boolean;
}) {
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [withPassword, setWithPassword] = useState(false);
  const claim = trpc.auth.claimLead.useMutation();
  const googleReady = useGoogleAuthReady();
  async function signIn(googleAuthCode?: string) {
    if (claim.isPending) return;
    try {
      const result = await claim.mutateAsync({
        leadToken: token,
        ...(googleAuthCode ? { googleAuthCode } : { password }),
      });
      sessionStorage.removeItem("authToken");
      sessionStorage.removeItem("user");
      localStorage.setItem("authToken", result.token);
      localStorage.setItem("user", JSON.stringify(result.user));
      window.location.assign("/conversations");
    } catch {
      // the message is shown from claim.error
    }
  }
  return (
    <Card className="pa-claim">
      <h3 className="tf-h">Or follow it another way</h3>
      {hideEmail ? null : <p className="tf-sub pa-claim-mail">{email}</p>}
      {googleReady ? (
        <GoogleLoginButton
          disabled={claim.isPending}
          onSuccess={code => signIn(code)}
        />
      ) : null}
      {withPassword ? (
        <form
          className="pa-claim-form"
          onSubmit={e => {
            e.preventDefault();
            void signIn();
          }}
        >
          <TextField
            label="Your password"
            type={visible ? "text" : "password"}
            autoComplete="current-password"
            // shown on a tap of "I already have an account": the field is where the person is going
            autoFocus
            required
            minLength={8}
            value={password}
            onChange={setPassword}
          />
          <Button
            kind="quiet"
            small
            icon="eye"
            aria-pressed={visible}
            onClick={() => setVisible(v => !v)}
          >
            {visible ? "Hide password" : "Show password"}
          </Button>
          <Button type="submit" kind="primary" big disabled={claim.isPending}>
            {claim.isPending ? "Signing in…" : "Sign in"}
          </Button>
          <Button kind="quiet" small href="/forgot-password">
            Forgot password?
          </Button>
        </form>
      ) : (
        <div className="pa-claim-form">
          <Button
            kind="quiet"
            small
            icon="lock"
            onClick={() => setWithPassword(true)}
          >
            I already have an account
          </Button>
        </div>
      )}
      {claim.error ? (
        <p role="alert" className="pa-error">
          {readableError(claim.error)}
        </p>
      ) : null}
    </Card>
  );
}
