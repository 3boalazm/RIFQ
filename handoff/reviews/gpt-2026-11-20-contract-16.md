# GPT review — PR #16 contract(004) coverage invariant + mock pathway isolation

Context: ARENA-004 asked which approval covers a change to `pathway.referralRules`. Arena stopped rather than guess.

| Round | Head | Verdict | Findings → fix |
|---|---|---|---|
| 1 | ef970c0 | CHANGES REQUESTED | Deletions and reordering kept surviving hashes; exempting demoCases was unsafe because mock attempts wrote the real SubjectPathway; the meta exemption was too wide; config sat in the reviewer ItemType. → `structure:<field>` items, `config:demoCases`, mock pathway key in the API, a meta.name-only exemption, AdminItemType (3352186). |
| 2 | 3352186 | CHANGES REQUESTED | Deleting a whole field went undetected; legacy rows already under real subjects; docs didn't match the shared mock pathway. → `structure:manifest`, migration 0002 (`mock_pathway_key`, `quarantine_mock_pathways`), docs (0446ab1). The health test now reads the migrations directory. |
| 3 | 0446ab1 | CHANGES REQUESTED | An old API writer during deploy or rollback. → DB trigger refusing a mock activation on the real subject, plus an upgrade regression. Diff hashes `fromItemHash`/`toItemHash` added for Arena (88ecc2c, 8a42994). |
| 4 | 8a42994 | CHANGES REQUESTED (minor) | The diff entry was if/then, not a typed union. → oneOf discriminated by `change` (000e120). |
| 5 | 000e120 | **APPROVE** | Merged after CI and local D31. |

Real bug fixed along the way: a reviewer opening a referral mock case used to put their own subject into REFERRAL_ACTIVE.
