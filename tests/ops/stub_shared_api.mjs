// A stand-in for the API's shared report reads, for tests/ops/test_shared_early_refusal.sh.
// Usage: node stub_shared_api.mjs <port> <mode>
//   early        404 SHARE_NOT_AVAILABLE to the first 3 reads (after their body), then
//                429 RATE_LIMITED at once, from the headers alone (apps/api/src/report/shared-report.ts
//                for a spent address)
//   buffered     the same answers, but only after the whole body arrived (the bug the check catches)
//   surface-off  403 PARTICIPANT_SURFACE_DISABLED at once (the review build)
//   edge-403     a plain 403 page at once, as an Access List / WAF would send: not the API's answer
// Every request it receives is printed as "hit <path>", so a test can prove a request never got here.
import { createServer } from "node:http";

const [portArg, mode] = process.argv.slice(2);
let reads = 0;
const problem = (res, status, code) => {
  const body = JSON.stringify({ type: "about:blank", status, code });
  res.writeHead(status, {
    "content-type": "application/problem+json",
    "content-length": Buffer.byteLength(body),
    ...(status === 429 ? { "retry-after": "600" } : {}),
  });
  res.end(body);
};
createServer((req, res) => {
  console.log(`hit ${req.url}`);
  req.on("error", () => {});
  if (mode === "surface-off") return problem(res, 403, "PARTICIPANT_SURFACE_DISABLED");
  if (mode === "edge-403") {
    res.writeHead(403, { "content-type": "text/html", "content-length": 9 });
    return res.end("Forbidden");
  }
  reads += 1;
  const refuse = reads > 3;
  const answer = () =>
    refuse ? problem(res, 429, "RATE_LIMITED") : problem(res, 404, "SHARE_NOT_AVAILABLE");
  if (refuse && mode === "early") return answer();
  req.resume();
  req.on("end", answer);
}).listen(Number(portArg), "0.0.0.0");
