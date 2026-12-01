import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The CSP forbids inline style attributes (`style-src-attr 'none'`, ARENA-012b). Two things put one
 * in server-rendered HTML without anyone typing it: a JSX `style={…}` prop, and `next/image` (its
 * `fill` mode positions the image with an inline style, so in a real build the image stays static
 * and stops filling its box). Mock builds do not show either, so this guard reads the sources.
 */
const SRC = path.join(__dirname, "..", "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "__tests__" ? [] : sources(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

describe("no inline style attribute reaches the page", () => {
  const files = sources(SRC).map((file) => ({ file, text: readFileSync(file, "utf8") }));

  it("has sources to read", () => {
    expect(files.length).toBeGreaterThan(40);
  });

  it("imports no next/image", () => {
    const offenders = files.filter(({ text }) => /from "next\/image"/.test(text));
    expect(offenders.map(({ file }) => path.relative(SRC, file))).toEqual([]);
  });

  it("writes no JSX style prop", () => {
    const offenders = files.filter(({ text }) => /\sstyle=\{/.test(text));
    expect(offenders.map(({ file }) => path.relative(SRC, file))).toEqual([]);
  });
});
