import { ALLOWED_ROOTS, type CompiledExpression, type Node } from "./interpreter.js";
import { VersionValidationError } from "./errors.js";

/**
 * Type checking for version logic (ARENA-002, review finding 4).
 *
 * Compiling an expression proves it is inside the grammar; it does not prove it *means* anything.
 * `r.nope >= 3` parses cleanly and then fails — or silently compares against `undefined` — when a
 * real answer set is evaluated. Rules are versioned data written by a consultant, so an invalid
 * version must be rejected before it can be served, not when a participant hits it.
 *
 * This module is that second half: every reference resolves against the profile schema, every
 * operand is checked against its operator's type, and derived values are typed **in declaration
 * order**, so a derivation that reads a later one is rejected rather than resolving to undefined.
 */

export type ValueType = "number" | "boolean" | "string" | "string[]";

/** Fields `aggregate` fills in before any version logic runs. */
const AGGREGATE_FIELDS: Record<string, ValueType> = {
  total: "number",
  impTotal: "number",
  icdN: "number",
  mi: "number",
  esc: "number",
  ladder: "number",
  harm: "boolean",
  minors: "boolean",
  harmOther: "boolean",
  session: "number",
  hIdx: "number",
};

/**
 * The single-choice keys the answers carry. Their **type is not declared here**: `aggregate` turns
 * a choice into a number exactly when its code is numeric (`isNumericChoice`), so the type has to
 * be derived from the version's own option set — the code `"2"` is a number, `"h2"` is a string.
 *
 * This used to be a hand-written table that contradicted the data: `hrs` and `longest` were typed
 * as numbers while their codes (`h2`, `l2`) stay strings, so `r.hrs > 1` passed validation and
 * threw at evaluation (review finding, second round).
 */
const SINGLE_CHOICE_KEYS = [
  "sex",
  "age",
  "mar",
  "pk",
  "spend",
  "longest",
  "binge",
  "tabs",
  "edge",
  "esc0",
  "esc1",
  "esc2",
  "dur",
  "hrs",
  "att",
  "ready",
  "sup",
  "goal",
] as const;
/** Multi-select answer keys. Every one of them is a `string[]` on the profile, empty when unticked. */
export const MULTI_CHOICE_KEYS = ["ch", "tod", "cat", "sx", "trg", "flag"] as const;

const SEVERITY_KEYS = ["salience", "mood", "conflict", "tolerance", "relapse", "withdrawal"];
const IMPACT_KEYS = ["psych", "rel", "func", "exec"];

/**
 * The option codes a version offers for each single-choice key, gathered from wherever the data
 * declares them (`spending`, `weeklyHours`, `sessionPattern.longest`, the severity/impact scales,
 * and the free-text codes that only ever appear in logic). Unknown keys are absent, and a key with
 * no declared codes is treated as a string: the safe default, because a string comparison against a
 * number is a version bug, while a number comparison against a string fails loudly at evaluation.
 *
 * **Mixed code types are an error, not a judgement call** (re-review finding 1). Aggregation turns a
 * choice into a number when its *code* is numeric, so a key offering both `"2"` and `"h2"` would be a
 * number for some answers and a string for others: a rule validated against one type would silently
 * never fire for the other. `choiceSets` cannot fix that by picking a type — that would only make the
 * validator agree with half of the data — so `mixedChoiceKeys` reports it and `assertValidVersion`
 * refuses the version.
 */
