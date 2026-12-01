# Expo reviewer app (ARENA-011)

Arabic RTL review build for mock cases. It uses the shared contract client against the API; it does not calculate results or create local comments. The API pins the attempt and derives the version of each comment.

## Local verification

From the workspace root, install with `pnpm install --frozen-lockfile`, then run:

```bash
pnpm --filter mobile... build # exports iOS and Android JS bundles; no signing or upload
pnpm --filter mobile test     # strict contract typecheck, then Jest/RNTL
```

For a native development session, set `EXPO_PUBLIC_API_URL` to the test API's device-reachable base URL (including `/api`) and run `pnpm --filter mobile dev`. The setting is public, not a credential; do not put tokens in it. Use only synthetic reviewer accounts and the API's mock cases. Open **Accept invite** and enter the token from the synthetic invitation URL, or open the app using its `masaha` scheme with the `/invite?token=…` route.

The local app lock uses a session-only PIN: mandatory for a reviewer, optional for a participant (set it from Settings; the lock applies once it is set, D62). Signing out revokes the API session. Settings switches among the light, dark and OLED token palettes for the current run.

## Participant flow

When the build sets `EXPO_PUBLIC_PARTICIPANT_SURFACE=on` (off by default, like the web's `NEXT_PUBLIC_PARTICIPANT_SURFACE`; D62), the login screen has a second way in, «ابدأ التجربة», which opens a guest participant session (`POST /auth/participant/guest`). Participant accounts (no staff role) live in the `(participant)` route group under `/participant/*`; staff accounts live in `(app)`. Each group's layout sends the other kind of account away before any screen mounts, so the two surfaces never cross. The PIN lock, the app-switcher cover and sign-out cover both groups.

The screens port the web participant flow and read everything clinical from the API: the age/sex gate (`/assessment/audience`), the questionnaire (one step per section of the pinned version, saved per step), registration (email, password, six-digit code), the result (profile, plan and reasons, or the referral alone), the daily check-in and the emergency tools. Nothing clinical is written to the device; every screen reads from the API again.

The personal reminder of the emergency tools is device-only and is never put in a request. It is kept with `expo-secure-store` (Keychain / Keystore, readable only while the device is unlocked, not in backups), bound to the account that wrote it, and deleted on sign-out (D62).

Not ported from the web yet: lapse recording and the tracking history, the comparison of two attempts, exercises, library, reminders, the therapist report and shares, privacy export/delete, and the demo-code display of the mock build.

## Review targets

The full target browser uses the attempt-scoped endpoint in contract `0.5.0-draft` (#13). The NestJS implementation is merged in #14; use a test API that includes it to exercise all four groups end to end. The browser shows a retryable error if the endpoint is unavailable; matched rule comments (including R12 in case 2) use the existing comment operations regardless. In active referral, the plan is never shown; the experimental raw matches are a separate reviewer-only section.

## Manual device check: privacy and review flow

Use a native development build (not Expo Go, which does not include this app's iOS config plugin) and a local/approved test API with #14, seeded mock cases and synthetic invites only.

1. Accept a reviewer invite, set and confirm a six-digit session PIN, complete the current consents, and open mock case 2. Confirm the referral card is marked experimental, the plan is absent, and R12's why panel is available below the referral. Open the target browser; submit a synthetic comment against an API-provided target and verify it appears in My Comments with the attempt's pinned version.
2. While the result is visible, enter the OS app switcher. The tile must show no case content. Return to the app: a wrong PIN must fail; the correct PIN must unlock. Repeat with manual lock and with the app backgrounded while a PIN is partially typed.
3. Sign out and sign in with a second synthetic reviewer; the first reviewer's result and comments must not appear. The PIN is in memory for one reviewer session only; signing out or killing the process discards it.

### Native privacy release gate

Use a native build with both config plugins applied. Use only synthetic accounts; never record cookie values in logs or screenshots.

- **Session isolation (both OSes):** In a test harness, hold reviewer A's login response, complete reviewer B's invite acceptance, and then release A's response. Confirm the next `/me` and mock-case request resolve as B and A's attempt and comments never appear. Repeat with the login and invite roles reversed.
- **iOS app switcher with delayed JavaScript:** Open a mock result and pause the JS thread in a debug build. Background the app, check the app-switcher tile, and foreground it while JS is still paused. The native cover must remain opaque. Resume JS; the cover may disappear only after the PIN screen has laid out and its opening transition has completed, never over the result. Repeat with a second background/foreground cycle before the first layout acknowledgment is delivered.
- **Android Recents:** Open a mock result and enter Recents immediately; the tile must not expose content. Foreground the app and confirm the PIN is required. In a throwaway local debug build, force the secure-window check to fail (e.g. clear the flag immediately before the check). Initialization must stop before the React UI mounts; no reviewer content may appear. Restore the guard and verify the normal launch path.
