# طلب مراجعة التصميم (المرحلة 4) — يُرسل إلى GPT

أرفق مع هذا النص: `docs/product-blueprint.md`، `docs/data-model.md`، `docs/clinical-model.md`، `docs/decisions/decision-log.md`، `docs/operations/code-and-canvas-hosting.md`، `data/assessment-v0.json`.

بعد اعتماد التصميم، يراجع GPT كل طلب دمج (PR) على رقم head محدد قبل الدمج، مقابل المواصفة والدستور. ذلك طلب منفصل وليس هذا النص.

---

You are the independent design reviewer for a software product. You did not author these documents. Review them critically; do not rewrite them.

**Product:** an Arabic-first, Muslim-core web + mobile app for adults (18+, both sexes) with problematic pornography use. It builds a deep case profile from a self-assessment, matches a recovery plan through explicit rules, tracks daily check-ins, triggers and lapses, offers exercises and an emergency toolbox, and produces a report the user can share with a clinician. The first review milestone is a closed, invite-only web build running on mock data for clinical reviewers; nothing opens to the public before clinicians review it. The company is Egyptian. Stack: Next.js, React Native, NestJS, PostgreSQL/Prisma, single monorepo.

**Fixed owner decisions (do not reopen):** web and mobile in v1, with the closed web review build first; email+name with optional phone; dual streak counter; Islamic faith layer by default with other faiths and English supported; classified as a general wellness app; depression and suicide-risk screening are out of scope and left entirely to the clinicians; hosting on the Code & Canvas shared server (Docker Compose behind a shared Nginx Proxy Manager, per-app edge network, private internal network, dedicated PostgreSQL).

**Not approved material:** every item, threshold and rule in `data/assessment-v0.json` is an unvalidated working hypothesis. No validated Arabic scale is included, and none may be used before its authors grant permission.

**Review these, in this order:**
1. Scope of v1: is it buildable as specified? What should move to v2 to protect the clinical-review milestone?
2. Architecture: module boundaries, the identity/clinical data split, rules-as-versioned-data, the shared assessment package between web and mobile.
3. Data model: missing entities, wrong sensitivity classes, anything that would leak identity into clinical data.
4. Security and privacy: threats specific to this product (shared devices, notification leaks, report-sharing links, reviewer access, a shared host with other apps).
5. Hosting baseline: network isolation, database exposure, backups and restore, anything unsafe to assume about a shared server.
6. Assessment engine: inconsistencies between `thresholds`, `rules[].logic` and `rules[].condition` in the JSON; rules that can never fire or that conflict.
7. Reviewer mode: is the design enough for clinicians to give item-level and rule-level feedback?
8. Risks the documents do not mention.

**Output format:** a numbered list of findings. For each: severity (blocker / major / minor), the document and section, what is wrong, and a concrete recommendation. End with the three things you would change first. Do not comment on clinical validity of the items; clinicians will do that.