export function choiceSets(data: {
  spending?: Record<string, unknown>;
  weeklyHours?: Record<string, unknown>;
  sessionPattern?: { longest?: Record<string, unknown> };
  escalation?: { options?: { key: string }[] };
  questions?: Record<string, { options?: { key: string }[] }>;
  audience?: { sex?: string[]; ageBands?: string[] };
  severity?: { scale?: string };
  impact?: { scale?: string };
  channels?: { key: string }[];
  contentCategories?: { key: string }[];
  triggers?: { key: string }[];
  flags?: { key: string }[];
  programDurations?: Record<string, unknown>;
  stages?: Record<string, unknown>;
}): Map<string, string[]> {
  const sets = new Map<string, string[]>();
  const keysOf = (record?: Record<string, unknown>) => (record ? Object.keys(record) : []);
  const optionKeys = (value?: { options?: { key: string }[] }) =>
    (value?.options ?? []).map((option) => String(option.key));
  const questions = data.questions ?? {};
  // Whether the version declares the questions block at all. Pinned payloads written before the
  // block existed (seed at 74c1008) carry no wording anywhere: on main these codes were
  // hard-coded, and a pinned attempt must keep serving and scoring exactly as it did then —
  // so a block-less version gets main's code spaces, not an empty item list.
  const legacy = Object.keys(data.questions ?? {}).length === 0;

  sets.set("spend", keysOf(data.spending));
  sets.set("hrs", keysOf(data.weeklyHours));
  sets.set("longest", keysOf(data.sessionPattern?.longest));
  // The three escalation questions share one scale, declared once in the escalation block.
  // On main it was a hard-coded set; a legacy payload has no escalation options.
  const escCodes = legacy
    ? ["0", "1", "2"]
    : (data.escalation?.options ?? []).map((option) => String(option.key));
  sets.set("esc0", [...escCodes]);
  sets.set("esc1", [...escCodes]);
  sets.set("esc2", [...escCodes]);
  // Scale-coded answers, declared by the `questions` block: severity 1-7, impact 0-4, readiness 1-5.
  // The codes are numbers in the seed. Other numeric-coded single choices (`binge`, `tabs`, `edge`)
  // read from the same block.
  // Pinned payloads written before the questions block existed carry no `questions.ready`; on main
  // the code space was hard-coded here, so that fallback must survive the migration to the new
  // shape — otherwise an old attempt stops serving and scoring `ready`.
  sets.set("ready", legacy ? ["1", "2", "3", "4", "5"] : optionKeys(questions.ready));
  sets.set("binge", legacy ? ["0", "1", "2"] : optionKeys(questions.binge));
  sets.set("tabs", legacy ? ["0", "1", "2"] : optionKeys(questions.tabs));
  sets.set("edge", legacy ? ["0", "1", "2"] : optionKeys(questions.edge));
  sets.set(
    "dur",
    legacy ? ["lt6", "6to24", "gt24"] : optionKeys(questions.dur),
  );
  sets.set(
    "att",
    legacy ? ["a0", "a1", "a2", "a3"] : optionKeys(questions.att),
  );
  sets.set("sup", legacy ? ["s0", "s1", "s2"] : optionKeys(questions.sup));
  sets.set("goal", legacy ? ["abs", "reduce", "control"] : optionKeys(questions.goal));
  sets.set(
    "mar",
    legacy ? ["single", "engaged", "married", "divorced"] : optionKeys(questions.mar),
  );
  sets.set("pk", legacy ? ["na", "no", "yes"] : optionKeys(questions.pk));
  // Gate values: the gate codes live in the audience block, never in the questionnaire.
  // On main the sex gate was hard-coded; legacy payloads carry audience.sex, so use it.
  sets.set("sex", [...(data.audience?.sex ?? [])]);
  sets.set("age", [...(data.audience?.ageBands ?? [])]);
  return sets;
}

/** Names the engine owns: a derivation may not shadow them, because they are always present. */
export const ENGINE_FIELDS = new Set([
  ...Object.keys(AGGREGATE_FIELDS),
  ...SINGLE_CHOICE_KEYS,
  ...MULTI_CHOICE_KEYS,
  ...SEVERITY_KEYS.map((key) => `by.${key}`),
  ...IMPACT_KEYS.map((key) => `imp.${key}`),
  "by",
  "imp",
  "dims",
  "impact",
  "top",
  "path",
  "stage",
]);

/**
 * The schema visible to logic, at one point in the derivation list.
 * `count = 0` is "before the first derivation"; `count = all` is "for the rules".
 */
export interface ProfileSchema {
  fields: Map<string, ValueType>;
  nested: Map<string, Map<string, ValueType>>;
}

/**
 * The type `aggregate` will give a single-choice answer, from the codes the version offers: a
 * choice is a number on the scope exactly when its code is numeric (same predicate as
 * `aggregate.isNumericChoice`), and the raw code is always available as `<key>Raw`.
 */
export const isNumericCode = (code: string): boolean => /^-?\d+(\.\d+)?$/.test(code);

export function choiceType(codes: readonly string[]): ValueType {
  const numeric = codes.length > 0 && codes.every(isNumericCode);
  return numeric ? "number" : "string";
}

/**
 * Keys whose declared codes disagree about being numeric (`["1", "h1"]`). Such a version has no
 * single type for the field, so it cannot be validated honestly — reachable in practice because the
 * seed states its scale-coded options as prose (`severity.scale`) rather than as data, so a publisher
 * can add a code by hand. Returns one message per key, for the validation error list.
 */
