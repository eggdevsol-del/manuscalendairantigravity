import { act, cleanup, render, renderHook } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WALLPAPER_IDS } from "@shared/wallpapers";

const m = vi.hoisted(() => ({
  get: vi.fn(),
  upsert: vi.fn(),
  /** What artistSettings.getPublicByArtistId answers, by artist. */
  shared: {} as Record<string, string | null>,
  asked: [] as string[],
}));
vi.mock("@/lib/trpcVanilla", () => ({
  trpcVanilla: {
    artistSettings: { get: { query: m.get }, upsert: { mutate: m.upsert } },
  },
}));
vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => null,
}));
vi.mock("@/lib/trpc", () => {
  const mutation = {
    useMutation: () => ({
      isPending: false,
      error: null,
      reset: () => {},
      mutateAsync: async () => ({}),
      mutate: () => {},
    }),
  };
  return {
    trpc: {
      useUtils: () => ({}),
      artistSettings: {
        getPublicByArtistId: {
          useQuery: ({ artistId }: { artistId: string }) => {
            m.asked.push(artistId);
            return { data: { wallpaper: m.shared[artistId] ?? null } };
          },
        },
        // the artist's own settings, read by the details sheet for the quote hold line
        get: { useQuery: () => ({ data: undefined }) },
      },
      // whether offers are switched on, read by the details sheet for Create promo
      offers: {
        list: { useQuery: () => ({ data: undefined, isError: false }) },
      },
      safety: {
        myReports: { useQuery: () => ({ data: [], isSuccess: true }) },
        report: mutation,
        block: mutation,
        unblock: mutation,
      },
    },
  };
});

type Module = typeof import("./wallpaper");
/** A fresh copy of the module each time, as each app load has. */
const load = async (): Promise<Module> => {
  vi.resetModules();
  return import("./wallpaper");
};
const signIn = (role: string, storage: Storage = localStorage) => {
  storage.setItem("authToken", "token");
  storage.setItem("user", JSON.stringify({ id: "u1", role }));
};
const wall = () => document.documentElement.dataset.wall;
const settle = () => act(async () => {});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete document.documentElement.dataset.wall;
  m.get.mockReset();
  m.upsert.mockReset();
  m.shared = {};
  m.asked = [];
});
afterEach(() => cleanup());

describe("the wallpaper list", () => {
  it("is the one list the server checks, in the same order", async () => {
    const { WALLPAPERS } = await load();
    expect(WALLPAPERS.map(w => w.id)).toEqual([...WALLPAPER_IDS]);
  });
});

