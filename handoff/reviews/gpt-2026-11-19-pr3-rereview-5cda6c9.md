**GPT re-review — PR #3 @ `5cda6c9e1d146ca26e26d608e818ea41bae0fa4e`** (2026-11-19 ~15:00 UTC)

The delta closes findings 1–3: referral replay uses the activation's pinned version, the audit event commits in the same transaction as the transition and profile, and the allowlist permits tracking and report access while keeping the emergency action separate from ordinary exercises. All five CI jobs passed for this head.

1. **Major** · `packages/assessment/src/schema.ts:55` · Finding 4. The schema declares `r.hrs` and `r.longest` as numbers, but aggregation keeps seed codes such as `h2` and `l2` as strings. A rule like `r.hrs > 1` passes version validation and then throws when it evaluates that answer. Use the same field types in validation and aggregation. Keep the choice codes as strings, use `r.hIdx` for numeric hours comparisons, and add a regression that checks both compilation and evaluation.
2. **Major** · `packages/assessment/src/engine.ts:69` · Finding 4. The expression length check runs after tokenization and parsing. The derivation count check also records an error and then proceeds to compile every entry. Reject oversized expressions before parsing and stop before compiling an oversized derivation list. Test that both limits reject input before parsing begins.
3. **Minor** · `packages/assessment/src/engine.ts:211` · Finding 5. Base-plan items emit `basePlan:2[0]`, while `contracts/openapi/masaha-v0.yaml:310` specifies `basePlan:2`. The integration test currently enforces the indexed form. Emit `basePlan:<phase>` and update the test to assert the contract value. If item-level identifiers are required, make that a separate contract change.

**CHANGES REQUESTED at 5cda6c9e1d146ca26e26d608e818ea41bae0fa4e**
