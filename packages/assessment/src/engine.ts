import {
  compileExpression,
  evaluate as evaluateExpression,
  evaluateWithInputs,
  type CompiledExpression,
} from "./interpreter.js";
import { aggregate } from "./aggregate.js";
import {
  MAX_DERIVATIONS,
  MAX_EXPRESSION_LENGTH,
  assertValidVersion,
  checkExpression,
  checkLimits,
  choiceSets,
  checkVersionShape,
  mixedChoiceKeys,
  profileSchema,
  type ValueType,
} from "./schema.js";
import type {
  AssessmentAnswers,
  AssessmentVersionData,
  EvaluationResult,
  MatchedRule,
  PlanItem,
  PlanPhaseResult,
  ProfileScope,
  ReferralResult,
} from "./types.js";

/** A usable expression is a non-empty string; anything else is reported by `checkLimits`. */
const isExpression = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/**
 * There is deliberately no built-in referral list and no built-in "urgent" set: both are claims
 * about clinical content, and clinical content is versioned data (`pathway.referralRules`). A
 * version that does not state its referral rules fails validation instead of inheriting a default
 * from code (review finding 4).
 */

interface CompiledRule {
  id: string;
  phase: number;
  title: string;
  advice: string;
  logic: CompiledExpression;
}

interface CompiledVersion {
  rules: CompiledRule[];
  derivations: { name: string; logic: CompiledExpression }[];
  pathCases: { when?: CompiledExpression; value?: string }[];
  stageCases: { when?: CompiledExpression; value?: number }[];
  referralRules: string[];
  urgentRules: string[];
}

const cache = new WeakMap<AssessmentVersionData, CompiledVersion>();

/**
 * Compiles every expression in a version exactly once and rejects the version if anything is wrong
 * — grammar, field paths, operand types, derivation order, expression size, or referral ids.
 *
 * Validation runs in dependency order, because the type of a derived value is only known once the
 * derivations before it have been checked:
 *   1. structure (unique ids, referral rules that exist, no shadowing, plan phases);
 *   2. each derivation against the schema built from the derivations above it;
 *   3. each path/stage branch, then each rule, against the full schema.
 * A version that fails any of this can never be served (review finding 4).
 */
