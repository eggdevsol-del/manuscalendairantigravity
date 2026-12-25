import { useId, type ReactNode } from "react";
import { FlowSheet, SheetFoot } from "@/app-v3/flow/Sheet";

export interface SheetShellProps {
  isOpen: boolean;
  /** Asked to close. One that is busy may do nothing: the sheet then stays, and Back asks again. */
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  /** Stays in view at the foot of the sheet. */
  footer?: ReactNode;
  className?: string;
  /** Full height. */
  tall?: boolean;
  /** Off for a sheet whose address already has a history entry of its own. */
  trapBack?: boolean;
  /** Called as focus goes back. Prevent it to put focus somewhere else. */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * The sheet the older screens use, drawn by the Flow sheet: the same look, drag, Back, focus and
 * stacking. What is inside keeps the older styles (tf-legacy turns the kit's element resets off there).
 */
export function SheetShell({
  isOpen,
  onClose,
  title,
  description,
  children,
  footer,
  className,
  tall,
  trapBack,
  onCloseAutoFocus,
}: SheetShellProps) {
  const describe = useId();
  return (
    <FlowSheet
      open={isOpen}
      onClose={() => onClose()}
      title={title}
      tall={tall}
      className={className}
      trapBack={trapBack}
      describedBy={description ? describe : undefined}
      onReturnFocus={onCloseAutoFocus}
    >
      {description ? (
        <p className="tf-sub" id={describe}>
          {description}
        </p>
      ) : null}
      <div className="tf-legacy">{children}</div>
      {footer ? (
        <SheetFoot>
          <div className="tf-legacy">{footer}</div>
        </SheetFoot>
      ) : null}
    </FlowSheet>
  );
}