describe("the artist's saved wallpaper on sign-in", () => {
  it("is taken as this device's choice when one is saved", async () => {
    signIn("artist");
    localStorage.setItem("tattoi-wallpaper", "violet");
    m.get.mockResolvedValue({ wallpaper: "ocean", shareWallpaper: 0 });
    const w = await load();
    const changed = vi.fn();
    const off = w.onWallpaperChange(changed);
    w.applyWallpaper();
    // the device's own paints at once, then the saved one
    await settle();
    expect(m.get).toHaveBeenCalledTimes(1);
    expect(wall()).toBe("ocean");
    expect(w.getWallpaper()).toBe("ocean");
    expect(changed).toHaveBeenCalledWith("ocean");
    off();
  });

  it("asks once per app load", async () => {
    signIn("artist");
    m.get.mockResolvedValue({ wallpaper: "ocean" });
    const w = await load();
    w.applyWallpaper();
    w.applyWallpaper();
    await settle();
    expect(m.get).toHaveBeenCalledTimes(1);
  });

  it("works for a session kept only for this tab", async () => {
    signIn("artist", sessionStorage);
    m.get.mockResolvedValue({ wallpaper: "forest" });
    const w = await load();
    w.applyWallpaper();
    await settle();
    expect(w.getWallpaper()).toBe("forest");
  });

  it("keeps the device's own when none is saved", async () => {
    signIn("artist");
    localStorage.setItem("tattoi-wallpaper", "rose");
    m.get.mockResolvedValue({ wallpaper: null });
    const w = await load();
    w.applyWallpaper();
    await settle();
    expect(wall()).toBe("rose");
    expect(localStorage.getItem("tattoi-wallpaper")).toBe("rose");
  });

  it("ignores a saved value that is not a wallpaper", async () => {
    signIn("artist");
    m.get.mockResolvedValue({ wallpaper: "neon" });
    const w = await load();
    w.applyWallpaper();
    await settle();
    expect(wall()).toBe("violet");
    expect(localStorage.getItem("tattoi-wallpaper")).toBeNull();
  });

  it("never undoes a choice made on this device while it was asking", async () => {
    signIn("artist");
    let answer!: (v: unknown) => void;
    m.get.mockReturnValue(new Promise(r => (answer = r)));
    const w = await load();
    w.applyWallpaper();
    await settle();
    w.setWallpaper("white");
    answer({ wallpaper: "ocean" });
    await settle();
    expect(wall()).toBe("white");
    expect(w.getWallpaper()).toBe("white");
  });

  it("stays quiet and keeps the device's own when the server cannot answer", async () => {
    signIn("artist");
    localStorage.setItem("tattoi-wallpaper", "dawn");
    m.get.mockRejectedValue(new Error("offline"));
    const w = await load();
    w.applyWallpaper();
    await settle();
    expect(wall()).toBe("dawn");
  });

  it("does not ask for a client, a merchant or someone signed out", async () => {
    for (const role of ["client", "merchant", null]) {
      localStorage.clear();
      if (role) signIn(role);
      const w = await load();
      w.applyWallpaper();
      await settle();
    }
    // a stored role with no token is signed out too
    localStorage.clear();
    localStorage.setItem("user", JSON.stringify({ role: "artist" }));
    const w = await load();
    w.applyWallpaper();
    await settle();
    expect(m.get).not.toHaveBeenCalled();
  });
});

