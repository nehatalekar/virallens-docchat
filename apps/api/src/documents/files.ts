import path from "node:path";
import { HttpError } from "../http.js";

export type FileKind = "pdf" | "docx" | "text";

export const MIME_BY_KIND: Record<FileKind, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  text: "text/plain",
};

const KIND_BY_EXT: Record<string, FileKind> = {
  ".pdf": "pdf",
  ".docx": "docx",
  ".txt": "text",
  ".md": "text",
  ".markdown": "text",
};

/**
 * Decides the file type from its extension, then checks the bytes agree.
 * The browser-sent MIME type is ignored: it is whatever the client says.
 */
export function detectKind(filename: string, data: Buffer): FileKind {
  const kind = KIND_BY_EXT[path.extname(filename).toLowerCase()];
  if (!kind) throw new HttpError(415, "Supported files are PDF, DOCX, TXT and Markdown");

  const looksRight =
    kind === "pdf"
      ? data.subarray(0, 1024).includes("%PDF-")
      : kind === "docx"
        ? data[0] === 0x50 && data[1] === 0x4b // zip container
        : isUtf8Text(data);
  if (!looksRight) throw new HttpError(415, `This file doesn't look like a valid ${kind.toUpperCase()}`);
  return kind;
}

function isUtf8Text(data: Buffer): boolean {
  if (data.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

/** Browsers send UTF-8 names as latin1 in multipart headers; undo that. */
export function decodeUploadName(raw: string): string {
  const decoded = Buffer.from(raw, "latin1").toString("utf8");
  const name = (decoded.includes("�") ? raw : decoded).normalize("NFC").trim();
  return path.basename(name).slice(0, 255) || "Untitled";
}

/**
 * Key that groups uploads into versions of one document. "Lease.pdf",
 * "lease.PDF" and "Lease .docx" are all the same document; the extension is
 * dropped so a contract re-exported from Word to PDF still replaces itself.
 */
export function nameKey(filename: string): string {
  const stem = filename.slice(0, filename.length - path.extname(filename).length) || filename;
  return stem.toLowerCase().replace(/\s+/g, " ").trim();
}
