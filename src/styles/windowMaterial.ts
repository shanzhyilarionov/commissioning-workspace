import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { AppTheme } from "./theme";

export type WindowMaterial = "opaque" | "translucent";

export function resolveWindowMaterial(): WindowMaterial {
  return isTauri() && navigator.userAgent.includes("Macintosh")
    ? "translucent"
    : "opaque";
}

export function initializeWindowMaterial(): void {
  document.documentElement.dataset.windowMaterial = resolveWindowMaterial();
}

export async function syncWindowTheme(theme: AppTheme): Promise<void> {
  if (resolveWindowMaterial() !== "translucent") {
    return;
  }

  try {
    await getCurrentWindow().setTheme(theme === "system" ? null : theme);
  } catch (error) {
    console.error("Failed to sync the window theme:", error);
  }
}