describe("a choice that did not reach the server", () => {
  const UNSYNCED = "tattoi-wallpaper-unsynced";
  /** An app load where the artist chose `id` and the save failed (or never went). */
  const chooseUnsaved = async (id: "forest" | "white") => {
    m.get.mockResolvedValue({ wallpaper: "ocean" });
    const w = await load();
    w.applyWallpaper();
    await settle();
    // the save is refused: the card never hears it was kept
    const off = w.registerWallpaperSaver(() => {});
    w.setWallpaper(id);
    off();
    m.get.mockClear();
  };

  it("is kept on the next start, and sent again instead of taking the saved one", async () => {
    signIn("artist");
    await chooseUnsaved("forest");
    m.upsert.mockResolvedValue({});
    const w = await load();
    w.applyWallpaper();
    await settle();
    expect(wall()).toBe("forest");
    expect(w.getWallpaper()).toBe("forest");
    expect(m.get).not.toHaveBeenCalled();
    expect(m.upsert).toHaveBeenCalledWith({ wallpaper: "forest" });
    expect(localStorage.getItem(UNSYNCED)).toBeNull();
    // once it has reached the server, the start after takes the saved one again
    m.get.mockResolvedValue({ wallpaper: "sunset" });
    const next = await load();
    next.applyWallpaper();
    await settle();
    expect(next.getWallpaper()).toBe("sunset");
  });

  it("is still kept, and still waiting, when sending it again fails", async () => {
    signIn("artist");
    await chooseUnsaved("white");
    m.upsert.mockRejectedValue(new Error("offline"));
    const w = await load();
    w.applyWallpaper();
    await settle();
    expect(wall()).toBe("white");
    expect(localStorage.getItem("tattoi-wallpaper")).toBe("white");
    expect(JSON.parse(localStorage.getItem(UNSYNCED)!)).toMatchObject({
      id: "white",
    });
  });

  it("waits from the moment it is handed to the saver, so closing within the pause keeps it", async () => {
    signIn("artist");
    m.get.mockResolvedValue({ wallpaper: "ocean" });
    const first = await load();
    first.registerWallpaperSaver(() => new Promise(() => {}));
    first.setWallpaper("forest");
    // the app closes here, before the save was answered
    m.upsert.mockResolvedValue({});
    const w = await load();
    w.applyWallpaper();
    await settle();
    expect(w.getWallpaper()).toBe("forest");
    expect(m.upsert).toHaveBeenCalledWith({ wallpaper: "forest" });
  });

  it("is not waiting once the server keeps it", async () => {
    signIn("artist");
    const w = await load();
    w.registerWallpaperSaver(() => {});
    w.setWallpaper("forest");
    expect(localStorage.getItem(UNSYNCED)).not.toBeNull();
    // an older save answering after a newer choice leaves the newer one waiting
    w.setWallpaper("rose");
    w.markWallpaperSynced("forest");
    expect(localStorage.getItem(UNSYNCED)).not.toBeNull();
    w.markWallpaperSynced("rose");
    expect(localStorage.getItem(UNSYNCED)).toBeNull();
    m.get.mockResolvedValue({ wallpaper: "ocean" });
    const next = await load();
    next.applyWallpaper();
    await settle();
    expect(next.getWallpaper()).toBe("ocean");
    expect(m.upsert).not.toHaveBeenCalled();
  });

  it("is not waiting when the saved one is that choice already", async () => {
    signIn("artist");
    await chooseUnsaved("forest");
    const w = await load();
    w.adoptSavedWallpaper("forest");
    expect(localStorage.getItem(UNSYNCED)).toBeNull();
  });

  it("is left behind when a newer choice was made with nothing to save it", async () => {
    signIn("artist");
    await chooseUnsaved("forest");
    const between = await load();
    between.setWallpaper("dawn");
    m.get.mockResolvedValue({ wallpaper: "ocean" });
    const w = await load();
    w.applyWallpaper();
    await settle();
    expect(m.upsert).not.toHaveBeenCalled();
    expect(w.getWallpaper()).toBe("ocean");
    expect(localStorage.getItem(UNSYNCED)).toBeNull();
  });

  it("is never sent for another account signed in on this device", async () => {
    signIn("artist");
    await chooseUnsaved("forest");
    localStorage.setItem("user", JSON.stringify({ id: "u2", role: "artist" }));
    m.get.mockResolvedValue({ wallpaper: "ocean" });
    const w = await load();
    w.applyWallpaper();
    await settle();
    expect(m.upsert).not.toHaveBeenCalled();
    expect(w.getWallpaper()).toBe("ocean");
  });

  it("is never sent when a newer choice was made while starting", async () => {
    signIn("artist");
    await chooseUnsaved("forest");
    const w = await load();
    w.applyWallpaper();
    w.setWallpaper("white");
    await settle();
    expect(m.upsert).not.toHaveBeenCalled();
    expect(w.getWallpaper()).toBe("white");
  });

  it("is not kept for a client, whose choice has no saver", async () => {
    signIn("client");
    const w = await load();
    w.setWallpaper("forest");
    expect(localStorage.getItem(UNSYNCED)).toBeNull();
  });
});

describe("saving a choice to the server", () => {
  it("gives each choice to the registered saver, the newest registration first", async () => {
    const w = await load();
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = w.registerWallpaperSaver(first);
    w.setWallpaper("ocean");
    expect(first).toHaveBeenLastCalledWith("ocean");
    const offSecond = w.registerWallpaperSaver(second);
    w.setWallpaper("forest");
    expect(second).toHaveBeenLastCalledWith("forest");
    expect(first).toHaveBeenCalledTimes(1);
    offSecond();
    w.setWallpaper("rose");
    expect(first).toHaveBeenLastCalledWith("rose");
    offFirst();
    w.setWallpaper("dawn");
    expect(first).toHaveBeenCalledTimes(2);
    expect(w.getWallpaper()).toBe("dawn");
  });

  it("does not send back a wallpaper taken from the server", async () => {
    const w = await load();
    const save = vi.fn();
    const off = w.registerWallpaperSaver(save);
    w.adoptSavedWallpaper("sunset");
    expect(w.getWallpaper()).toBe("sunset");
    expect(save).not.toHaveBeenCalled();
    off();
  });
});

