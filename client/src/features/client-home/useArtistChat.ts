import { useRef, useState } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { readableError, toast } from "@/app-v3/flow";

/** Opens the client's chat with an artist, starting one if there is none. One at a time. */
export function useArtistChat() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const utils = trpc.useUtils();
  const getOrCreate = trpc.conversations.getOrCreate.useMutation();
  const busy = useRef(false);
  const [opening, setOpening] = useState<string | null>(null);

  async function openChat(artistId: string) {
    if (busy.current) return;
    if (!user?.id) {
      toast("Please sign in again to open this chat.", { tone: "attention" });
      return;
    }
    busy.current = true;
    setOpening(artistId);
    try {
      const chat = await getOrCreate.mutateAsync({
        artistId,
        clientId: user.id,
      });
      if (!chat?.id) throw new Error("This chat couldn’t open. Try again.");
      void utils.conversations.list.invalidate();
      navigate(`/chat/${chat.id}`);
    } catch (e) {
      toast(readableError(e), { tone: "attention" });
    } finally {
      busy.current = false;
      setOpening(null);
    }
  }
  /** The artist whose chat is opening, so their button can say so. */
  return { opening, openChat };
}
