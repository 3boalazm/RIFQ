# GPT reviews: PR #23, contract 0.8.0-draft (participant audience, result labels, per-attempt result, D36)

Reviewer: GPT. Author and integrator: Claude Code (contract owner). The server side of both new operations is in this PR as well, so the contract and the implementation merge together. Arena does the web and the MSW mocks in #22 afterwards.

| Round | SHA | Verdict | Findings |
|---|---|---|---|
| 1 | `1c1ef2f` | CHANGES REQUESTED (3 major) | (1) Stage names and the under-18 label were not validated at publish time. (2) A start was not bound to the audience version the participant saw. (3) There was no `Cache-Control: no-store` on participant results, and the proxy's own `cache: no-store` does not set the response header. |
| 2 | `05ab8b5` | CHANGES REQUESTED (3 major) | Closed: the version precondition (409 `AUDIENCE_STALE`, nothing written) and no-store on all nine operations. New: (1) the engine's implicit stage-1 fallback was not validated. (2) Gate codes with surrounding whitespace were offered by the audience but refused by start. (3) An already-published legacy version would break the audience endpoint, and there was no upgrade check. |
| 3 | `9b63155` | CHANGES REQUESTED (2 major) | Closed: the upgrade check, via participants-mode readiness (503 `assessment: incompatible/missing`). New: (1) the reachable stages must come from the compiled branches, because the compiler drops unconditional branches. Names must also be checked with the result's own `resolveWording`. (2) The reserved under-18 code must not be allowed in `ageBands`, in any case. |
| 4 | `c817d281bfa926a7f64400d5196f6856ba15b88a` | **APPROVE** | — |

Final shape:
- `participantServingIssues()` is one check shared by publication and participants-mode `/health/ready`. It covers:
  - gate stems and labels;
  - canonical codes (no surrounding whitespace, no repeats, no reserved under-18 band);
  - the under-18 label;
  - a resolvable name, for every sex, for every stage the compiled engine can emit, including stage 1.
- The start requires `assessmentVersionId`. The per-attempt result is scoped to the owner and follows the live pathway.

D31 16/16 at every round (integration 172 → 176). CI 7/7. Merged → `d0b1b4c`.

Lessons:
- Derive "what the engine can emit" from the compiled form, not from the raw document. The two differ.
- A validation rule needs the same resolver that renders the value. Otherwise an object can pass the check and still render empty.
- Publish-time validation protects only future versions. An already-active version needs a separate upgrade check, and readiness is the gate deploy.sh already waits on.