describe("an artist's shared wallpaper on a client's screen", () => {
  it("shows while applied, then puts the client's own back, never storing it", async () => {
    localStorage.setItem("tattoi-wallpaper", "forest");
    const w = await load();
    w.applyWallpaper("forest");
    const changed = vi.fn();
    const off = w.onWallpaperChange(changed);
    const restore = w.applyArtistWallpaper("white");
    expect(wall()).toBe("white");
    expect(localStorage.getItem("tattoi-wallpaper")).toBe("forest");
    expect(w.getWallpaper()).toBe("forest");
    restore();
    expect(wall()).toBe("forest");
    // a second call changes nothing
    w.applyWallpaper("rose");
    restore();
    expect(wall()).toBe("rose");
    expect(changed).not.toHaveBeenCalled();
    expect(localStorage.getItem("tattoi-wallpaper")).toBe("forest");
    off();
  });

  it("puts back the one still asked for when two overlap", async () => {
    const w = await load();
    w.applyWallpaper();
    const a = w.applyArtistWallpaper("ocean");
    const b = w.applyArtistWallpaper("sunset");
    a();
    expect(wall()).toBe("sunset");
    b();
    expect(wall()).toBe("violet");
  });

  it("keeps showing over a wallpaper taken from the server, which shows once it ends", async () => {
    const w = await load();
    const restore = w.applyArtistWallpaper("white");
    w.adoptSavedWallpaper("ocean");
    expect(wall()).toBe("white");
    restore();
    expect(wall()).toBe("ocean");
  });

  it("is applied by the hook while mounted and restored on unmount", async () => {
    localStorage.setItem("tattoi-wallpaper", "graphite");
    const w = await load();
    w.applyWallpaper("graphite");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { rerender, unmount } = renderHook(
      ({ id }: { id: unknown }) => w.useArtistWallpaper(id),
      { initialProps: { id: "ocean" as unknown } }
    );
    expect(wall()).toBe("ocean");
    rerender({ id: "rose" });
    expect(wall()).toBe("rose");
    // a screen whose artist does not share shows the viewer's own
    rerender({ id: null });
    expect(wall()).toBe("graphite");
    rerender({ id: "not-a-wall" });
    expect(wall()).toBe("graphite");
    rerender({ id: "dawn" });
    expect(wall()).toBe("dawn");
    unmount();
    expect(wall()).toBe("graphite");
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
    expect(localStorage.getItem("tattoi-wallpaper")).toBe("graphite");
  });
});

describe("the conversation's details sheet", () => {
  const sheet = async (props: Record<string, unknown> = {}) => {
    const { InfoSheet } = await import("../flow/thread/InfoSheet");
    const base = {
      open: true,
      onClose: () => {},
      conversationId: 102,
      side: "client" as const,
      name: "Kai Nakamura",
      otherUserId: "kai",
      pin: { text: "", tone: null, calendar: false, sessionId: null },
      blockedByMe: false,
      messagingBlocked: false,
      onBlockChange: () => {},
    };
    const view = render(createElement(InfoSheet, { ...base, ...props }));
    return {
      ...view,
      again: (next: Record<string, unknown>) =>
        view.rerender(createElement(InfoSheet, { ...base, ...props, ...next })),
    };
  };

  it("wears the artist's shared wallpaper while open, and the client's own after", async () => {
    localStorage.setItem("tattoi-wallpaper", "forest");
    m.shared.kai = "white";
    const w = await load();
    w.applyWallpaper("forest");
    const { again } = await sheet();
    expect(m.asked).toContain("kai");
    expect(wall()).toBe("white");
    again({ open: false });
    expect(wall()).toBe("forest");
    expect(localStorage.getItem("tattoi-wallpaper")).toBe("forest");
  });

  it("keeps the client's own when the artist does not share", async () => {
    const w = await load();
    w.applyWallpaper("rose");
    await sheet();
    expect(wall()).toBe("rose");
  });

  it("is not asked for on the artist's side or before it opens", async () => {
    m.shared.kai = "white";
    const w = await load();
    w.applyWallpaper("rose");
    await sheet({ side: "artist" });
    cleanup();
    await sheet({ open: false });
    expect(m.asked).toEqual([]);
    expect(wall()).toBe("rose");
  });
});
