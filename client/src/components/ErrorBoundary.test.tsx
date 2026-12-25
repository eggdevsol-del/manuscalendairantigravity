import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
vi.mock("@/lib/errorReporter", () => ({ reportError: vi.fn() }));
import ErrorBoundary from "./ErrorBoundary";

it("draws Try Again in the wallpaper's own solid pair, readable on White as on the rest", () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const Broken = () => {
    throw new Error("broken");
  };
  render(
    <ErrorBoundary>
      <Broken />
    </ErrorBoundary>
  );
  const style = screen
    .getByRole("button", { name: "Try Again" })
    .getAttribute("style");
  expect(style).toMatch(/background: var\(--tf-solid, #242522\)/);
  expect(style).toMatch(/color: var\(--tf-on-solid, #ffffff\)/);
  quiet.mockRestore();
});
