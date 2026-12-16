import { useSyncExternalStore } from "react";
import type { SittingRef } from "./sittingData";

/* The one Sitting sheet: whichever screen opens it (Calendar, Home, Booking), it is drawn by the first
   SittingSheetHost on the page, so mounting a host in more than one place never draws it twice. */

let current: SittingRef | null = null;
let hosts: number[] = [];
let hostSeq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(fn => fn());

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Opens the Sitting sheet for an appointment. Pass what is already known to save a lookup. */
export function openSitting(ref: SittingRef): void {
  if (!Number.isFinite(ref.appointmentId)) return;
  current = { ...ref };
  emit();
}

/** Closes the Sitting sheet. */
export function closeSitting(): void {
  if (!current) return;
  current = null;
  emit();
}

export function useOpenSitting(): SittingRef | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null
  );
}

/** A host takes a place in line on mount; only the first in line draws the sheet. */
export function joinHosts(): number {
  const id = ++hostSeq;
  hosts = [...hosts, id];
  emit();
  return id;
}
export function leaveHosts(id: number): void {
  hosts = hosts.filter(h => h !== id);
  emit();
}
export function useLeadHost(): number | null {
  return useSyncExternalStore(
    subscribe,
    () => hosts[0] ?? null,
    () => null
  );
}

/** For tests: forget the open sheet and every host. */
export function resetSittingStore(): void {
  current = null;
  hosts = [];
  emit();
}
