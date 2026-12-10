export interface ExtractedPage {
  /** 1-based. A real page for PDFs; a section of roughly page size for other formats. */
  number: number;
  text: string;
  /** Raw positioned text, kept only for pages whose table layout looked unreliable. */
  messyTableSource?: string;
}

/** A problem with the file itself. Shown to the user and never retried. */
export class UnreadableFileError extends Error {}

/** Postgres text can't hold NUL, and PDFs love to emit odd whitespace. */
export function cleanText(s: string): string {
  return s
    .replace(/\u0000/g, "")
    .replace(/[  -​  　]/g, " ")
    .normalize("NFC");
}
