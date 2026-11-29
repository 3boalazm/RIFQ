import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CONTRACT_VERSION, type paths } from "./index.js";

/**
 * The typed surface is generated from the OpenAPI file, so a missing or renamed operation fails to
 * compile here. These tests keep the two things reviewers care about in the contract: every
 * operation is addressable by a stable `operationId`, and the 004 admin surface exists.
 */
const source = readFileSync(
  path.join(__dirname, "..", "..", "..", "contracts", "openapi", "masaha-v0.yaml"),
  "utf8",
);

describe("contract surface", () => {
  it("gives every operation a unique operationId (Spectral operation-operationId)", () => {
    const ids = [...source.matchAll(/^\s+operationId: (\S+)$/gm)].map((match) => match[1]);
    const operations = [...source.matchAll(/^ {4}(get|post|put|patch|delete):\s*$/gm)].length;
    expect(ids.length).toBe(operations);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("exposes the 004 version lifecycle to the typed client", () => {
    const admin: paths["/admin/versions"] = undefined as never;
    expect(admin).toBeUndefined();
    const typed: {
      list: paths["/admin/versions"]["get"];
      create: paths["/admin/versions"]["post"];
      validate: paths["/admin/versions/{versionId}/validate"]["post"];
      diff: paths["/admin/versions/{versionId}/diff"]["get"];
      publish: paths["/admin/versions/{versionId}/publish"]["post"];
      approve: paths["/admin/versions/{versionId}/approvals/{itemKey}"]["put"];
      exportComments: paths["/admin/comments/export"]["get"];
    } = {} as never;
    expect(Object.keys(typed)).toEqual([]);
  });

  it("states the review-build publish exception and the server's publish mode (data-model §4)", () => {
    type List = paths["/admin/versions"]["get"]["responses"]["200"]["content"]["application/json"];
    const list: List = { publishMode: "review", versions: [] };
    expect(list.publishMode).toBe("review");
    type Published =
      paths["/admin/versions/{versionId}/publish"]["post"]["responses"]["200"]["content"]["application/json"];
    const published: Pick<Published, "publishMode" | "experimentalItems"> = {
      publishMode: "participants",
      experimentalItems: 0,
    };
    expect(published.experimentalItems).toBe(0);
    expect(source).toMatch(/`participants`: refused with 409 PUBLISH_BLOCKED/);
    expect(source).toMatch(/`review` \(REVIEW_BUILD=true/);
  });

  it("declares 401 on every admin operation, old and new", () => {
    const paths = source.slice(source.indexOf("\npaths:"), source.indexOf("\ncomponents:"));
    const adminOps = paths
      .split(/\n {2}(?=\/)/)
      .filter((block) => block.startsWith("/admin/"))
      .flatMap((block) => block.split(/\n {4}(?=get:|post:|put:|patch:|delete:)/).slice(1));
    expect(adminOps.length).toBeGreaterThan(8);
    for (const op of adminOps) expect(op).toMatch(/"401": /);
  });

  it("keeps the SDK's CONTRACT_VERSION equal to the spec's info.version", () => {
    const specVersion = source.match(/^ {2}version: (\S+)$/m)?.[1];
    expect(specVersion).toBeTruthy();
    expect(CONTRACT_VERSION).toBe(specVersion);
  });

  it("binds approvals to content: itemHash on detail, required on approve, 409 when stale", () => {
    type Approve =
      paths["/admin/versions/{versionId}/approvals/{itemKey}"]["put"]["requestBody"]["content"]["application/json"];
    const body: Approve = { approved: true, itemHash: "sha256:…" };
    expect(body.itemHash).toBeTruthy();
    type Detail = paths["/admin/versions/{versionId}"]["get"]["responses"]["200"]["content"]["application/json"];
    const item: Detail["items"][number] = {
      itemKey: "rule:R12",
      itemHash: "h2",
      approvalStatus: "experimental",
      approvedItemHash: "h1",
      staleApproval: true,
    };
    expect(item.staleApproval).toBe(true);
    expect(source).toMatch(/409 APPROVAL_STALE and records nothing/);
    expect(source).toMatch(/item hashes \*\*of the payload being published\*\*/);
  });

  it("publishes for participants only when EVERY clinical item has a current approval", () => {
    expect(source).toMatch(/unless EVERY clinical item listed by\s+the version detail has an approval/);
    expect(source).toMatch(/There is no optional subset/);
    expect(source).not.toMatch(/required item is unapproved/);
  });

  it("lets drafts be read and replaced with optimistic concurrency; published versions are immutable", () => {
    const typed: {
      read: paths["/admin/versions/{versionId}/payload"]["get"];
      write: paths["/admin/versions/{versionId}/payload"]["put"];
    } = {} as never;
    expect(Object.keys(typed)).toEqual([]);
    expect(source).toMatch(/412 VERSION_CHANGED/);
    expect(source).toMatch(/immutable: 409 VERSION_NOT_DRAFT/);
  });

  it("gives the publisher read access to what it publishes", () => {
    for (const op of ["listAssessmentVersions", "getAssessmentVersion", "getAssessmentVersionPayload"]) {
      const at = source.indexOf(`operationId: ${op}`);
      expect(source.slice(at, at + 400)).toMatch(/content\.approve OR content\.publish/);
    }
  });
});

describe("participant assessment surface (005)", () => {
  it("routes the participant path separately from the reviewer path", () => {
    // Compile-time: these paths must exist, and the reviewer-only fields must not be required.
    const typed: {
      start: paths["/assessment/attempts"]["post"];
      list: paths["/assessment/attempts"]["get"];
      items: paths["/assessment/attempts/{attemptId}/items"]["get"];
      save: paths["/assessment/attempts/{attemptId}/items"]["put"];
      submit: paths["/assessment/attempts/{attemptId}/submit"]["post"];
      result: paths["/assessment/result"]["get"];
      reassess: paths["/assessment/reassessments"]["post"];
    } = {} as never;
    expect(Object.keys(typed)).toEqual([]);
  });

  it("returns a participant-shaped result that cannot carry rawMatchedRules", () => {
    type Result = paths["/assessment/result"]["get"]["responses"]["200"]["content"]["application/json"];
    type Submit =
      paths["/assessment/attempts/{attemptId}/submit"]["post"]["responses"]["200"]["content"]["application/json"];
    // Compile-time: the field does not exist on either variant of either response.
    type HasRaw<T> = T extends { rawMatchedRules?: unknown } ? ("rawMatchedRules" extends keyof T ? true : false) : false;
    const noRawOnResult: HasRaw<Result> = false;
    const noRawOnSubmit: HasRaw<Submit> = false;
    expect([noRawOnResult, noRawOnSubmit]).toEqual([false, false]);
    const block = source.slice(source.indexOf("    ParticipantResult:"), source.indexOf("    ReviewComment:"));
    expect(block).not.toContain("rawMatchedRules:");
    expect(block.match(/additionalProperties: false/g)?.length).toBe(2);
  });

  it("applies the LIVE pathway state on submit and result; referral variant has plan null", () => {
    type Result = paths["/assessment/result"]["get"]["responses"]["200"]["content"]["application/json"];
    const referred: Extract<Result, { pathwayState: "REFERRAL_ACTIVE" }> = {
      attemptId: "a",
      assessmentVersionId: "assessment-v0",
      pathwayState: "REFERRAL_ACTIVE",
      plan: null,
      referral: { ruleIds: ["R03"], texts: ["…"], urgent: false },
      approvalStatus: "experimental",
    };
    expect(referred.plan).toBeNull();
    expect(source).toMatch(/an earlier self-guided plan is never returned again/);
    expect(source).toMatch(/repeat submit stores nothing new and never re-evaluates/);
  });

  it("disables the participant surface in the review build and hides other subjects' attempts", () => {
    const block = source.slice(source.indexOf("# --- 005:"), source.indexOf("\ncomponents:"));
    const ops = [...block.matchAll(/^\s+operationId: /gm)].length;
    expect([...block.matchAll(/PARTICIPANT_SURFACE_DISABLED/g)].length).toBeGreaterThanOrEqual(ops);
    expect(block).toMatch(/is 404, exactly like an unknown id \(no existence leak\)/);
  });

  it("models answer kinds and resolves {m, f} wording on the server", () => {
    type Items =
      paths["/assessment/attempts/{attemptId}/items"]["get"]["responses"]["200"]["content"]["application/json"];
    const item: Items["items"][number] = {
      itemKey: "single.mar",
      itemType: "item",
      section: "single",
      kind: "single",
      text: "الحالة الاجتماعية",
      required: true,
      options: [{ value: "married", label: "متزوج" }],
    };
    expect(item.kind).toBe("single");
    type Start = paths["/assessment/attempts"]["post"]["requestBody"]["content"]["application/json"];
    const start: Start = { assessmentVersionId: "assessment-v0", ageBand: "25-34", sex: "f" };
    expect(start.sex).toBe("f");
  });

  it("types the missing item keys of ATTEMPT_INCOMPLETE", () => {
    type Problem = import("./index.js").Problem;
    const problem: Problem = { type: "about:blank", title: "incomplete", status: 409, code: "ATTEMPT_INCOMPLETE", items: ["icd.i2"] };
    expect(problem.items).toEqual(["icd.i2"]);
  });

  it("gates under-18 at start with nothing stored (AGENTS §7)", () => {
    type StartBody =
      paths["/assessment/attempts"]["post"]["requestBody"]["content"]["application/json"];
    const body: StartBody = { assessmentVersionId: "assessment-v0", ageBand: "under-18", sex: "m" };
    expect(body.ageBand).toBe("under-18");
    expect(source).toMatch(/403 UNDER_18 — no attempt, no answer and no\s+clinical row is written/);
  });

  it("keeps reassessment and new attempts open during referral (data-model §5 allow-list)", () => {
    const block = source.slice(source.indexOf("# --- 005:"), source.indexOf("\ncomponents:"));
    expect(block).toMatch(/\*\*Allowed while REFERRAL_ACTIVE\*\*/);
    expect(block).toMatch(/Allowed while the subject's pathway is REFERRAL_ACTIVE/);
    // no participant assessment operation is refused for being in referral
    expect(block).not.toMatch(/Refused with 409 PATHWAY_REFERRAL_ACTIVE/);
    // no interval is parsed out of free text
    expect(block).toMatch(/`programDurations` \(free text\) is never parsed/);
  });

  it("declares 401 on every participant operation", () => {
    const block = source.slice(source.indexOf("# --- 005:"), source.indexOf("\ncomponents:"));
    const ops = [...block.matchAll(/^\s+operationId: /gm)].length;
    // The shared-report reads (0.14.0-draft) take no session at all, so they have no 401.
    const sessionless = [...block.matchAll(/^\s+security: \[\]$/gm)].length;
    expect(sessionless).toBe(2);
    expect([...block.matchAll(/^\s+"401": /gm)].length).toBe(ops - sessionless);
  });

  it("gives reviewers an attempt-scoped list of comment targets, not the version payload", () => {
    type Targets =
      paths["/attempts/{attemptId}/review-targets"]["get"]["responses"]["200"]["content"]["application/json"];
    const t: Targets = {
      attemptId: "a",
      assessmentVersionId: "assessment-v0",
      approvalStatus: "experimental",
      targets: [{ itemKey: "threshold:redScore", itemType: "threshold", group: "thresholds", label: "redScore", text: "…" }],
    };
    expect(t.targets[0]?.group).toBe("thresholds");
    const at = source.indexOf("operationId: getAttemptReviewTargets");
    const op = source.slice(at, source.indexOf("  /review/comments:", at));
    expect(op).toMatch(/permission review\.comment; mock attempts only/);
    expect(op).toMatch(/does NOT\s+grant the version payload read/);
    expect(op).toMatch(/"401": /);
    expect(op).toMatch(/"404": /);
  });

  it("types every review-target variant with its key, type and group as required", () => {
    type Target =
      paths["/attempts/{attemptId}/review-targets"]["get"]["responses"]["200"]["content"]["application/json"]["targets"][number];
    const ok: Target = { itemKey: "stage:2", itemType: "stage", group: "stages", label: "2" };
    // @ts-expect-error itemKey is required
    const noKey: Target = { itemType: "stage", group: "stages", label: "2" };
    // @ts-expect-error itemType is required
    const noType: Target = { itemKey: "stage:2", group: "stages", label: "2" };
    // @ts-expect-error group is required
    const noGroup: Target = { itemKey: "stage:2", itemType: "stage", label: "2" };
    // @ts-expect-error an item target needs its verbatim text
    const itemNoText: Target = { itemKey: "item:severity.loc.q1", itemType: "item", group: "items", label: "x", section: "severity.loc" };
    expect([ok, noKey, noType, noGroup, itemNoText].length).toBe(5);
  });

  it("covers the whole payload with item hashes, including membership and order", () => {
    expect(source).toMatch(/Coverage invariant/);
    expect(source).toMatch(/`structure:<field>` item whose hash is the ordered list of its keys/);
    expect(source).toMatch(/`config:pathway\.referralRules` and\s+#\s+`config:pathway\.urgentRules`/);
    expect(source).toMatch(/Exempt, never hashed: only `meta\.name`/);
    expect(source).toMatch(/demoCases are hashed like any other field/);
    expect(source).toMatch(/NEVER read or write the subject's SubjectPathway/);
    expect(source).toMatch(/one always-present `structure:manifest` item/);
    expect(source).toMatch(/share one separate mock pathway/);
    type Admin = import("./index.js").Schemas["AdminItemType"];
    type Review = import("./index.js").Schemas["ItemType"];
    const admin: Admin[] = ["config", "structure"];
    // @ts-expect-error reviewers cannot comment on config items
    const review: Review = "config";
    expect([admin, review].length).toBe(2);
  });


  it("types VersionDiff entries so invalid change/hash combinations do not compile", () => {
    type Entry = import("./index.js").Schemas["VersionDiffEntry"];
    const ok: Entry[] = [
      { itemKey: "rule:R22", itemType: "rule", change: "added", fromItemHash: null, toItemHash: "b" },
      { itemKey: "rule:R21", itemType: "rule", change: "removed", fromItemHash: "a", toItemHash: null },
      { itemKey: "rule:R12", itemType: "rule", change: "changed", fromItemHash: "a", toItemHash: "b", fields: ["logic"] },
    ];
    // @ts-expect-error added must have a null fromItemHash
    const a: Entry = { itemKey: "x", itemType: "rule", change: "added", fromItemHash: "a", toItemHash: "b" };
    // @ts-expect-error removed must have a null toItemHash
    const r: Entry = { itemKey: "x", itemType: "rule", change: "removed", fromItemHash: "a", toItemHash: "b" };
    // @ts-expect-error changed needs both hashes
    const c: Entry = { itemKey: "x", itemType: "rule", change: "changed", fromItemHash: null, toItemHash: "b" };
    // @ts-expect-error fields only on changed
    const f: Entry = { itemKey: "x", itemType: "rule", change: "added", fromItemHash: null, toItemHash: "b", fields: [] };
    expect([ok, a, r, c, f].length).toBe(5);
  });
});


describe("participant 409 bodies are typed unions (D35, compile-time)", () => {
  type Save409 =
    paths["/assessment/attempts/{attemptId}/items"]["put"]["responses"][409]["content"]["application/problem+json"];
  type Submit409 =
    paths["/assessment/attempts/{attemptId}/submit"]["post"]["responses"][409]["content"]["application/problem+json"];
  type Reassess409 = paths["/assessment/reassessments"]["post"]["responses"][409]["content"]["application/problem+json"];
  const base = { type: "about:blank", title: "t", status: 409 };

  it("accepts every live body", () => {
    const save: Save409[] = [
      { ...base, code: "ATTEMPT_SUBMITTED" },
      { ...base, code: "ATTEMPT_CLOSED" },
      { ...base, code: "CONSENT_VERSION_STALE" },
    ];
    const submit: Submit409[] = [
      { ...base, code: "ATTEMPT_INCOMPLETE", items: ["icd.i2"] },
      { ...base, code: "ATTEMPT_CLOSED" },
      { ...base, code: "CONSENT_VERSION_STALE" },
    ];
    const reassess: Reassess409[] = [
      { ...base, code: "REASSESSMENT_TOO_EARLY" },
      { ...base, code: "CONSENT_VERSION_STALE" },
    ];
    expect(save.length + submit.length + reassess.length).toBe(8);
  });

  it("rejects a body without a code or with a foreign code", () => {
    // @ts-expect-error a 409 body must carry its code
    const missing: Save409 = { ...base };
    // @ts-expect-error a reassessment 409 cannot be ATTEMPT_SUBMITTED
    const foreign: Reassess409 = { ...base, code: "ATTEMPT_SUBMITTED" };
    // @ts-expect-error ATTEMPT_INCOMPLETE needs its items
    const noItems: Submit409 = { ...base, code: "ATTEMPT_INCOMPLETE" };
    expect([missing, foreign, noItems]).toHaveLength(3);
  });

  it("narrows by code", () => {
    const body = { ...base, code: "ATTEMPT_INCOMPLETE", items: ["icd.i2"] } as Submit409;
    if (body.code === "ATTEMPT_INCOMPLETE") {
      // narrowed: items is required (string[]), not the optional Problem.items
      const keys: string[] = body.items;
      expect(keys).toEqual(["icd.i2"]);
    } else {
      const rest: "ATTEMPT_CLOSED" | "CONSENT_VERSION_STALE" = body.code;
      expect(rest).toBeDefined();
    }
  });
});

describe("contract 0.8.0-draft typed surface (compile-time)", () => {
  type Attempt409 =
    paths["/assessment/attempts/{attemptId}/result"]["get"]["responses"][409]["content"]["application/problem+json"];
  type Audience = paths["/assessment/audience"]["get"]["responses"][200]["content"]["application/json"];
  const base = { type: "about:blank", title: "t", status: 409 };

  it("types the per-attempt 409 and the audience", () => {
    const ok: Attempt409[] = [
      { ...base, code: "ATTEMPT_NOT_SUBMITTED" },
      { ...base, code: "CONSENT_VERSION_STALE" },
    ];
    // @ts-expect-error a per-attempt 409 cannot be ATTEMPT_CLOSED
    const foreign: Attempt409 = { ...base, code: "ATTEMPT_CLOSED" };
    const audience: Audience = {
      assessmentVersionId: "v",
      ageQuestion: "q",
      sexQuestion: "q",
      ageBands: [{ value: "25-34", label: "l" }],
      sex: [{ value: "m", label: "l" }],
      under18: { value: "under-18", label: "l" },
    };
    expect([ok.length, foreign, audience.sex.length]).toEqual([2, foreign, 1]);
  });
});