export function compileVersion(data: AssessmentVersionData): CompiledVersion {
  const cached = cache.get(data);
  if (cached) return cached;

  const issues: string[] = checkVersionShape(data);
  // Sizes before anything is parsed, so no oversized expression is ever tokenized.
  issues.push(...checkLimits(data));
  const choices = choiceSets(data);
  // A key whose codes disagree about being numeric has no single field type, so neither the
  // validator nor aggregation can be right about it (re-review finding 1). Refused, not guessed.
  issues.push(...mixedChoiceKeys(choices));

  /**
   * Size limits run **before** the parser (review finding, second round): tokenizing and parsing an
   * oversized expression is exactly the work a hostile version wants us to do, so it never starts.
   * The node limit is the exception — a node count needs a tree — and runs right after parsing.
   */
  const guard = (label: string, source: unknown, build: () => CompiledExpression) => {
    // A missing or non-string expression used to return null here with no issue at all, so a
    // malformed version compiled "successfully" and then failed while evaluating (re-review
    // finding 2). `checkLimits` reports it; this only refuses to parse it.
    if (typeof source !== "string" || source.length > MAX_EXPRESSION_LENGTH) {
      return null;
    }
    try {
      return build();
    } catch (error) {
      issues.push(`${label}: ${(error as Error).message}`);
      return null;
    }
  };

  // --- derivations, typed in declaration order ------------------------------------------------
  const derived: { name: string; type: ValueType }[] = [];
  const derivations: { name: string; logic: CompiledExpression }[] = [];
  const definitions = data.engine?.derivations ?? [];
  // An oversized list is rejected as a whole: compiling its first N entries is wasted work on a
  // version that can never be served (review finding, second round).
  const derivationsAccepted = definitions.length <= MAX_DERIVATIONS;
  if (!derivationsAccepted) issues.push(`engine.derivations: ${definitions.length} entries, limit ${MAX_DERIVATIONS}`);

  (derivationsAccepted ? definitions : []).forEach((definition, index) => {
    const label = `engine.derivations[${definition.name ?? index}]`;
    const logic = guard(label, definition.logic ?? "", () => compileExpression(definition.logic ?? ""));
    // The schema a derivation may read: everything declared before it.
    const schema = profileSchema(derived, derived.length, { includePathStage: false }, choices);
    const type = checkExpression(logic, schema, issues, label, "value");
    const resolved: ValueType = type === "unknown" ? "number" : type;
    if (definition.name) derived.push({ name: definition.name, type: resolved });
    if (logic) derivations.push({ name: definition.name ?? String(index), logic });
  });

  // --- path / stage branches ------------------------------------------------------------------
  const branchSchema = profileSchema(derived, derived.length, { includePathStage: false }, choices);
  const pathCases = (data.engine?.cases?.path ?? []).map((branch, index) => {
    const label = `engine.cases.path[${index}]`;
    // No `when`: this branch would always match, so a version with a missing condition is not a
    // version with a loose fallback — `checkLimits` reports it and nothing is compiled (finding 2).
    if (!isExpression(branch.when)) return {};
    const when = guard(label, branch.when, () => compileExpression(branch.when as string));
    if (when) checkExpression(when, branchSchema, issues, label, "boolean");
    return {
      ...(when ? { when } : {}),
      ...(branch.value !== undefined ? { value: String(branch.value) } : {}),
    };
  });
  const stageCases = (data.engine?.cases?.stage ?? []).map((branch, index) => {
    const label = `engine.cases.stage[${index}]`;
    if (!isExpression(branch.when)) return {};
    const when = guard(label, branch.when, () => compileExpression(branch.when as string));
    if (when) checkExpression(when, branchSchema, issues, label, "boolean");
    return {
      ...(when ? { when } : {}),
      ...(branch.value !== undefined ? { value: Number(branch.value) } : {}),
    };
  });

  // --- rules, against the full schema (derivations + resolved path/stage) ---------------------
  const ruleSchema = profileSchema(derived, derived.length, { includePathStage: true }, choices);
  const rules: CompiledRule[] = (data.rules ?? []).map((rule) => {
    const label = `rules[${rule.id}].logic`;
    const logic = guard(label, rule.logic, () => compileExpression(rule.logic));
    if (logic) checkExpression(logic, ruleSchema, issues, label, "boolean");
    return {
      id: rule.id,
      phase: rule.phase,
      title: rule.title,
      advice: rule.advice,
      logic: logic as CompiledExpression,
    };
  });

  assertValidVersion(issues);

  const compiled: CompiledVersion = {
    rules,
    derivations,
    pathCases,
    stageCases,
    // Validated to exist and to name real rules; no default list lives in code.
    referralRules: [...(data.pathway?.referralRules ?? [])],
    urgentRules: [...(data.pathway?.urgentRules ?? [])],
  };
  cache.set(data, compiled);
  return compiled;
}

/** Expressions address the profile as `r.*`, so the scope is always `{ r: profile }`. */
const scopeOf = (profile: ProfileScope): Record<string, unknown> => ({ r: profile });

/**
 * Fills the derived `r.*` members in the order the version declares (each may read the previous).
 * A derivation is a value, not a condition: `dys` is a number, the flags are booleans. Nothing is
 * coerced, so a rule that compares `dys` to a number keeps working.
 */
function applyDerivations(compiled: CompiledVersion, profile: ProfileScope): void {
  for (const derivation of compiled.derivations) {
    profile[derivation.name] = evaluateExpression(derivation.logic, scopeOf(profile));
  }
}

function resolvePath(compiled: CompiledVersion, profile: ProfileScope): string {
  for (const branch of compiled.pathCases) {
    if (branch.when && evaluateWithInputs(branch.when, scopeOf(profile)).value) {
      return branch.value ?? "none";
    }
    if (!branch.when && branch.value !== undefined) return branch.value;
  }
  return "none";
}

function resolveStage(compiled: CompiledVersion, profile: ProfileScope): number {
  for (const branch of compiled.stageCases) {
    if (branch.when && evaluateWithInputs(branch.when, scopeOf(profile)).value) {
      return branch.value ?? 1;
    }
    if (!branch.when && branch.value !== undefined) return branch.value;
  }
  return 1;
}

/**
 * Plan assembly exactly as `planAssembly.rules` describes:
 *  - phase 0 appears only if a phase-0 rule fired;
 *  - phase > 0 with stage > 1 prepends `basePlan[phase]`;
 *  - stage 1 with phase 1 prepends `stage1Note`;
 *  - then every fired rule of that phase, in `rules[]` order.
 */
