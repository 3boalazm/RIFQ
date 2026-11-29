import { deflateSync } from "node:zlib";
import type { LoadedFont, ReportFonts } from "./font";
import { visualLine } from "./arabic";

/**
 * A minimal PDF 1.7 writer for the report: A4 pages, right-to-left Arabic lines, two weights.
 *
 * Fonts are embedded whole as TrueType (Type0 / CIDFontType2, Identity-H, CIDToGIDMap Identity)
 * with a ToUnicode map, so the text stays selectable and searchable. No external service, no
 * network, nothing fetched while rendering.
 */
export const PAGE_WIDTH = 595.28;
export const PAGE_HEIGHT = 841.89;

type Weight = "regular" | "bold";

interface Run {
  font: LoadedFont;
  glyphs: number[];
  chars: number[];
  /** Per glyph: font units to move the pen LEFT before drawing it (marks), 0 otherwise. */
  shift: number[];
}

/** Arabic marks (harakat): zero-advance glyphs centred over the letter drawn just before them. */
const isMark = (code: number) => (code >= 0x064b && code <= 0x065f) || code === 0x0670;

/**
 * Codes are CIDs. A real glyph's CID is its glyph id; a character neither subset has gets its own
 * CID past the font's glyphs (one per distinct character), mapped to glyph 0 (.notdef) through a
 * CIDToGIDMap stream. Distinct codes keep the ToUnicode entries distinct, so every missing
 * character still extracts as itself instead of as the first one that was drawn as .notdef.
 */
const gidOf = (font: LoadedFont, cid: number) => (cid < font.advance.length ? cid : 0);
const advanceOf = (font: LoadedFont, cid: number) => font.advance[gidOf(font, cid)] ?? 0;
const segmenter = new Intl.Segmenter("ar", { granularity: "grapheme" });

interface DrawOp {
  x: number;
  y: number;
  size: number;
  runs: Run[];
  gray: number;
}

interface RuleOp {
  y: number;
  x1: number;
  x2: number;
}

export class PdfDocument {
  private readonly pages: { text: DrawOp[]; rules: RuleOp[] }[] = [];
  private readonly used = new Map<LoadedFont, Map<number, number>>(); // CID → code point
  private readonly missing = new Map<LoadedFont, Map<number, number>>(); // code point → extra CID

  constructor(private readonly fonts: ReportFonts) {}

  addPage(): number {
    this.pages.push({ text: [], rules: [] });
    return this.pages.length - 1;
  }

  get pageCount(): number {
    return this.pages.length;
  }

  /** Width of a logical line in points (after shaping), for wrapping and alignment. */
  measure(logical: string, size: number, weight: Weight = "regular"): number {
    return this.widthOf(this.runsOf(visualLine(logical), weight), size);
  }

  /** Draws a logical line right-aligned at `right` (an RTL paragraph line). */
  textRight(
    page: number,
    logical: string,
    right: number,
    y: number,
    size: number,
    weight: Weight = "regular",
    gray = 0,
  ): void {
    const runs = this.runsOf(visualLine(logical), weight);
    const width = this.widthOf(runs, size);
    this.record(runs);
    this.pages[page]!.text.push({ x: right - width, y, size, runs, gray });
  }

  /** Draws a logical line centred on `centre`. */
  textCentre(
    page: number,
    logical: string,
    centre: number,
    y: number,
    size: number,
    weight: Weight = "regular",
    gray = 0,
  ): void {
    const runs = this.runsOf(visualLine(logical), weight);
    const width = this.widthOf(runs, size);
    this.record(runs);
    this.pages[page]!.text.push({ x: centre - width / 2, y, size, runs, gray });
  }

  rule(page: number, y: number, x1: number, x2: number): void {
    this.pages[page]!.rules.push({ y, x1, x2 });
  }

  /**
   * Splits a logical paragraph into lines no wider than `maxWidth`: at word boundaries, and a single
   * word wider than the line is broken at grapheme boundaries (a mark never leaves its letter).
   */
  wrap(logical: string, size: number, maxWidth: number, weight: Weight = "regular"): string[] {
    const fits = (text: string) => this.measure(text, size, weight) <= maxWidth;
    const pieces: string[] = [];
    for (const word of logical.split(/\s+/).filter(Boolean)) {
      if (fits(word)) {
        pieces.push(word);
        continue;
      }
      let part = "";
      for (const { segment } of segmenter.segment(word)) {
        if (part && !fits(part + segment)) {
          pieces.push(part);
          part = segment;
        } else part += segment;
      }
      if (part) pieces.push(part);
    }
    const lines: string[] = [];
    let line = "";
    for (const piece of pieces) {
      const candidate = line ? `${line} ${piece}` : piece;
      if (line && !fits(candidate)) {
        lines.push(line);
        line = piece;
      } else line = candidate;
    }
    if (line) lines.push(line);
    return lines.length > 0 ? lines : [""];
  }

