# ARENA-016 — push reminders (server + web)

Scope: the two in-app reminders (the pre-risk reminder and the evening check-in reminder, D47)
only reach a person who opens the app. This delivers the same reminders to a browser or installed
web app the participant subscribed, as a **content-free** Web Push. Contract **0.18.0-draft**,
block "Push reminders"; defaults **D64** (owner, 2026-12-01). The web client (subscribe toggle and
the service worker's notification) and the mocks are already in place (#13); this ticket is the
server half plus the end-to-end check.

## Server (apps/api)

- `GET /participant/push/key` (`getPushKey`): the VAPID public key from configuration
  (`WEB_PUSH_VAPID_PUBLIC_KEY`, with the private key in a secret file like the others,
  `WEB_PUSH_VAPID_PRIVATE_KEY_FILE`, and a `mailto:` or `https:` subject). Without a key pair:
  503 `PUSH_UNAVAILABLE` on all three operations, nothing stored.
- `PUT /participant/push/subscription` (`putPushSubscription`): store `endpoint` + `keys`,
  idempotent by endpoint, at most 5 per account (a sixth replaces the least recently confirmed).
  `DELETE` (`deletePushSubscription`): idempotent 204, no consent gate.
- **Sending** (a scheduled job, e.g. every 5 minutes): for each account with a subscription and
  at least one reminder setting on, compute exactly what `listReminders` would return now (reuse
  that code), skip accounts whose pathway is REFERRAL_ACTIVE, and send one push per reminder kind
  per local date in the tracking zone (store the last sent date per kind). The push has **no
  payload** (TTL a few hours, urgency normal); the service worker shows a fixed neutral
  notification. A 404/410 from the push service deletes that subscription.
- Migration expected: a `push_subscription` table (account id, endpoint, keys, confirmed_at) and
  the last-sent dates. Ask the schema owner first. The endpoint and keys are personal data: never
  logged, never in a trace, deleted with the account (add them to the deletion cascade); the data
  export lists the count of subscribed devices and their `confirmed_at` only.
- Not audited (add to "Deliberately not audited" in `docs/security/audit-coverage.md`).
- Operations: the job must survive a restart without sending twice (the last-sent dates are the
  guard), and must not send outside the tracking zone's reminder windows.

## Web (apps/web) — done in #13, re-check against the real API

- Reminders card: «أرسل التذكيرات كإشعار على هذا الجهاز». Shown only when the browser supports
  Web Push, the offline service worker is registered (real builds only) and `getPushKey` answers
  200. Asks for notification permission only when the person turns it on.
- `public/sw.js`: on `push`, shows «رِفق» / «لديك تذكير» whatever arrives (it ignores any payload);
  on `notificationclick`, focuses or opens `/participant`.

## Tests (required)

- Integration (real Postgres, a fake push sender): subscribe → confirm again → a sixth replaces the
  oldest; unsubscribe is idempotent; no-store everywhere; guest → 403; stale notice → 409 on the
  write only; without keys → 503 `PUSH_UNAVAILABLE` and nothing stored.
- The job: a due checkInDue reminder with the setting on sends once per local date and never
  twice across a restart; the setting off sends nothing; REFERRAL_ACTIVE sends nothing; a 410 from
  the sender deletes the subscription; the message has no payload.
- Web e2e against the real API in a browser with notifications granted: turn the toggle on, the
  subscription reaches the server; turn it off, it is removed.

## Out of scope (see D64)

- Email or SMS reminders.
- Native mobile push (needs push certificates; a later block).
- Any reminder beyond the two of D47, and any text in the notification.
