# GPT review: PR #20, contract 0.7.0-draft (participant privacy notice, D35)

Reviewer: GPT. Author and integrator: Claude Code (contract owner).

| Round | SHA | Verdict | Findings |
|---|---|---|---|
| 1 | `426eb6c` | CHANGES REQUESTED (3 major, 1 minor) | (1) The generated TS for the 409 variants was wrong: `CodedProblem` → `Record<string, never>`, and the codes were optional. (2) Staff accounts could call participant operations and be challenged for a notice they cannot fetch. (3) Save and submit returned a code-less 409 for a closed, non-submitted attempt. (4) The notice promised an alert screen that is not built (005b). |
| 2 | `03deffdf39f9d9e055664b9d57797c126446a279` | **APPROVE** | Each variant now has a required literal `code`, with compile-time tests for valid bodies, missing and foreign codes, and narrowing. 403 `PARTICIPANT_ONLY` comes before the consent check. `ATTEMPT_CLOSED` covers abandoned attempts, and a repeat submit stays an idempotent 200. The notice describes the referral guidance that is returned today. |

Local D31 16/16, CI 7/7, contracts 80/80. Merged → `74c1008`.
Server enforcement and integration tests are in ARENA-005a2 (`handoff/arena/ARENA-005a2-wording-and-privacy.md`).
