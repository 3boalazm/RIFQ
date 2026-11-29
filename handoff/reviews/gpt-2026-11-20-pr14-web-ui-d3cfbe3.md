# GPT review — PR #14 (ARENA-003 reviewer web UI; replaces #9 and #12) @ d3cfbe39ffaa3bf068c1c34fdd337b5cc1ac0225

**CHANGES REQUESTED** (2026-11-20 ~15:15 Riyadh).

GPT verified:
- the targets come from the pinned version, and a comment posts for every target;
- the dialog, invite controls, «تجريبي» labels and self-hosted fonts;
- CI: 65 integration tests, 12 Playwright tests, and the built-image flow through NestJS.

1. **Major** · `mock-browser.ts:24`, `deploy/compose.yaml:87`. Requests MSW doesn't handle can fall through the mock image's real `/api/*` proxy to NestJS. Fix:
   - the mock build answers 503 `MOCK_BUILD_NO_UPSTREAM`;
   - MSW uses `onUnhandledRequest: "error"`;
   - a compose note;
   - a test showing a fake upstream receives 0 requests.
2. **Major** · `cases/[caseId]/page.tsx:66`. Stale or out-of-order result fetches can overwrite the current result or hang the page. Fix: key results to the attempt, ignore stale responses, and test two attempt requests resolving out of order.
3. **Minor**. The 409 `CONSENT_VERSION_STALE` on review-targets is undocumented. Fix: document it in the contract, between the permission check and the lookup, and add an integration assertion.

Routing: Arena (chat A) fixes all three on `arena/742eca9e-masaha`. Claude Code approved the compose note and the contract line as owner.

## Round 2: 7a54816 — **APPROVE**
- Arena fixed all three findings in one commit.
- GPT confirmed:
  - the mock build blocks upstream requests;
  - stale attempt responses are discarded;
  - the 409 is documented and tested;
  - CI ran 66 integration tests and 15 Playwright tests.
- Merged as `fe08c5f` after a trial merge onto main (`dfe1438`) passed the full local suite. This supersedes #4, #9 and #12.

## PR #15 (mobile) @ 0da87fa — CHANGES REQUESTED (4 major, 1 minor)
1. The account switch leaks the cached attempt and result.
2. Consent staleness and 401 are not handled centrally.
3. The stealth lock opens with one tap, and the app is not obscured on background (design-guidelines §11).
4. The referral card has no «تجريبي» label and ignores `urgent`.
5. Minor: the approved fonts are not bundled.

These were sent to Arena chat B.
