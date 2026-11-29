import { readFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";

/**
 * A TrueType font decoded from WOFF 1.0 in-process (zlib only): the sfnt bytes to embed in a PDF,
 * the character → glyph map, advance widths and the metrics a PDF FontDescriptor needs.
 *
 * Only what the report needs is parsed: `cmap` formats 4 and 12, `hmtx`/`hhea`, `head`, `OS/2`.
 */
export interface LoadedFont {
  /** The rebuilt sfnt (TrueType) file, embedded as FontFile2. */
  sfnt: Buffer;
  unitsPerEm: number;
  glyphOf: Map<number, number>;
  /** Advance width per glyph id, in font units. */
  advance: number[];
  /** Horizontal extent [xMin, xMax] per glyph id (from `glyf`), in font units; [0, 0] when empty. */
  extent: [number, number][];
  ascent: number;
  descent: number;
  capHeight: number;
  bbox: [number, number, number, number];
}

interface Table {
  tag: string;
  data: Buffer;
}

export function loadWoff(file: string): LoadedFont {
  const tables = woffTables(readFileSync(file));
  const get = (tag: string): Buffer => {
    const found = tables.find((table) => table.tag === tag);
    if (!found) throw new Error(`font ${path.basename(file)} has no ${tag} table`);
    return found.data;
  };
  const head = get("head");
  const hhea = get("hhea");
  const unitsPerEm = head.readUInt16BE(18);
  const bbox: [number, number, number, number] = [
    head.readInt16BE(36),
    head.readInt16BE(38),
    head.readInt16BE(40),
    head.readInt16BE(42),
  ];
  const ascent = hhea.readInt16BE(4);
  const descent = hhea.readInt16BE(6);
  const numberOfHMetrics = hhea.readUInt16BE(34);
  const numGlyphs = get("maxp").readUInt16BE(4);
  const hmtx = get("hmtx");
  const advance: number[] = [];
  for (let glyph = 0; glyph < numGlyphs; glyph += 1) {
    const index = Math.min(glyph, numberOfHMetrics - 1);
    advance.push(hmtx.readUInt16BE(index * 4));
  }
  // Glyph extents from loca/glyf: marks are centred over their letter with them (no GPOS here).
  const longLoca = head.readInt16BE(50) === 1;
  const loca = get("loca");
  const glyf = get("glyf");
  const extent: [number, number][] = [];
  for (let glyph = 0; glyph < numGlyphs; glyph += 1) {
    const start = longLoca ? loca.readUInt32BE(glyph * 4) : loca.readUInt16BE(glyph * 2) * 2;
    const end = longLoca ? loca.readUInt32BE(glyph * 4 + 4) : loca.readUInt16BE(glyph * 2 + 2) * 2;
    extent.push(end > start ? [glyf.readInt16BE(start + 2), glyf.readInt16BE(start + 6)] : [0, 0]);
  }
  const os2 = tables.find((table) => table.tag === "OS/2")?.data;
  const capHeight = os2 && os2.length >= 90 ? os2.readInt16BE(88) : Math.round(ascent * 0.7);
  return {
    sfnt: buildSfnt(tables),
    unitsPerEm,
    glyphOf: parseCmap(get("cmap")),
    advance,
    extent,
    ascent,
    descent,
    capHeight,
    bbox,
  };
}

/** WOFF 1.0: a header, a table directory, and each table zlib-compressed unless that saves nothing. */
function woffTables(buf: Buffer): Table[] {
  if (buf.toString("latin1", 0, 4) !== "wOFF") throw new Error("not a WOFF 1.0 file");
  const count = buf.readUInt16BE(12);
  const tables: Table[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = 44 + i * 20;
    const tag = buf.toString("latin1", at, at + 4);
    const offset = buf.readUInt32BE(at + 4);
    const compressed = buf.readUInt32BE(at + 8);
    const original = buf.readUInt32BE(at + 12);
    const raw = buf.subarray(offset, offset + compressed);
    const data = compressed === original ? Buffer.from(raw) : inflateSync(raw);
    if (data.length !== original) throw new Error(`WOFF table ${tag}: length mismatch`);
    tables.push({ tag, data });
  }
  return tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
}

/** An sfnt file from its tables (TrueType outlines: version 0x00010000). */
function buildSfnt(tables: Table[]): Buffer {
  const count = tables.length;
  const power = 2 ** Math.floor(Math.log2(count));
  const header = Buffer.alloc(12 + count * 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(count, 4);
  header.writeUInt16BE(power * 16, 6);
  header.writeUInt16BE(Math.log2(power), 8);
  header.writeUInt16BE(count * 16 - power * 16, 10);
  const bodies: Buffer[] = [];
  let offset = header.length;
  tables.forEach((table, i) => {
    const padded = Buffer.alloc(Math.ceil(table.data.length / 4) * 4);
    table.data.copy(padded);
    const at = 12 + i * 16;
    header.write(table.tag, at, 4, "latin1");
    header.writeUInt32BE(checksum(padded), at + 4);
    header.writeUInt32BE(offset, at + 8);
    header.writeUInt32BE(table.data.length, at + 12);
    bodies.push(padded);
    offset += padded.length;
  });
  return Buffer.concat([header, ...bodies]);
}

function checksum(data: Buffer): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum = (sum + data.readUInt32BE(i)) >>> 0;
  return sum;
}

function parseCmap(cmap: Buffer): Map<number, number> {
  const map = new Map<number, number>();
  const subtables = cmap.readUInt16BE(2);
  for (let i = 0; i < subtables; i += 1) {
    const offset = cmap.readUInt32BE(8 + i * 8);
    const format = cmap.readUInt16BE(offset);
    if (format === 4) {
      const segX2 = cmap.readUInt16BE(offset + 6);
      const ends = offset + 14;
      const starts = ends + segX2 + 2;
      const deltas = starts + segX2;
      const ranges = deltas + segX2;
      for (let s = 0; s < segX2 / 2; s += 1) {
        const end = cmap.readUInt16BE(ends + s * 2);
        const start = cmap.readUInt16BE(starts + s * 2);
        const delta = cmap.readInt16BE(deltas + s * 2);
        const rangeOffset = cmap.readUInt16BE(ranges + s * 2);
        for (let code = start; code <= end && code !== 0xffff; code += 1) {
          let glyph: number;
          if (rangeOffset === 0) glyph = (code + delta) & 0xffff;
          else {
            glyph = cmap.readUInt16BE(ranges + s * 2 + rangeOffset + (code - start) * 2);
            if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
          }
          if (glyph !== 0 && !map.has(code)) map.set(code, glyph);
        }
      }
    } else if (format === 12) {
      const groups = cmap.readUInt32BE(offset + 12);
      for (let g = 0; g < groups; g += 1) {
        const start = cmap.readUInt32BE(offset + 16 + g * 12);
        const end = cmap.readUInt32BE(offset + 20 + g * 12);
        const first = cmap.readUInt32BE(offset + 24 + g * 12);
        for (let code = start; code <= end; code += 1)
          if (!map.has(code)) map.set(code, first + code - start);
      }
    }
  }
  return map;
}

/** The report's fonts, read once from `apps/api/assets/fonts` (shipped in the image). */
export interface ReportFonts {
  arabic: LoadedFont;
  arabicBold: LoadedFont;
  latin: LoadedFont;
  latinBold: LoadedFont;
}

let cached: ReportFonts | null = null;

export function reportFonts(): ReportFonts {
  if (cached) return cached;
  // dist/report/pdf → ../../../assets and src/report/pdf → ../../../assets: both are apps/api/assets.
  const dir = process.env.REPORT_FONT_DIR ?? path.resolve(__dirname, "../../../assets/fonts");
  const file = (name: string) => path.join(dir, `ibm-plex-sans-arabic-${name}-normal.woff`);
  cached = {
    arabic: loadWoff(file("arabic-400")),
    arabicBold: loadWoff(file("arabic-600")),
    latin: loadWoff(file("latin-400")),
    latinBold: loadWoff(file("latin-600")),
  };
  return cached;
}