export function mixedChoiceKeys(sets: Map<string, readonly string[]>): string[] {
  const issues: string[] = [];
  for (const [key, codes] of sets) {
    if (codes.length === 0) continue;
    const numeric = codes.filter(isNumericCode);
    if (numeric.length > 0 && numeric.length < codes.length) {
      const strings = codes.filter((code) => !isNumericCode(code));
      issues.push(
        `choice codes for \`${key}\` mix numeric and string values ` +
          `(numeric: ${numeric.join(", ")}; string: ${strings.join(", ")}) — a field must be one type`,
      );
    }
  }
  return issues;
}

export function profileSchema(
  derived: { name: string; type: ValueType }[],
  count: number,
  opts: { includePathStage: boolean },
  choices: Map<string, string[]> = new Map(),
): ProfileSchema {
  const fields = new Map<string, ValueType>();

  for (const [name, type] of Object.entries(AGGREGATE_FIELDS)) fields.set(name, type);
  for (const name of SINGLE_CHOICE_KEYS) {
    const type = choiceType(choices.get(name) ?? []);
    fields.set(name, type);
    // The raw code is always a string, whatever the typed member is.
    fields.set(`${name}Raw`, "string");
  }
  for (const name of MULTI_CHOICE_KEYS) fields.set(name, "string[]");
  if (opts.includePathStage) {
    // `path` and `stage` are resolved after every derivation, so only rules may read them.
    fields.set("path", "string");
    fields.set("stage", "number");
  }

  const nested = new Map<string, Map<string, ValueType>>([
    ["by", new Map(SEVERITY_KEYS.map((key) => [key, "number" as ValueType]))],
    ["imp", new Map(IMPACT_KEYS.map((key) => [key, "number" as ValueType]))],
    [
      "top",
      new Map<string, ValueType>([
        ["k", "string"],
        ["t", "string"],
        ["s", "number"],
      ]),
    ],
  ]);

  for (const field of derived.slice(0, count)) fields.set(field.name, field.type);
  return { fields, nested };
}

/** Expression limits: a version is data, but it is not allowed to become a denial of service. */
export const MAX_EXPRESSION_LENGTH = 512;
export const MAX_EXPRESSION_NODES = 128;
export const MAX_DERIVATIONS = 32;

function countNodes(node: Node): number {
  switch (node.kind) {
    case "literal":
    case "reference":
      return 1;
    case "not":
      return 1 + countNodes(node.operand);
    case "call":
      return 1 + node.args.reduce((sum, arg) => sum + countNodes(arg), 0);
    case "binary":
      return 1 + countNodes(node.left) + countNodes(node.right);
  }
}

/** Infers the type of an expression and records every problem it finds. */
export function inferType(
  node: Node,
  schema: ProfileSchema,
  issues: string[],
  label: string,
): ValueType | "unknown" {
  const fail = (message: string): "unknown" => {
    issues.push(`${label}: ${message}`);
    return "unknown";
  };

  switch (node.kind) {
    case "literal":
      if (typeof node.value === "number") return "number";
      if (typeof node.value === "boolean") return "boolean";
      return "string";

    case "reference": {
      const [root, ...rest] = node.path;
      if (root !== "r" || !ALLOWED_ROOTS.has(root ?? "")) {
        return fail(`unknown root "${root ?? ""}"`);
      }
      const path = rest.join(".");

      if (rest.length === 2) {
        const [container, key] = rest as [string, string];
        const map = schema.nested.get(container);
        if (!map) return fail(`unknown field "r.${path}"`);
        const type = map.get(key);
        if (!type) return fail(`unknown field "r.${path}"`);
        return type;
      }
      if (rest.length !== 1) return fail(`unsupported field path "r.${path}"`);

      const field = rest[0] as string;
      const type = schema.fields.get(field);
      if (!type) {
        return fail(
          `unknown field "r.${field}" — not an aggregate field, a choice, or a derivation declared before this one`,
        );
      }
      return type;
    }

    case "not": {
      const operand = inferType(node.operand, schema, issues, label);
      if (operand !== "boolean" && operand !== "unknown")
        return fail(`"!" needs a boolean, got ${operand}`);
      return "boolean";
    }

    case "call": {
      const [haystack, needle] = node.args as [Node, Node];
      const haystackType = inferType(haystack, schema, issues, label);
      const needleType = inferType(needle, schema, issues, label);
      if (haystackType !== "string[]" && haystackType !== "unknown") {
        return fail(`has() needs an array field, got ${haystackType}`);
      }
      if (needleType !== "string" && needleType !== "unknown") {
        return fail(`has() needs a string as its second argument, got ${needleType}`);
      }
      return "boolean";
    }

    case "binary": {
      const left = inferType(node.left, schema, issues, label);
      const right = inferType(node.right, schema, issues, label);
      const unknown = left === "unknown" || right === "unknown";
      switch (node.operator) {
        case "&&":
        case "||":
          if (!unknown && (left !== "boolean" || right !== "boolean")) {
            return fail(`"${node.operator}" needs booleans, got ${left} and ${right}`);
          }
          return "boolean";
        case "===":
        case "!==":
          // Equality is allowed across number/string only when both sides exist; a mismatch such as
          // `r.sex === 1` is always false and therefore a version bug, not a valid condition.
          if (!unknown && left !== right)
            return fail(`"${node.operator}" compares ${left} with ${right}`);
          return "boolean";
        case ">=":
        case "<=":
        case ">":
        case "<":
          if (!unknown && (left !== "number" || right !== "number")) {
            return fail(`"${node.operator}" needs numbers, got ${left} and ${right}`);
          }
          return "boolean";
        case "+":
          if (!unknown && (left !== "number" || right !== "number")) {
            return fail(`"+" needs numbers, got ${left} and ${right}`);
          }
          return "number";
      }
    }
  }
}

