/**
 * Packs text into pieces of at most `max` characters without cutting through
 * a sentence or a table row. Tables are split into row groups that each carry
 * the header, so a chunk from the middle of a table still says what its
 * columns mean. Prose chunks overlap by one short sentence to keep context
 * across the boundary.
 */
export function pack(text: string, max: number, overlap = 0): string[] {
  const chunks: string[] = [];
  let current: Unit[] = [];
  let size = 0;

  for (const unit of units(text, max)) {
    if (current.length > 0 && size + unit.text.length > max) {
      chunks.push(join(current));
      const last = current.at(-1)!;
      // Carry a short trailing sentence into the next chunk; never a table piece.
      current = !last.table && last.text.length <= overlap ? [last] : [];
      size = current.length > 0 ? last.text.length + 1 : 0;
    }
    current.push(unit);
    size += unit.text.length + 1;
  }
  if (current.length > 0) chunks.push(join(current));
  return chunks;
}

function join(units: Unit[]): string {
  let out = "";
  units.forEach((u, i) => {
    if (i > 0) out += u.table || units[i - 1]!.table ? "\n\n" : " ";
    out += u.text;
  });
  return out.trim();
}

interface Unit {
  text: string;
  table: boolean;
}

const isTableLine = (line: string) => line.trimStart().startsWith("|");

function units(text: string, max: number): Unit[] {
  const out: Unit[] = [];
  const lines = text.split("\n");
  let prose: string[] = [];

  const flushProse = () => {
    for (const para of prose.join("\n").split(/\n\s*\n/)) {
      const flat = para.replace(/\s*\n\s*/g, " ").trim();
      if (flat) out.push(...sentences(flat, max).map((s) => ({ text: s, table: false })));
    }
    prose = [];
  };

  for (let i = 0; i < lines.length; ) {
    if (!isTableLine(lines[i]!)) {
      prose.push(lines[i]!);
      i++;
      continue;
    }
    flushProse();
    let j = i;
    while (j < lines.length && isTableLine(lines[j]!)) j++;
    out.push(...tableUnits(lines.slice(i, j), max));
    i = j;
  }
  flushProse();
  return out;
}

function tableUnits(rows: string[], max: number): Unit[] {
  const hasHeader = rows.length > 1 && /^\|[\s:|-]+\|$/.test(rows[1]!.trim());
  const header = hasHeader ? rows.slice(0, 2) : [];
  const body = hasHeader ? rows.slice(2) : rows;
  const headerSize = header.join("\n").length + 1;

  const out: Unit[] = [];
  let group: string[] = [];
  let size = headerSize;
  for (const row of body) {
    if (group.length > 0 && size + row.length + 1 > max) {
      out.push({ text: [...header, ...group].join("\n"), table: true });
      group = [];
      size = headerSize;
    }
    group.push(row.length > max ? row.slice(0, max) : row);
    size += row.length + 1;
  }
  if (group.length > 0 || header.length > 0) out.push({ text: [...header, ...group].join("\n"), table: true });
  return out;
}

function sentences(paragraph: string, max: number): string[] {
  const parts = paragraph.split(/(?<=[.!?])\s+(?=["'(\[]?[\p{Lu}\p{N}])/u);
  // A "sentence" longer than a whole chunk (lists, legal run-ons) is cut on word boundaries.
  return parts.flatMap((s) => (s.length <= max ? [s] : hardWrap(s, max)));
}

function hardWrap(s: string, max: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of s.split(" ")) {
    if (line && line.length + word.length + 1 > max) {
      out.push(line);
      line = "";
    }
    line = line ? `${line} ${word}` : word.slice(0, max);
  }
  if (line) out.push(line);
  return out;
}