function assemblePlan(
  data: AssessmentVersionData,
  profile: ProfileScope,
  matched: MatchedRule[],
): PlanPhaseResult[] {
  const phaseTitle = (phase: number): string => {
    const titles: Record<number, string> = {
      0: "مسار الإحالة",
      1: "المرحلة الأولى",
      2: "المرحلة الثانية",
      3: "المرحلة الثالثة",
    };
    return titles[phase] ?? `المرحلة ${phase}`;
  };

  const phases: PlanPhaseResult[] = [];
  for (const phase of [0, 1, 2, 3]) {
    const fired = matched.filter((rule) => {
      const definition = data.rules.find((candidate) => candidate.id === rule.ruleId);
      return definition?.phase === phase;
    });
    if (phase === 0 && fired.length === 0) continue;

    const items: PlanItem[] = [];
    if (phase > 0 && profile.stage > 1) {
      // Source ids are the contract's (`contracts/openapi/masaha-v0.yaml`): `basePlan:<phase>`,
      // `rule:<id>`, `stage1Note` — block-level, no per-item index.
      for (const text of data.basePlan?.[String(phase)] ?? []) {
        items.push({ text, source: `basePlan:${phase}` });
      }
    }
    if (phase === 1 && profile.stage === 1 && data.planAssembly?.stage1Note) {
      items.push({ text: data.planAssembly.stage1Note, source: "stage1Note" });
    }
    for (const rule of fired) {
      items.push({ text: rule.advice, source: `rule:${rule.ruleId}` });
    }
    phases.push({ phase, title: phaseTitle(phase), items });
  }
  return phases;
}

export interface EvaluateOptions {
  /** The subject's pathway state before this attempt; REFERRAL_ACTIVE never returns a plan. */
  pathwayState?: "SELF_GUIDED" | "REFERRAL_ACTIVE";
}

/**
 * Evaluates one attempt against a pinned version. Pure: the same answers always give the same
 * result, and nothing here touches the database (the caller owns locking and persistence).
 */
export function evaluate(
  data: AssessmentVersionData,
  answers: AssessmentAnswers,
  options: EvaluateOptions = {},
): EvaluationResult {
  const compiled = compileVersion(data);
  const profile = aggregate(data, answers);
  applyDerivations(compiled, profile);
  profile.path = resolvePath(compiled, profile);
  profile.stage = resolveStage(compiled, profile);

  const matched: MatchedRule[] = [];
  for (const rule of compiled.rules) {
    const { value, inputs } = evaluateWithInputs(rule.logic, scopeOf(profile));
    if (!value) continue;
    matched.push({
      ruleId: rule.id,
      title: rule.title,
      advice: rule.advice,
      reason: {
        condition: data.rules.find((r) => r.id === rule.id)?.condition ?? "",
        logic: rule.logic.source,
        inputs,
      },
      activatesReferral: compiled.referralRules.includes(rule.id),
      approvalStatus: "experimental",
    });
  }

  const referralRuleIds = matched
    .filter((rule) => rule.activatesReferral)
    .map((rule) => rule.ruleId);
  const activatedNow = referralRuleIds.length > 0;
  const alreadyActive = options.pathwayState === "REFERRAL_ACTIVE";
  const pathwayState = alreadyActive || activatedNow ? "REFERRAL_ACTIVE" : "SELF_GUIDED";

  // Urgency comes from the version's own `pathway.urgentRules` — never from a hard-coded id list
  // (review finding 4). A subject in REFERRAL_ACTIVE whose *activation* was not urgent keeps
  // `urgent: false`; the activation details are the caller's to replay (PR #3 finding 1).
  const referral: ReferralResult | null =
    pathwayState === "REFERRAL_ACTIVE"
      ? {
          ruleIds: referralRuleIds,
          texts: matched.filter((rule) => rule.activatesReferral).map((rule) => rule.advice),
          urgent: referralRuleIds.some((id) => compiled.urgentRules.includes(id)),
        }
      : null;

  return {
    profile,
    rawMatchedRules: matched,
    // The participant never gets a plan once the pathway is referral-only (REFERRAL_ACTIVE is
    // one-way, server-side, 409 PATHWAY_REFERRAL_ACTIVE — data-model §5).
    plan: pathwayState === "REFERRAL_ACTIVE" ? null : assemblePlan(data, profile, matched),
    referral,
    referralActivated: activatedNow,
    referralRuleIds,
    pathwayState,
  };
}