/**
 * Every size limit, checked **before** any expression is parsed: an oversized expression is exactly
 * the work a hostile version wants us to do, so tokenizing it must never start (review finding,
 * second round). Returns issues; callers stop before compiling anything when it is non-empty.
 */
export function checkLimits(data: {
  rules?: { id?: string; logic?: unknown }[];
  engine?: {
    derivations?: { name?: string; logic?: unknown }[];
    cases?: {
      path?: ({ when?: unknown } | { else?: unknown })[];
      stage?: ({ when?: unknown } | { else?: unknown })[];
    };
  };
}): string[] {
  const issues: string[] = [];
  /**
   * Every expression is checked for the two things that must hold before anything is parsed: it has
   * to *be* a string, and it has to fit. A missing or non-string expression is a version error
   * (re-review finding 2) — it used to compile as `null` here and fail only at evaluation, i.e. on a
   * participant's request instead of at publication.
   */
  const check = (label: string, source: unknown, required = true) => {
    if (typeof source !== "string") {
      if (required) issues.push(`${label}: expression must be a string (got ${describe(source)})`);
      return;
    }
    if (source.length === 0) {
      if (required) issues.push(`${label}: expression is empty`);
      return;
    }
    if (source.length > MAX_EXPRESSION_LENGTH) {
      issues.push(`${label}: expression is longer than ${MAX_EXPRESSION_LENGTH} characters`);
    }
  };

  const derivations = data.engine?.derivations ?? [];
  if (derivations.length > MAX_DERIVATIONS) {
    issues.push(`engine.derivations: ${derivations.length} entries, limit ${MAX_DERIVATIONS}`);
  }
  for (const rule of data.rules ?? []) check(`rules[${rule.id ?? "?"}].logic`, rule.logic);
  derivations.forEach((derivation, index) => {
    check(`engine.derivations[${derivation.name ?? index}]`, derivation.logic);
  });
  // When a branch has a `when`, it must be a usable string: a `when` that is null or a number would
  // otherwise compile to nothing and the branch would match every profile. A branch with no `when`
  // at all is the version's `else`, which is legitimate — the seed ends both lists that way.
  (data.engine?.cases?.path ?? []).forEach((branch, index) => {
    if ("when" in branch) check(`engine.cases.path[${index}].when`, branch.when);
  });
  (data.engine?.cases?.stage ?? []).forEach((branch, index) => {
    if ("when" in branch) check(`engine.cases.stage[${index}].when`, branch.when);
  });
  return issues;
}

const describe = (value: unknown): string =>
  value === undefined ? "nothing" : value === null ? "null" : typeof value;

