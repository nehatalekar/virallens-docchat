import { Fragment, type ReactNode } from "react";

// A deliberately small Markdown renderer: paragraphs, headings, lists, tables,
// bold, and [n] citation markers. It builds React elements only, never HTML
// strings, so text from a document can't inject markup into the page.

type Props = {
  text: string;
  /** Renders a [n] marker; markers stay plain text when omitted. */
  renderMarker?: (n: number) => ReactNode;
  /** Text of the passage to highlight, e.g. the quote behind a citation. */
  highlight?: string;
};

type Block =
  | { kind: "p"; text: string }
  | { kind: "h"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "table"; header: string[]; rows: string[][] };

const norm = (s: string) => s.toLowerCase().replace(/[|*#]/g, " ").replace(/\s+/g, " ").trim();

export function Markdown({ text, renderMarker, highlight }: Props) {
  const target = highlight ? norm(highlight) : "";
  const isHit = (s: string) => target.length > 0 && (norm(s).includes(target) || (norm(s).length > 12 && target.includes(norm(s))));
  const inline = (s: string) => renderInline(s, renderMarker);

  return (
    <div className="space-y-3 leading-relaxed">
      {parse(text).map((b, i) => {
        switch (b.kind) {
          case "h":
            return (
              <p key={i} className={`font-semibold ${b.level <= 2 ? "text-base" : "text-sm"} ${isHit(b.text) ? "hl" : ""}`}>
                {inline(b.text)}
              </p>
            );
          case "list": {
            const Tag = b.ordered ? "ol" : "ul";
            return (
              <Tag key={i} className={`space-y-1 pl-5 ${b.ordered ? "list-decimal" : "list-disc"}`}>
                {b.items.map((item, k) => (
                  <li key={k} className={isHit(item) ? "hl" : ""}>
                    {inline(item)}
                  </li>
                ))}
              </Tag>
            );
          }
          case "table":
            return (
              <div key={i} className="overflow-x-auto">
                <table className="min-w-full border-collapse text-sm">
                  <thead>
                    <tr>
                      {b.header.map((c, k) => (
                        <th key={k} className="border border-zinc-200 bg-zinc-50 px-2 py-1 text-left font-medium">
                          {inline(c)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, k) => (
                      <tr key={k} className={isHit(r.join(" ")) ? "hl" : ""}>
                        {r.map((c, n) => (
                          <td key={n} className="border border-zinc-200 px-2 py-1 align-top">
                            {inline(c)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default: {
            const exact = highlight ? findPassage(b.text, highlight) : null;
            if (exact) {
              return (
                <p key={i} className="whitespace-pre-line">
                  {inline(b.text.slice(0, exact.start))}
                  <mark className="hl">{inline(b.text.slice(exact.start, exact.end))}</mark>
                  {inline(b.text.slice(exact.end))}
                </p>
              );
            }
            return (
              <p key={i} className={`whitespace-pre-line ${isHit(b.text) ? "hl" : ""}`}>
                {inline(b.text)}
              </p>
            );
          }
        }
      })}
    </div>
  );
}

/** Where the quote sits in this text, ignoring differences in whitespace and case. */
function findPassage(text: string, quote: string): { start: number; end: number } | null {
  const words = quote.trim().split(/\s+/).filter(Boolean);
  if (words.length < 3) return null;
  const pattern = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const m = new RegExp(pattern, "i").exec(text);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

function renderInline(s: string, renderMarker?: (n: number) => ReactNode): ReactNode {
  return s.split(/(\*\*[^*]+\*\*|\[\d+\])/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
    const marker = /^\[(\d+)\]$/.exec(part);
    if (marker && renderMarker) return <Fragment key={i}>{renderMarker(Number(marker[1]))}</Fragment>;
    return part;
  });
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, "|").trim());

function parse(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.join("").trim()) blocks.push({ kind: "p", text: para.join("\n").trim() });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (trimmed.startsWith("|")) {
      flush();
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().startsWith("|")) {
        if (!/^\|[\s:|-]+\|$/.test(lines[i]!.trim())) rows.push(cells(lines[i]!));
        i++;
      }
      i--;
      if (rows.length > 0) blocks.push({ kind: "table", header: rows[0]!, rows: rows.slice(1) });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flush();
      blocks.push({ kind: "h", level: heading[1]!.length, text: heading[2]! });
      continue;
    }

    const bullet = /^([-*]|\d+[.)])\s+(.*)$/.exec(trimmed);
    if (bullet) {
      flush();
      const ordered = /\d/.test(bullet[1]!);
      const last = blocks.at(-1);
      if (last?.kind === "list" && last.ordered === ordered && lines[i - 1]?.trim() !== "") last.items.push(bullet[2]!);
      else blocks.push({ kind: "list", ordered, items: [bullet[2]!] });
      continue;
    }

    if (trimmed === "") flush();
    else para.push(line);
  }
  flush();
  return blocks;
}
