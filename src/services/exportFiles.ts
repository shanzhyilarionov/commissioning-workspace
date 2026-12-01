import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import type { jsPDF } from "jspdf";

interface SavePathOptions {
  title: string;
  defaultFileName: string;
  filterName: string;
  extension: string;
}

// Replaces characters that are invalid in file names on common platforms.
export function sanitizeFileName(value: string, fallback: string): string {
  const normalized = value
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "");

  return (normalized || fallback).slice(0, 120);
}

// A sortable UTC timestamp such as "2026-12-01 13-45-07" that is safe to use
// in a file name.
export function fileNameTimestamp(date = new Date()): string {
  return date.toISOString().replace("T", " ").replace(/:/g, "-").slice(0, 19);
}

// Asks for a destination and makes sure it carries the expected extension.
// Returns null when the dialog is cancelled.
export async function chooseSavePath({
  title,
  defaultFileName,
  filterName,
  extension,
}: SavePathOptions): Promise<string | null> {
  const path = await save({
    title,
    defaultPath: defaultFileName,
    filters: [{ name: filterName, extensions: [extension] }],
  });

  if (!path) {
    return null;
  }

  return path.toLowerCase().endsWith(`.${extension}`)
    ? path
    : `${path}.${extension}`;
}

// Saves a generated PDF to a user-chosen path. The document is only created
// once a destination has been chosen. Returns null when cancelled.
export async function savePdfDocument(
  title: string,
  defaultFileName: string,
  createDocument: () => jsPDF,
): Promise<string | null> {
  const outputPath = await chooseSavePath({
    title,
    defaultFileName,
    filterName: "PDF document",
    extension: "pdf",
  });

  if (!outputPath) {
    return null;
  }

  const bytes = Array.from(
    new Uint8Array(createDocument().output("arraybuffer")),
  );
  await invoke("save_report_pdf", { path: outputPath, bytes });

  return outputPath;
}