  private fontsFor(weight: Weight): [LoadedFont, LoadedFont] {
    return weight === "bold"
      ? [this.fonts.arabicBold, this.fonts.latinBold]
      : [this.fonts.arabic, this.fonts.latin];
  }

  private runsOf(visual: string, weight: Weight): Run[] {
    const [arabic, latin] = this.fontsFor(weight);
    const runs: Run[] = [];
    for (const ch of visual) {
      const code = ch.codePointAt(0)!;
      // ASCII from the Latin subset (the Arabic subset has only the space); the rest from Arabic.
      let font = code < 0x80 ? latin : arabic;
      let glyph = font.glyphOf.get(code);
      if (glyph === undefined) {
        font = font === latin ? arabic : latin;
        glyph = font.glyphOf.get(code);
      }
      // Not in either subset: drawn as the font's .notdef box rather than dropped, under a CID of
      // its own (see gidOf), so the label is never silently changed, on paper or when extracted.
      if (glyph === undefined) {
        font = code < 0x80 ? latin : arabic;
        let extra = this.missing.get(font);
        if (!extra) this.missing.set(font, (extra = new Map()));
        if (!extra.has(code)) extra.set(code, font.advance.length + extra.size);
        glyph = extra.get(code)!;
      }
      const last = runs[runs.length - 1];
      let shift = 0;
      if (isMark(code) && last && last.font === font && last.glyphs.length > 0) {
        // Centre the mark's outline over the previous glyph (its letter); the pen comes back after.
        const base = last.glyphs[last.glyphs.length - 1]!;
        const [xMin, xMax] = font.extent[gidOf(font, glyph)] ?? [0, 0];
        shift = advanceOf(font, base) / 2 + (xMin + xMax) / 2;
      }
      if (last && last.font === font) {
        last.glyphs.push(glyph);
        last.chars.push(code);
        last.shift.push(shift);
      } else runs.push({ font, glyphs: [glyph], chars: [code], shift: [shift] });
    }
    return runs;
  }

  private widthOf(runs: Run[], size: number): number {
    let units = 0;
    for (const run of runs)
      for (const glyph of run.glyphs) units += advanceOf(run.font, glyph) / run.font.unitsPerEm;
    return units * size;
  }

  private record(runs: Run[]): void {
    for (const run of runs) {
      let map = this.used.get(run.font);
      if (!map) this.used.set(run.font, (map = new Map()));
      run.glyphs.forEach((glyph, i) => {
        if (!map!.has(glyph)) map!.set(glyph, run.chars[i]!);
      });
    }
  }

  /** Serialises the document. Objects are written in order and the xref offsets taken as they go. */
  render(): Buffer {
    const objects: Buffer[] = [];
    const alloc = () => {
      objects.push(Buffer.alloc(0));
      return objects.length;
    };
    const set = (id: number, body: string | Buffer) => {
      objects[id - 1] = typeof body === "string" ? Buffer.from(body, "latin1") : body;
    };
    const stream = (dict: string, data: Buffer) =>
      Buffer.concat([
        Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, "latin1"),
        data,
        Buffer.from("\nendstream", "latin1"),
      ]);

