# GPT review — ARENA-MASTER and repo at d6a6a6d (2026-11-19 10:18, ChatGPT project «برنامج مهم», chat «مراجعة وتقييم المشروع»)

Verdict: **CHANGES REQUESTED** on the full execution brief at `d6a6a6d`. Arena may start 000 locally provided it includes the CI fix. Before 001: pin the permissions/invites contract. Before 002: settle the versions and referral contract. GPT confirmed it opened the private repo and that `main` pointed at the same commit. It re-ran `score()` from the prototype source: all four golden cases matched every recorded field, and rule expressions and printed conditions matched the prototype; with extra cases it fired 21 of 21 rules.

| # | Severity | Area | Finding (summary) |
| --- | --- | --- | --- |
| 1 | blocker (before 001) | contract — invites, results, comments | Define who may grant each role; explicit delegation path for clinical approval; bind invite acceptance to invited email; consume token atomically once; document read/write scope of results and comments; test with different reviewers |
| 2 | blocker (before 002) | data-model §5, ARENA-MASTER §002/§005 | Referral lock at subjectId across attempts and plans; result + transition in one transaction; list allowed operations; withhold self-guided recommendations from participant response; reviewer may see raw matches on mock cases; test new attempt, old plan, concurrent requests; add referralRules to versioned data |
| 3 | blocker (for 000) | ci.yml app job | package.json triggers Prisma steps in 000 while first schema is in 001; drift check uses same DB as shadow. Separate app checks from migrations readiness; separate shadow DB |
| 4 | major | data-model §3–4, §004 | One active version per environment; bind ContentApproval to content hash; re-approval after edit; document the review-build publish exception |
| 5 | major | ARENA-003, consultant register | «العلاج» also in R06/R07/R09/R16/R18; display rule; referral alert should replace the self-guided plan, not just disable it visually |
| 6 | major (before 012) | compose migrate/api, release.yml | Separate runtime and migrator DB connections/privileges; deploy and roll back by approved digests |
| 7 | minor | ARENA-001, AT-01 | Stale references to Claude Code doing 000 and to Lovable; stacked PR review flow |
| 8 | major | seed thresholds/basePlan, R06/R15/R19 | Stage 2 + moral path case; R15 hidden !moralOnly; basePlan added for any stage>1 incl. moral; R15+R19 co-fire; separate raw matchedRules from effective plan; consultant to settle priorities |
| 9 | major | seed R01–R05 | R02+R15 and R05+R15 co-fire; R01 implies R03 (ladder 5); referral must win in response; R02 description vs `minors` scope |
| 10 | major (before 002) | seed thresholds, R08/R16 | Text thresholds use names differing from engine (impactTotal/icdClear/moral vs impTotal/icdN/mi); make stage-3-first explicit; R08 tie order; numeric keys; boundary tests 49/50, 75/76; golden generator path returned 404 |

E (design): GPT confirmed its latest `visual-design-system.html` (Tajawal + Noto Naskh Arabic, green palette). **Superseded by the owner's decision D30** — original guidelines in `docs/design/`.

Resolution of each item: `handoff/arena/ARENA-MASTER.md` §8 (revision 2).
