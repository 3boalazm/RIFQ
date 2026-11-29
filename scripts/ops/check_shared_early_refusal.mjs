#!/usr/bin/env node
// Checks that the API itself refuses a shared report read while the request body is still open,
// end to end through whatever sits in front of it (the built web image, or the public ingress).
//
// Usage: node scripts/ops/check_shared_early_refusal.mjs <base-url> --expect 429|403
//   base-url     e.g. https://masaha.example (the public host) or http://127.0.0.1:3302
//   --expect 403 the review build (participant surface off): the API's PARTICIPANT_SURFACE_DISABLED
//   --expect 429 the participant build: the API's RATE_LIMITED once this caller's address quota
//                is spent (30 reads per 10 minutes; only the CALLER'S OWN quota, no grant touched)
//
// For BOTH routes (/api/shared/report and /api/shared/report/pdf) it opens a raw connection,
// sends the headers and only half of the declared body, and requires — within 8 s and while the
// body is still open — the expected status AND an application/problem+json body carrying the
// API's problem code. Anything else fails: silence (something buffers the body), another status,
// or a 403/429 that is not the API's (an edge Access List, a WAF, a proxy page).
// Writes nothing anywhere. Exit 0 = pass, 1 = fail, 2 = usage.
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";

const ROUTES = ["/api/shared/report", "/api/shared/report/pdf"];
const CODES = { 403: "PARTICIPANT_SURFACE_DISABLED", 404: "SHARE_NOT_AVAILABLE", 429: "RATE_LIMITED" };

const args = process.argv.slice(2);
const baseArg = args.find((a) => !a.startsWith("--"));
const expect = Number(args[args.indexOf("--expect") + 1]);
if (!baseArg || !args.includes("--expect") || (expect !== 403 && expect !== 429)) {
  console.error("usage: check_shared_early_refusal.mjs <base-url> --expect 429|403");
  process.exit(2);
}
const base = new URL(baseArg);
const secure = base.protocol === "https:";
const port = Number(base.port || (secure ? 443 : 80));
const dead = JSON.stringify({ token: "A".repeat(43) });
const log = (line) => console.error(`check_shared_early_refusal: ${line}`);
const fail = (line) => {
  log(`FAIL: ${line}`);
  process.exit(1);
};

/** The API's problem code, or null when the answer is not the API's problem document. */
function problemCode(headers, body) {
  if (!String(headers["content-type"] ?? "").startsWith("application/problem+json")) return null;
  try {
    const code = JSON.parse(body).code;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

function post(path) {
  return new Promise((resolve, reject) => {
    const req = (secure ? httpsRequest : httpRequest)(
      {
        host: base.hostname,
        port,
        path,
        method: "POST",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(dead) },
        servername: base.hostname,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, code: problemCode(res.headers, body) }));
      },
    );
    req.setTimeout(15_000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(dead);
  });
}

/** Headers + half the body; resolves with the full answer if it arrives while the body is open. */
function heldBody(path) {
  return new Promise((resolve) => {
    const socket = secure
      ? tlsConnect({ host: base.hostname, port, servername: base.hostname })
      : netConnect(port, base.hostname);
    let raw = Buffer.alloc(0);
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(
      () => done({ ok: false, why: `${path}: no answer within 8 s while the body was open` }),
      8_000,
    );
    socket.on(secure ? "secureConnect" : "connect", () => {
      socket.write(
        [
          `POST ${path} HTTP/1.1`,
          `Host: ${base.host}`,
          "Content-Type: application/json",
          "Content-Length: 4096",
          "",
          '{"token":"',
        ].join("\r\n"),
      );
    });
    socket.on("data", (chunk) => {
      raw = Buffer.concat([raw, chunk]);
      const end = raw.indexOf("\r\n\r\n");
      if (end < 0) return;
      const head = raw.subarray(0, end).toString("latin1").split("\r\n");
      const status = Number(head[0].split(" ")[1]);
      const headers = {};
      for (const line of head.slice(1)) {
        const at = line.indexOf(":");
        headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
      }
      const length = Number(headers["content-length"] ?? NaN);
      const body = raw.subarray(end + 4);
      if (Number.isFinite(length) && body.length < length) return; // wait for the whole body
      const code = problemCode(headers, body.subarray(0, length || body.length).toString("utf8"));
      if (status === expect && code === CODES[expect]) {
        done({ ok: true, why: `${path}: ${head[0]} ${code}, answered while the body was open` });
      } else {
        done({
          ok: false,
          why: `${path}: ${head[0]} with problem code ${code ?? "(none — not the API's answer)"}, expected ${expect} ${CODES[expect]}`,
        });
      }
    });
    socket.on("error", (error) => done({ ok: false, why: `${path}: connection error: ${error.message}` }));
    socket.on("close", () => done({ ok: false, why: `${path}: closed without an answer` }));
  });
}

// 1. Reach the expected refusal with complete requests (the API's own answers all the way).
if (expect === 429) {
  let limited = false;
  for (let attempt = 1; attempt <= 40 && !limited; attempt += 1) {
    const { status, code } = await post(ROUTES[0]).catch((error) => fail(`request failed: ${error.message}`));
    if (status === 429 && code === CODES[429]) limited = true;
    else if (!(status === 404 && code === CODES[404]))
      fail(`a dead token got ${status} ${code ?? "(not the API's problem document)"}, expected 404 ${CODES[404]}`);
  }
  if (!limited) fail("no 429 RATE_LIMITED after 40 reads (is the address limit on?)");
} else {
  const { status, code } = await post(ROUTES[0]).catch((error) => fail(`request failed: ${error.message}`));
  if (!(status === 403 && code === CODES[403]))
    fail(`got ${status} ${code ?? "(not the API's problem document)"}, expected 403 ${CODES[403]}`);
}

// 2. Both routes, body held open.
let ok = true;
for (const route of ROUTES) {
  const result = await heldBody(route);
  log(`${result.ok ? "ok" : "FAIL"}: ${result.why}`);
  ok &&= result.ok;
}
log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
