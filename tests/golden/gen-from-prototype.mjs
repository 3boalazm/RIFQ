// Regenerates tests/golden/assessment-v0.golden.json by running prototype v3 score() in jsdom.
// Usage (from repo root): pnpm dlx -p jsdom@25 node tests/golden/gen-from-prototype.mjs  — or npm i jsdom@25 then
//   node tests/golden/gen-from-prototype.mjs artifacts/prototype-v3/index.html data/assessment-v0.json tests/golden/assessment-v0.golden.json
// The script instruments an in-memory copy of the prototype (exposes window.__lc); the artifact file is never modified.
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
const [,, htmlPath = "artifacts/prototype-v3/index.html", jsonPath = "data/assessment-v0.json", outPath = "tests/golden/assessment-v0.golden.json"] = process.argv;
const raw = fs.readFileSync(htmlPath, "utf8");
if (raw.split("function renderHome(){").length !== 2) throw new Error("prototype layout changed: cannot instrument");
const html = raw.replace("function renderHome(){", "window.__lc=function(c){loadCase(c);return R;};\nfunction renderHome(){");
const data = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
const vc = new VirtualConsole();
const dom = new JSDOM(html, { runScripts: "dangerously", url: "https://local.test/", virtualConsole: vc, pretendToBeVisual: true });
const w = dom.window;
await new Promise(r => setTimeout(r, 300));
const out = { source: "artifacts/prototype-v3/index.html", assessmentVersion: data.meta.name, generatedBy: "tests/golden/gen-from-prototype.mjs (jsdom run of prototype v3 score(); self-instrumenting)", note: "Reference outputs from the prototype. Clinical content experimental. The engine must reproduce these exactly for assessment-v0.", cases: [] };
const cases = w.eval("typeof CASES!=='undefined'?CASES:null") || data.demoCases;
data.demoCases.forEach((c, i) => {
  const r = w.__lc(JSON.parse(JSON.stringify(c)));
  out.cases.push({ index: i, label: c.n, input: c,
    expected: { total: r.total, impTotal: r.impTotal, by: r.by, imp: r.imp, icdN: r.icdN, mi: r.mi, esc: r.esc, ladder: r.ladder,
      session: r.session, paid: r.paid, impaired: r.impaired, moralOnly: r.moralOnly, icd: r.icd, dys: r.dys, path: r.path,
      stage: r.stage, top: r.top && r.top.k, harm: r.harm, minors: r.minors, harmOther: r.harmOther,
      rules: r.rules.map(x => x.id) } });
});
fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
console.log(out.cases.map(c => `${c.index}: stage ${c.expected.stage} total ${c.expected.total} path ${c.expected.path} rules ${c.expected.rules.join(",")}`).join("\n"));
