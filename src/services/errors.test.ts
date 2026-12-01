import { describe, expect, it } from "vitest";
import { getErrorMessage } from "./errors";

describe("getErrorMessage", () => {
  it("keeps messages from errors, Tauri command strings, and message objects", () => {
    expect(getErrorMessage(new Error("Disk full."), "Fallback")).toBe(
      "Disk full.",
    );
    expect(getErrorMessage("Invalid project ID.", "Fallback")).toBe(
      "Invalid project ID.",
    );
    expect(getErrorMessage({ message: "Locked." }, "Fallback")).toBe(
      "Locked.",
    );
  });

  it("uses the fallback when there is no readable message", () => {
    expect(getErrorMessage(new Error("  "), "Fallback")).toBe("Fallback");
    expect(getErrorMessage("", "Fallback")).toBe("Fallback");
    expect(getErrorMessage(null, "Fallback")).toBe("Fallback");
    expect(getErrorMessage({ code: 5 }, "Fallback")).toBe("Fallback");
  });
});
