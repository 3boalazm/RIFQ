/**
 * Arabic shaping and right-to-left line ordering for the report PDF, without a layout engine.
 *
 * Shaping maps each letter to its Unicode Presentation Forms-B code point (isolated / final /
 * initial / medial) from its neighbours' joining types, and joins lam + alef into the mandatory
 * ligature. Marks are kept verbatim (labels come from the pinned versions and are printed as they
 * are); they are transparent for joining and stay after their base letter. Ordering: a line is a
 * right-to-left paragraph; runs of digits and Latin keep left-to-right order inside it, everything
 * else is reversed cluster by cluster, and paired brackets are mirrored.
 */

// [isolated, final, initial, medial]; two entries = right-joining only (no initial/medial).
const FORMS: Record<number, number[]> = {
  0x0621: [0xfe80],
  0x0622: [0xfe81, 0xfe82],
  0x0623: [0xfe83, 0xfe84],
  0x0624: [0xfe85, 0xfe86],
  0x0625: [0xfe87, 0xfe88],
  0x0626: [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c],
  0x0627: [0xfe8d, 0xfe8e],
  0x0628: [0xfe8f, 0xfe90, 0xfe91, 0xfe92],
  0x0629: [0xfe93, 0xfe94],
  0x062a: [0xfe95, 0xfe96, 0xfe97, 0xfe98],
  0x062b: [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c],
  0x062c: [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0],
  0x062d: [0xfea1, 0xfea2, 0xfea3, 0xfea4],
  0x062e: [0xfea5, 0xfea6, 0xfea7, 0xfea8],
  0x062f: [0xfea9, 0xfeaa],
  0x0630: [0xfeab, 0xfeac],
  0x0631: [0xfead, 0xfeae],
  0x0632: [0xfeaf, 0xfeb0],
  0x0633: [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4],
  0x0634: [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8],
  0x0635: [0xfeb9, 0xfeba, 0xfebb, 0xfebc],
  0x0636: [0xfebd, 0xfebe, 0xfebf, 0xfec0],
  0x0637: [0xfec1, 0xfec2, 0xfec3, 0xfec4],
  0x0638: [0xfec5, 0xfec6, 0xfec7, 0xfec8],
  0x0639: [0xfec9, 0xfeca, 0xfecb, 0xfecc],
  0x063a: [0xfecd, 0xfece, 0xfecf, 0xfed0],
  0x0641: [0xfed1, 0xfed2, 0xfed3, 0xfed4],
  0x0642: [0xfed5, 0xfed6, 0xfed7, 0xfed8],
  0x0643: [0xfed9, 0xfeda, 0xfedb, 0xfedc],
  0x0644: [0xfedd, 0xfede, 0xfedf, 0xfee0],
  0x0645: [0xfee1, 0xfee2, 0xfee3, 0xfee4],
  0x0646: [0xfee5, 0xfee6, 0xfee7, 0xfee8],
  0x0647: [0xfee9, 0xfeea, 0xfeeb, 0xfeec],
  0x0648: [0xfeed, 0xfeee],
  0x0649: [0xfeef, 0xfef0],
  0x064a: [0xfef1, 0xfef2, 0xfef3, 0xfef4],
};

// lam + alef variant → [isolated ligature, final ligature]
const LAM_ALEF: Record<number, [number, number]> = {
  0x0622: [0xfef5, 0xfef6],
  0x0623: [0xfef7, 0xfef8],
  0x0625: [0xfef9, 0xfefa],
  0x0627: [0xfefb, 0xfefc],
};

const TATWEEL = 0x0640;
const isMark = (c: number) => (c >= 0x064b && c <= 0x065f) || c === 0x0670;
const dual = (c: number) => c === TATWEEL || (FORMS[c]?.length ?? 0) === 4;
const joining = (c: number) => c === TATWEEL || (FORMS[c]?.length ?? 0) >= 2;

/**
 * Logical text → logical text in presentation forms (still logical order). Marks (harakat) are kept
 * verbatim right after their base letter and are transparent for joining, so a vocalized label is
 * drawn with its marks and still joins correctly.
 */
export function shapeArabic(text: string): string {
  const chars = [...text].map((ch) => ch.codePointAt(0)!);
  // The base letters (non-marks) with the marks that follow each one.
  const bases: { code: number; marks: number[] }[] = [];
  const leading: number[] = [];
  for (const c of chars) {
    if (isMark(c)) {
      if (bases.length > 0) bases[bases.length - 1]!.marks.push(c);
      else leading.push(c);
    } else bases.push({ code: c, marks: [] });
  }
  const out: number[] = [...leading];
  for (let i = 0; i < bases.length; i += 1) {
    const { code: c, marks } = bases[i]!;
    const prev = i > 0 ? bases[i - 1]!.code : undefined;
    const next = i + 1 < bases.length ? bases[i + 1]!.code : undefined;
    const joinsPrev = prev !== undefined && dual(prev) && joining(c);
    if (c === 0x0644 && next !== undefined && LAM_ALEF[next]) {
      out.push(LAM_ALEF[next]![joinsPrev ? 1 : 0], ...marks, ...bases[i + 1]!.marks);
      i += 1;
      continue;
    }
    const forms = FORMS[c];
    if (!forms) {
      out.push(c, ...marks);
      continue;
    }
    const joinsNext = dual(c) && next !== undefined && joining(next);
    let form: number;
    if (joinsPrev && joinsNext) form = forms[3]!;
    else if (joinsPrev) form = forms[1] ?? forms[0]!;
    else if (joinsNext) form = forms[2]!;
    else form = forms[0]!;
    out.push(form, ...marks);
  }
  return String.fromCodePoint(...out);
}

/** Characters kept left-to-right inside a right-to-left line: digits, Latin and their glue. */
const LTR_RUN = /[0-9٠-٩A-Za-z][0-9٠-٩A-Za-z.,:/%+\-_]*[0-9٠-٩A-Za-z%]|[0-9٠-٩A-Za-z]/gu;
const MIRROR: Record<string, string> = {
  "(": ")",
  ")": "(",
  "[": "]",
  "]": "[",
  "«": "»",
  "»": "«",
};

/** One shaped logical line → the visual order to draw left to right in a right-to-left paragraph. */
export function visualLine(logical: string): string {
  const shaped = shapeArabic(logical);
  const segments: { text: string; ltr: boolean }[] = [];
  let last = 0;
  for (const match of shaped.matchAll(LTR_RUN)) {
    if (match.index! > last) segments.push({ text: shaped.slice(last, match.index), ltr: false });
    segments.push({ text: match[0], ltr: true });
    last = match.index! + match[0].length;
  }
  if (last < shaped.length) segments.push({ text: shaped.slice(last), ltr: false });
  return segments
    .reverse()
    .map((segment) => (segment.ltr ? segment.text : reverseClusters(segment.text)))
    .join("");
}

/**
 * Reverses a right-to-left run for left-to-right drawing, cluster by cluster: a base letter keeps
 * its marks AFTER it, so a zero-advance mark is drawn over its own letter, not the next one.
 */
function reverseClusters(text: string): string {
  const clusters: string[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (isMark(code) && clusters.length > 0) clusters[clusters.length - 1] += ch;
    else clusters.push(MIRROR[ch] ?? ch);
  }
  return clusters.reverse().join("");
}

const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

/** Western digits → Arabic-Indic digits (the web shows numbers the same way). */
export function arabicDigits(text: string | number): string {
  return String(text).replace(/[0-9]/g, (d) => ARABIC_DIGITS[Number(d)]!);
}
