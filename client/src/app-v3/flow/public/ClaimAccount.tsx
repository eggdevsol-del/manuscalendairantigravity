import { useState } from "react";
import { GoogleLoginButton } from "@/components/auth/GoogleLoginButton";
import { useGoogleAuthReady } from "@/lib/google-auth";
import { trpc } from "@/lib/trpc";
import { Button, Card, TextField } from "../controls";
import { readableError } from "../useConfirmed";

/**
 * After a signed-out request: follow it by signing in. auth.claimLead links the request to an account
 * only with that account's own password, or a new account made here (password or Google with the same
 * email). The request itself never touched any account.
 */
export function ClaimAccount({
  token,
  email,
  existing,
  hideEmail = false,
}: {
  token: string;
  email: string;
  existing: boolean;
  /** The email is already said just above (the Sent screen). */
  hideEmail?: boolean;
}) {
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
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
      <h3 className="tf-h">
        {existing
          ? "Sign in to follow your request"
          : "Create a password to follow your request"}
      </h3>
      {hideEmail ? null : <p className="tf-sub pa-claim-mail">{email}</p>}
      <form
        className="pa-claim-form"
        onSubmit={e => {
          e.preventDefault();
          void signIn();
        }}
      >
        <TextField
          label={existing ? "Your password" : "Create password"}
          type={visible ? "text" : "password"}
          autoComplete={existing ? "current-password" : "new-password"}
          required
          minLength={8}
          value={password}
          onChange={setPassword}
          hint={existing ? undefined : "At least 8 characters"}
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
        {claim.error ? (
          <p role="alert" className="pa-error">
            {readableError(claim.error)}
          </p>
        ) : null}
        <Button type="submit" kind="primary" big disabled={claim.isPending}>
          {claim.isPending
            ? "Signing in…"
            : existing
              ? "Sign in"
              : "Create account"}
        </Button>
      </form>
      {googleReady ? (
        <GoogleLoginButton
          disabled={claim.isPending}
          onSuccess={code => signIn(code)}
        />
      ) : null}
      {existing ? (
        <Button kind="quiet" small href="/forgot-password">
          Forgot password?
        </Button>
      ) : null}
    </Card>
  );
}