/** Checks the node limit and, optionally, that the expression is a boolean (after parsing). */
export function checkExpression(
  expression: CompiledExpression | null,
  schema: ProfileSchema,
  issues: string[],
  label: string,
  expected: "boolean" | "value",
): ValueType | "unknown" {
  if (!expression) return "unknown"; // the compile failure already produced an issue
  const nodes = countNodes(expression.ast);
  if (nodes > MAX_EXPRESSION_NODES) {
    issues.push(`${label}: expression has ${nodes} nodes, limit ${MAX_EXPRESSION_NODES}`);
    return "unknown";
  }
  const type = inferType(expression.ast, schema, issues, label);
  if (expected === "boolean" && type !== "boolean" && type !== "unknown") {
    issues.push(`${label}: expected a boolean, got ${type}`);
  }
  return type;
}

export interface VersionShape {
  engine?: { derivations?: { name?: string; logic?: string }[] };
  pathway?: { referralRules?: string[]; urgentRules?: string[] };
  planAssembly?: { phases?: number[] };
  basePlan?: Record<string, string[]>;
  rules: { id: string; phase?: number; logic?: string; advice?: string; condition?: string }[];
}

/**
 * Structural checks that are not about a single expression: unique ids, a referral list that
 * resolves to real rules of this version, derivations that do not shadow engine fields, and plan
 * structure the assembly actually understands.
 */
export function checkVersionShape(data: VersionShape): string[] {
  const issues: string[] = [];

  const ruleIds = new Set<string>();
  for (const rule of data.rules ?? []) {
    if (!rule.id) issues.push("rules[]: a rule has no id");
    else if (ruleIds.has(rule.id)) issues.push(`rules[${rule.id}]: duplicate rule id`);
    else ruleIds.add(rule.id);
    if (typeof rule.phase !== "number" || !Number.isInteger(rule.phase) || rule.phase < 0) {
      issues.push(`rules[${rule.id ?? "?"}]: phase must be a non-negative integer`);
    }
  }

  // The version states its referral rules. There is deliberately no fallback list in code.
  const referral = data.pathway?.referralRules;
  if (!Array.isArray(referral)) {
    issues.push("pathway.referralRules: required — the engine has no built-in referral list");
  } else {
    if (referral.length === 0) issues.push("pathway.referralRules: must not be empty");
    const seen = new Set<string>();
    for (const id of referral) {
      if (seen.has(id)) issues.push(`pathway.referralRules: "${id}" is listed twice`);
      seen.add(id);
      if (!ruleIds.has(id))
        issues.push(`pathway.referralRules: "${id}" is not a rule in this version`);
    }
  }

  // Urgency is a clinical claim as well: the version lists which referral rules are urgent.
  const urgent = data.pathway?.urgentRules;
  if (!Array.isArray(urgent)) {
    issues.push("pathway.urgentRules: required — the engine has no built-in urgency list");
  } else {
    for (const id of urgent) {
      if (!ruleIds.has(id))
        issues.push(`pathway.urgentRules: "${id}" is not a rule in this version`);
      else if (Array.isArray(referral) && !referral.includes(id)) {
        issues.push(`pathway.urgentRules: "${id}" is not in pathway.referralRules`);
      }
    }
  }

  const derivationNames = new Set<string>();
  const derivations = data.engine?.derivations ?? [];
  derivations.forEach((derivation, index) => {
    if (!derivation.name) {
      issues.push(`engine.derivations[${index}]: missing name`);
      return;
    }
    if (ENGINE_FIELDS.has(derivation.name)) {
      issues.push(`engine.derivations[${derivation.name}]: name collides with an engine field`);
    } else if (derivationNames.has(derivation.name)) {
      issues.push(`engine.derivations[${derivation.name}]: duplicate derivation name`);
    } else {
      derivationNames.add(derivation.name);
    }
  });

  const phases = data.planAssembly?.phases;
  if (!Array.isArray(phases)) {
    issues.push("planAssembly.phases: required");
  } else {
    for (const phase of phases) {
      if (!Number.isInteger(phase) || phase < 0 || phase > 3) {
        issues.push(`planAssembly.phases: ${String(phase)} is outside 0..3`);
      }
    }
    // Every phase that can appear in a plan needs a title, otherwise a plan item has no heading.
    const basePlan = data.basePlan ?? {};
    for (const phase of phases) {
      if (phase > 0 && !Array.isArray(basePlan[String(phase)])) {
        issues.push(`basePlan.${phase}: missing — planAssembly.phases includes it`);
      }
    }
  }

  return issues;
}

/** Throws `VersionValidationError` carrying every issue found. */
export function assertValidVersion(issues: string[]): void {
  if (issues.length > 0) {
    throw new VersionValidationError("assessment version failed schema validation", issues);
  }
}
