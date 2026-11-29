# GPT review — PR #13 contract(003) attempt-scoped review targets

Context: PR #9 finding 2 (comment controls for items, thresholds and stages). Arena stopped rather than widen permissions. Claude Code, as contract owner, added `GET /attempts/{attemptId}/review-targets`.

| Round | Head | Verdict | Findings → fix |
|---|---|---|---|
| 1 | e30d499 | CHANGES REQUESTED | Major: key, type and group could mismatch, and items lacked text. Minor: the 401/403/404 order was unclear. Minor: approvalStatus could disclose approval state. → Four tied variants, an explicit order, and a const `experimental` (44f258e). |
| 2 | 44f258e | CHANGES REQUESTED | Major: the generated types made the discriminants optional. Minor: the rule id pattern was too narrow. → Discriminants required in every variant, plus a compile-time test (09129b7). |
| 3 | 09129b7 | CHANGES REQUESTED | Minor: the suffix was still too narrow (rule:R.12). → Prefix plus a non-empty suffix for all four (95eb9c9). |
| 4 | 95eb9c9 | **APPROVE** | Merged after CI and local D31. |
