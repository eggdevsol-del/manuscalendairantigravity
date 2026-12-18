import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { MESSAGING_BLOCKED } from "@shared/safety";
import { Button, Chip } from "../controls";
import { Icon } from "../icons";
import { PHOTO_CAPTION_MAX } from "./messageKind";

export interface ComposerProps {
  id: number;
  name: string;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  sending: boolean;
  onPhoto: (event: ChangeEvent<HTMLInputElement>) => void;
  /**
   * Sends a chosen photo with the words typed under it (empty for none). When given, a chosen photo
   * waits in the composer for a caption and a tap on Send; without it, a photo is sent at once.
   */
  onSendPhoto?: (file: File, caption: string) => void;
  uploading: boolean;
  /** A few words that go into the box (never sent on their own). */
  replies: string[];
  messagingBlocked: boolean;
  blockedByMe: boolean;
  onUnblock?: () => void;
  /** Why the last send failed, in the app's words. */
  error?: string | null;
}

/**
 * The foot of the thread: quick words, the photo button and a box that grows with what is typed.
 * Enter sends and Shift+Enter starts a new line. A chosen photo is sent at once, as its own message,
 * as the server stores photos. While messaging is off, a card says so in the app's words instead.
 */
export function Composer({
  id,
  name,
  value,
  onChange,
  onSend,
  sending,
  onPhoto,
  onSendPhoto,
  uploading,
  replies,
  messagingBlocked,
  blockedByMe,
  onUnblock,
  error,
}: ComposerProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const foot = useRef<HTMLElement | null>(null);
  const captionBox = useRef<HTMLTextAreaElement>(null);
  // a photo chosen to send with a caption, and its preview
  const [staged, setStaged] = useState<{
    file: File;
    preview: string | null;
  } | null>(null);
  const [caption, setCaption] = useState("");
  useEffect(
    () => () => {
      if (staged?.preview && typeof URL.revokeObjectURL === "function")
        URL.revokeObjectURL(staged.preview);
    },
    [staged]
  );
  useEffect(() => {
    if (staged) captionBox.current?.focus();
  }, [staged]);
  // toasts and undo pills sit above the foot while the thread is open, never over the box
  useEffect(() => {
    const el = foot.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const body = document.body;
    const lift = () =>
      body.style.setProperty("--tf-thr-foot-h", `${el.offsetHeight}px`);
    lift();
    const watch = new ResizeObserver(lift);
    watch.observe(el);
    return () => {
      watch.disconnect();
      body.style.removeProperty("--tf-thr-foot-h");
    };
  }, [messagingBlocked]);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(132, el.scrollHeight)}px`;
  }, [value]);

  if (messagingBlocked)
    return (
      <div
        className="tf-thr-foot"
        ref={el => {
          foot.current = el;
        }}
      >
        <div
          className="tf-card tf-card--tight tf-thr-blocked"
          role="status"
          id={`message-blocked-${id}`}
        >
          <span className="tf-thr-blocked-icon" aria-hidden="true">
            <Icon name="block" size={20} />
          </span>
          <div className="tf-grow">
            <p className="tf-thr-blocked-title">
              {blockedByMe ? `You blocked ${name}` : MESSAGING_BLOCKED}
            </p>
            <p className="tf-sub">
              Existing bookings and payments are kept. New booking proposals and
              replies can’t be sent while messaging is off.
            </p>
          </div>
          {blockedByMe && onUnblock ? (
            <Button small onClick={onUnblock} aria-label={`Unblock ${name}`}>
              Unblock
            </Button>
          ) : null}
        </div>
      </div>
    );

  const canSend = !!value.trim() && !sending;
  const choosePhoto = (event: ChangeEvent<HTMLInputElement>) => {
    if (!onSendPhoto) return onPhoto(event);
    const chosen = event.target.files?.[0];
    // the same photo can be chosen again after it is removed
    event.target.value = "";
    if (!chosen) return;
    // anything that is not an image goes the usual way, which says why it cannot be sent
    if (!chosen.type.startsWith("image/")) return onPhoto(event);
    setCaption("");
    setStaged({
      file: chosen,
      preview:
        typeof URL.createObjectURL === "function"
          ? URL.createObjectURL(chosen)
          : null,
    });
  };
  const dropPhoto = () => {
    setStaged(null);
    setCaption("");
  };
  const sendPhoto = () => {
    if (!staged || !onSendPhoto || uploading) return;
    onSendPhoto(staged.file, caption.trim());
    dropPhoto();
  };
  const insert = (words: string) => {
    const next = value.trim() ? `${value.replace(/\s+$/, "")} ${words}` : words;
    onChange(next);
    requestAnimationFrame(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };
  return (
    <form
      className="tf-thr-foot"
      ref={el => {
        foot.current = el;
      }}
      onSubmit={e => {
        e.preventDefault();
        if (canSend) onSend();
      }}
    >
      {replies.length && !value.trim() ? (
        <div
          className="tf-thr-quick"
          role="group"
          aria-label="Start a reply with"
        >
          {replies.map(words => (
            <Chip key={words} onClick={() => insert(words)}>
              {words}
            </Chip>
          ))}
        </div>
      ) : null}
      {error ? (
        <p className="tf-thr-send-error" role="alert">
          {error}
        </p>
      ) : null}
      {uploading ? (
        <p className="tf-thr-fine tf-thr-uploading" role="status">
          Sending your photo…
        </p>
      ) : null}
      {staged ? (
        <div
          className="tf-card tf-card--tight tf-thr-photoset tf-thr-stage"
          role="group"
          aria-label="Photo to send"
        >
          {staged.preview ? (
            <span className="tf-thr-shot tf-thr-shot--one">
              <img src={staged.preview} alt="The photo you chose" />
            </span>
          ) : (
            <p className="tf-thr-fine">{staged.file.name}</p>
          )}
          <label className="tf-sr" htmlFor={`photo-caption-${id}`}>
            Caption (optional)
          </label>
          <textarea
            id={`photo-caption-${id}`}
            ref={captionBox}
            className="tf-textarea tf-thr-caption"
            rows={1}
            maxLength={PHOTO_CAPTION_MAX}
            value={caption}
            placeholder="Add a caption (optional)"
            autoComplete="off"
            onChange={e => setCaption(e.target.value)}
            onKeyDown={e => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                sendPhoto();
              } else if (e.key === "Escape") {
                e.preventDefault();
                dropPhoto();
              }
            }}
          />
          <div className="tf-thr-card-actions tf-thr-card-actions--fill">
            <Button onClick={dropPhoto}>Remove photo</Button>
            <Button kind="primary" disabled={uploading} onClick={sendPhoto}>
              Send photo
            </Button>
          </div>
        </div>
      ) : null}
      <div className="tf-thr-compose">
        <input
          hidden
          ref={file}
          type="file"
          accept="image/*"
          onChange={choosePhoto}
          aria-hidden="true"
          tabIndex={-1}
        />
        <button
          type="button"
          className="tf-thr-attach"
          aria-label="Send a photo"
          disabled={uploading || !!staged}
          onClick={() => file.current?.click()}
        >
          <Icon name="image" size={22} />
        </button>
        <div className="tf-thr-field">
          <label className="tf-sr" htmlFor={`message-${id}`}>
            Message
          </label>
          <span className="tf-sr" id={`message-${id}-to`}>
            To {name}
          </span>
          <textarea
            id={`message-${id}`}
            ref={input}
            className="tf-thr-input"
            rows={1}
            value={value}
            enterKeyHint="send"
            autoComplete="off"
            aria-describedby={`message-${id}-to`}
            placeholder="Write a message…"
            onChange={e => onChange(e.target.value)}
            onKeyDown={e => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                if (canSend) onSend();
              }
            }}
          />
          <button
            type="submit"
            className="tf-thr-send"
            aria-label="Send message"
            disabled={!canSend}
          >
            <Icon name="arrow-up" size={20} />
          </button>
        </div>
      </div>
    </form>
  );
}
