# حزمة مراجعة GPT لكل PR (قالب)

يجهزها Claude Code Desktop لكل PR قبل الدمج. أي commit جوهري جديد على الـ head بعد المراجعة يُلغي المراجعة ويعيدها على الـ SHA الجديد.

```
PR: <رابط الـ PR>
Head SHA: <40 حرفاً>            Base: main @ <SHA>
Ticket: <ARENA-NNN / LOVABLE-UI-NN>
Specs: <مسارات المواصفات وأقسامها> + contracts/openapi/masaha-v0.yaml (<نسخة العقد>)
Ownership: <من يملك schema / migrations / contract وقت الـ PR>

GitHub Actions: غير مستخدم (D52).

Local run (Claude Code, same SHA, scripts/ci/local-verify.sh): <secrets scan / shellcheck / Spectral / install / lint / build / typecheck / unit / integration on throwaway Postgres / ops / API+web boot + health / e2e — pass/fail per item, link to PR comment>

Acceptance: <AT-NN: البنود المغطاة والدليل>

Open questions:
  1. ...

Reviewer instructions:
  Review only this head SHA against the specs and the contract. Do not assess clinical validity.
  Findings: severity (blocker/major/minor), file:line, what is wrong, concrete fix.
  End with: APPROVE at <SHA> / CHANGES REQUESTED.
```

قاعدة الدمج (D31، D52): تشغيل محلي كامل من Claude Code على الـ head (`scripts/ci/local-verify.sh`) + «APPROVE at <SHA>» من GPT على الـ SHA نفسه + لا commit بعده. GitHub Actions غير مستخدم.