    const catalog = alloc();
    const pagesId = alloc();
    const fontIds = new Map<LoadedFont, { id: number; name: string }>();
    let fontIndex = 0;
    for (const [font, glyphs] of this.used) {
      fontIndex += 1;
      const type0 = alloc();
      const cid = alloc();
      const descriptor = alloc();
      const file = alloc();
      const toUnicode = alloc();
      const extra = this.missing.get(font);
      const gidMap = extra && extra.size > 0 ? alloc() : null;
      const name = `F${fontIndex}`;
      const scale = 1000 / font.unitsPerEm;
      const base = `MasahaReport${fontIndex}`;
      const sorted = [...glyphs.keys()].sort((a, b) => a - b);
      const widths = sorted
        .map((g) => `${g} [${Math.round(advanceOf(font, g) * scale)}]`)
        .join(" ");
      set(
        type0,
        `<< /Type /Font /Subtype /Type0 /BaseFont /${base} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${toUnicode} 0 R >>`,
      );
      set(
        cid,
        `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${base} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /CIDToGIDMap ${gidMap ? `${gidMap} 0 R` : "/Identity"} /DW 500 /W [${widths}] >>`,
      );
      const b = font.bbox.map((v) => Math.round(v * scale)).join(" ");
      set(
        descriptor,
        `<< /Type /FontDescriptor /FontName /${base} /Flags 32 /FontBBox [${b}] /ItalicAngle 0 /Ascent ${Math.round(font.ascent * scale)} /Descent ${Math.round(font.descent * scale)} /CapHeight ${Math.round(font.capHeight * scale)} /StemV 80 /FontFile2 ${file} 0 R >>`,
      );
      set(
        file,
        stream(`/Filter /FlateDecode /Length1 ${font.sfnt.length}`, deflateSync(font.sfnt)),
      );
      const entries = sorted.map((g) => `<${hex4(g)}> <${utf16(glyphs.get(g)!)}>`).join("\n");
      const cmap = [
        "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
        "/CMapName /Adobe-Identity-UCS def /CMapType 2 def",
        "1 begincodespacerange <0000> <FFFF> endcodespacerange",
        // bfchar blocks hold at most 100 entries each
        ...chunk(entries.split("\n"), 100).map(
          (block) => `${block.length} beginbfchar\n${block.join("\n")}\nendbfchar`,
        ),
        "endcmap CMapName currentdict /CMap defineresource pop end end",
      ].join("\n");
      set(toUnicode, stream("", Buffer.from(cmap, "latin1")));
      if (gidMap) {
        // Two bytes per CID: identity for the font's own glyphs, 0 (.notdef) for the extra CIDs.
        const count = font.advance.length + extra!.size;
        const map = Buffer.alloc(count * 2);
        for (let c = 0; c < count; c += 1) map.writeUInt16BE(gidOf(font, c), c * 2);
        set(gidMap, stream("/Filter /FlateDecode", deflateSync(map)));
      }
      fontIds.set(font, { id: type0, name });
    }
    const fontDict = [...fontIds.values()].map((f) => `/${f.name} ${f.id} 0 R`).join(" ");

    const pageIds: number[] = [];
    for (const page of this.pages) {
      const pageId = alloc();
      const contentId = alloc();
      const ops: string[] = [];
      for (const rule of page.rules) {
        ops.push(
          `0.75 G 0.6 w ${num(rule.x1)} ${num(rule.y)} m ${num(rule.x2)} ${num(rule.y)} l S`,
        );
      }
      for (const op of page.text) {
        let x = op.x;
        ops.push(`${op.gray} g`);
        for (const run of op.runs) {
          const f = fontIds.get(run.font)!;
          // TJ: a number moves the pen LEFT by n/1000 em. A mark is moved over its letter, drawn,
          // and the pen is put back, so the rest of the run keeps its advances.
          const scale = 1000 / run.font.unitsPerEm;
          const parts: string[] = [];
          run.glyphs.forEach((glyph, i) => {
            const shift = run.shift[i] ?? 0;
            const advance = advanceOf(run.font, glyph);
            if (shift)
              parts.push(num(shift * scale), `<${hex4(glyph)}>`, num(-(shift - advance) * scale));
            else parts.push(`<${hex4(glyph)}>`);
          });
          ops.push(
            `BT /${f.name} ${num(op.size)} Tf ${num(x)} ${num(op.y)} Td [${parts.join(" ")}] TJ ET`,
          );
          for (const glyph of run.glyphs)
            x += (advanceOf(run.font, glyph) / run.font.unitsPerEm) * op.size;
        }
      }
      set(
        contentId,
        stream("/Filter /FlateDecode", deflateSync(Buffer.from(ops.join("\n"), "latin1"))),
      );
      set(
        pageId,
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << ${fontDict} >> >> /Contents ${contentId} 0 R >>`,
      );
      pageIds.push(pageId);
    }
    set(
      pagesId,
      `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
    );
    set(catalog, `<< /Type /Catalog /Pages ${pagesId} 0 R /Lang (ar) >>`);

    const parts: Buffer[] = [Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1")];
    const offsets: number[] = [];
    let length = parts[0]!.length;
    objects.forEach((body, i) => {
      offsets.push(length);
      const chunkBuf = Buffer.concat([
        Buffer.from(`${i + 1} 0 obj\n`, "latin1"),
        body,
        Buffer.from("\nendobj\n", "latin1"),
      ]);
      parts.push(chunkBuf);
      length += chunkBuf.length;
    });
    const xref = [
      "xref",
      `0 ${objects.length + 1}`,
      "0000000000 65535 f ",
      ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n `),
      "trailer",
      `<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>`,
      "startxref",
      String(length),
      "%%EOF",
    ].join("\n");
    parts.push(Buffer.from(xref + "\n", "latin1"));
    return Buffer.concat(parts);
  }
}

const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");
const num = (n: number) => (Math.round(n * 100) / 100).toString();
function utf16(code: number): string {
  if (code < 0x10000) return hex4(code);
  const v = code - 0x10000;
  return hex4(0xd800 + (v >> 10)) + hex4(0xdc00 + (v & 0x3ff));
}
function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
