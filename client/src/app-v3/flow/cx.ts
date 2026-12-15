/** Joins class names, skipping anything falsy: cx("tf-card", tight && "tf-card--tight", className). */
export function cx(
  ...parts: Array<string | false | null | undefined | 0>
): string {
  return parts.filter(Boolean).join(" ");
}
