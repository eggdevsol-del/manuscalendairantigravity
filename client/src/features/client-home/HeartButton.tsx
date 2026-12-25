import { Heart } from "lucide-react";
import { IconButton } from "@/app-v3/flow";

/** Save an artist to your artists, or take them off again. */
export function HeartButton({
  name,
  saved,
  onToggle,
}: {
  name: string;
  saved: boolean;
  onToggle: () => void;
}) {
  return (
    <IconButton
      icon={
        <Heart
          size={22}
          strokeWidth={1.75}
          fill={saved ? "currentColor" : "none"}
          aria-hidden="true"
        />
      }
      label={`Save ${name} to your artists`}
      aria-pressed={saved}
      onClick={onToggle}
    />
  );
}
