import type { ReactNode } from "react";
import { Button, Card, StatusLine } from "@/app-v3/flow";

/** Loading, empty or failed, said the same way in every part of Discover. */
export function DiscoverState({
  loading,
  failed,
  title,
  detail,
  onRetry,
  children,
}: {
  /** What is loading: "Loading artists…". */
  loading?: string;
  /** What failed: "Couldn’t load artists". */
  failed?: string;
  title?: string;
  detail?: string;
  onRetry?: () => void;
  /** Other ways on: clear a filter, go back. */
  children?: ReactNode;
}) {
  return (
    <div className="tf-root dc-state">
      <Card
        className="tf-stack"
        role={failed ? "alert" : "status"}
        aria-busy={loading ? true : undefined}
      >
        {loading ? <p className="tf-sub">{loading}</p> : null}
        {failed ? (
          <>
            <StatusLine tone="attention">{failed}</StatusLine>
            <p className="tf-sub">Check your connection, then try again.</p>
          </>
        ) : null}
        {title ? <h2 className="tf-h">{title}</h2> : null}
        {detail ? <p className="tf-sub">{detail}</p> : null}
        {onRetry || children ? (
          <div className="tf-wrap">
            {onRetry ? (
              <Button small onClick={onRetry}>
                Try again
              </Button>
            ) : null}
            {children}
          </div>
        ) : null}
      </Card>
    </div>
  );
}
