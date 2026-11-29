import {
  PARTICIPANT_REQUIRED_CONSENTS,
  REQUIRED_CONSENTS,
  type ConsentDefinition,
} from "./consent-policy.js";
import { buildQuestionnaire, resolveWording } from "./questionnaire.js";
import { compileVersion } from "./engine.js";
import { VersionValidationError } from "./errors.js";
import type { AssessmentVersionData, Wording } from "./types.js";

/** Draft/publish checks shared by the real and mock editors. The interpreter is authoritative
 * about rule syntax/types; the editor additionally checks the content those rules point at. */
export function validateDocument(
  document: unknown,
  history: readonly Omit<ConsentDefinition, "required">[] = [],
) {
  const errors: { code: string; message: string; itemKey?: string }[] = [];
  const invalid = (key: string) =>
    errors.push({ code: "INVALID_VERSION", message: `Invalid ${key}`, itemKey: key });
  try {
    const data = document as AssessmentVersionData;
    compileVersion(data);
    const texts = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === "string");
    for (const [name, groups] of [
      ["severity", data.severity?.dimensions],
      ["impact", data.impact?.domains],
    ] as const) {
      if (
        !Array.isArray(groups) ||
        !groups.length ||
        groups.some(
          (g) =>
            !g ||
            typeof g.key !== "string" ||
            !g.key ||
            typeof g.title !== "string" ||
            !texts(g.items),
        )
      )
        invalid(`structure:${name}`);
    }
    if (
      !Array.isArray(data.icdPattern?.items) ||
      data.icdPattern.items.some(
        (q) => !q || typeof q.key !== "string" || typeof q.text !== "string",
      )
    )
      invalid("structure:icdPattern");
    if (!texts(data.moralIncongruence?.items)) invalid("structure:moralIncongruence");
    if (
      !Array.isArray(data.consents) ||
      !data.consents.length ||
      data.consents.some(
        (c) =>
          !c ||
          typeof c.consentKey !== "string" ||
          typeof c.textVersion !== "string" ||
          typeof c.title !== "string" ||
          typeof c.body !== "string" ||
          !c.consentKey.trim() ||
          !c.textVersion.trim() ||
          !c.title.trim() ||
          !c.body.trim() ||
          typeof c.required !== "boolean",
      )
    )
      invalid("structure:consents");
    if (Array.isArray(data.consents)) {
      // The required sets come from the roles AND the participant path: a version that drops the
      // participant privacy notice leaves every participant with a 409 it can never satisfy.
      const required = new Set([
        ...Object.values(REQUIRED_CONSENTS).flat(),
        ...PARTICIPANT_REQUIRED_CONSENTS,
      ]);
      const current = new Map<string, ConsentDefinition>();
      for (const c of data.consents) {
        if (!c) continue;
        current.set(c.consentKey, c);
        required.delete(c.consentKey);
      }
      for (const key of required)
        errors.push({
          code: "MISSING_CONSENT",
          message: `Missing required consent ${key}`,
          itemKey: "structure:consents",
        });
      for (const old of history) {
        const c = current.get(old.consentKey);
        if (
          c &&
          c.textVersion === old.textVersion &&
          (c.title !== old.title || c.body !== old.body)
        )
          errors.push({
            code: "CONSENT_VERSION_REUSED",
            message: `Changed wording requires a new textVersion: ${c.consentKey}`,
            itemKey: `text:consent.${c.consentKey}`,
          });
      }
    }
    const record = (v: unknown): v is Record<string, unknown> =>
      typeof v === "object" && v !== null && !Array.isArray(v);
    const answers = (v: unknown, keys: string[]) =>
      record(v) &&
      keys.every((k) => Object.hasOwn(v, k)) &&
      Object.values(v).every((n) => typeof n === "number" && Number.isFinite(n));
    if (
      !Array.isArray(data.demoCases) ||
      data.demoCases.some(
        (c) =>
          !record(c) ||
          typeof c.n !== "string" ||
          !c.n.trim() ||
          !answers(
            c.a,
            data.severity.dimensions.map((d) => d.key),
          ) ||
          !answers(
            c.b,
            data.impact.domains.map((d) => d.key),
          ) ||
          !Number.isFinite(c.c) ||
          !Number.isFinite(c.m) ||
          !record(c.sel) ||
          Object.values(c.sel).some((v) => typeof v !== "string") ||
          !record(c.multi) ||
          Object.values(c.multi).some((v) => !texts(v)),
      )
    )
      invalid("config:demoCases");
    // The participant questionnaire is built from this document, so it is validated here too: a
    // published version that cannot produce one would let a participant start an attempt that the
    // server cannot even render (found in review: a scale item with no scale was published happily
    // and failed at start, after the attempt and its audit row were written). Both sexes, because a
    // `{m, f}` wording resolved for one sex must never be the only one that works.
    for (const sex of ["m", "f"]) {
      let items;
      try {
        items = buildQuestionnaire(data, sex);
      } catch (e) {
        errors.push({
          code: "INVALID_QUESTIONNAIRE",
          message: e instanceof Error ? e.message : "Invalid questionnaire",
          itemKey: "structure:questionnaire",
        });
        break;
      }
      // Every participant item and option must carry real text (D34): an empty stem, or an
      // option with no label, is refused at publication rather than served to a participant.
      for (const item of items) {
        if (!item.text.trim()) {
          errors.push({
            code: "INVALID_QUESTIONNAIRE",
            message: `Questionnaire item ${item.itemKey} has no text`,
            itemKey: "structure:questionnaire",
          });
        }
        for (const option of item.options ?? []) {
          if (!option.label.trim()) {
            errors.push({
              code: "INVALID_QUESTIONNAIRE",
              message: `Questionnaire item ${item.itemKey} has an option (${option.value}) with no label`,
              itemKey: "structure:questionnaire",
            });
          }
        }
      }
    }
    errors.push(...participantServingIssues(data));
    const phases = new Set(data.planAssembly?.phases);
    for (const phase of phases)
      if (typeof data.planPhases?.[phase] !== "string")
        errors.push({
          code: "MISSING_PHASE",
          message: `Missing phase ${phase}`,
          itemKey: "structure:planPhases",
        });
    for (const rule of data.rules) {
      if (!phases.has(rule.phase))
        errors.push({
          code: "MISSING_PHASE",
          message: `Unknown phase ${rule.phase}`,
          itemKey: `rule:${rule.id}`,
        });
      if (
        typeof rule.advice !== "string" ||
        typeof rule.title !== "string" ||
        typeof rule.condition !== "string"
      )
        invalid(`rule:${rule.id}`);
    }
  } catch (e) {
    const issues = e instanceof VersionValidationError ? e.issues : ["Invalid assessment document"];
    for (const message of issues) errors.push({ code: "INVALID_VERSION", message });
  }
  return { ok: errors.length === 0, errors, warnings: [] };
}

type Issue = { code: string; message: string; itemKey?: string };

/**
 * The stages the engine can emit for this version, read from the COMPILED branches that
 * `resolveStage` walks: `compileVersion` keeps only branches with a condition (an unconditional
 * branch compiles to nothing), so each yields its `value` (1 when it has none) and the stage-1
 * fallback is always reachable. Declared `value`/`else` entries are added too, so a declared stage
 * is never left unchecked. Throws what `compileVersion` throws for a version that does not compile.
 */
export function emittableStages(data: AssessmentVersionData): string[] {
  const stages = new Set<string>(["1"]);
  for (const branch of data.engine?.cases?.stage ?? []) {
    const declared = branch.value ?? branch.else;
    if (declared !== undefined) stages.add(String(declared));
  }
  for (const branch of compileVersion(data).stageCases) {
    if (branch.when) stages.add(String(branch.value ?? 1));
  }
  return [...stages];
}

/** The age-band code reserved for the under-18 choice; never an adult band, in any case. */
const RESERVED_UNDER_18 = "under-18";

/**
 * Everything the participant flow serves from a version (contract 0.8.0-draft, D34/D36): the gate
 * stems; canonical gate codes (non-blank, no surrounding whitespace, no repeats — the audience
 * offers them verbatim and start must accept every one); a label for every code and for under-18;
 * and a name for every stage the engine can emit, including the implicit stage-1 fallback.
 * Publication refuses a version with any issue, and participants-mode readiness refuses an
 * already-published active version with any issue, so the flow is never enabled on one.
 */
export function participantServingIssues(data: AssessmentVersionData): Issue[] {
  const issues: Issue[] = [];
  const fail = (message: string) =>
    issues.push({ code: "INVALID_QUESTIONNAIRE", message, itemKey: "structure:questionnaire" });
  const nonBlank = (v: unknown): v is string => typeof v === "string" && !!v.trim();
  const audience = data.audience;
  if (!audience) {
    // A version with NO audience block cannot start any valid attempt.
    fail("Questionnaire gate audience block is missing");
  } else {
    const gateChoices = (value: unknown, what: string): void => {
      if (!Array.isArray(value) || value.length === 0) {
        fail(`Questionnaire gate ${what} has no declared choices`);
        return;
      }
      if (value.some((entry) => !nonBlank(entry))) {
        fail(`Questionnaire gate ${what} has a blank choice`);
      } else if (value.some((entry) => entry !== (entry as string).trim())) {
        fail(`Questionnaire gate ${what} has a choice with surrounding whitespace`);
      }
      if (new Set(value).size !== value.length) fail(`Questionnaire gate ${what} repeats a choice`);
    };
    // The audience offers ageBands as the adult list; start refuses the reserved code with 403.
    if (
      Array.isArray(audience.ageBands) &&
      audience.ageBands.some(
        (band) => typeof band === "string" && band.trim().toLowerCase() === RESERVED_UNDER_18,
      )
    ) {
      fail("Questionnaire gate ageBands uses the reserved under-18 code");
    }
    gateChoices(audience.sex, "sex");
    gateChoices(audience.ageBands, "ageBands");
    if (!nonBlank(audience.sexQuestion)) fail("Questionnaire gate sex question has no text");
    if (!nonBlank(audience.ageQuestion)) fail("Questionnaire gate age question has no text");
    const sexLabels = audience.sexLabels ?? {};
    for (const code of audience.sex ?? []) {
      if (!nonBlank(sexLabels[code])) fail(`Audience sex ${code} has no label`);
    }
    const ageBandLabels = audience.ageBandLabels ?? {};
    for (const band of audience.ageBands ?? []) {
      if (!nonBlank(ageBandLabels[band])) fail(`Audience age band ${band} has no label`);
    }
    // getParticipantAudience always returns the under-18 choice with its label.
    if (!nonBlank(audience.under18Label)) fail("Audience under-18 has no label");
  }
  // A self-guided result names its stage verbatim from the pinned version (`stages[stage][1]`),
  // resolved by the attempt's sex with `resolveWording` — the same resolver the result uses — so
  // the name is checked for every declared sex and for an attempt with none.
  let stages: string[] = [];
  try {
    stages = emittableStages(data);
  } catch {
    issues.push({
      code: "UNKNOWN_STAGE",
      message: "Stage rules do not compile",
      itemKey: "structure:stages",
    });
  }
  const sexes: (string | undefined)[] = [undefined, ...(audience?.sex ?? [])];
  for (const stage of stages) {
    const entry = data.stages?.[stage];
    const where = { code: "UNKNOWN_STAGE", itemKey: "structure:stages" };
    if (!Array.isArray(entry)) issues.push({ ...where, message: `Missing stage ${stage}` });
    else if (!sexes.every((sex) => resolvesToText(entry[1], sex)))
      issues.push({ ...where, message: `Stage ${stage} has no name` });
  }

  // ARENA-007: tracking publication rule. A version published for participants must have
  // non-empty triggers and channels, every key must be unique and match TrackingKey pattern
  // (^[a-z0-9][a-z0-9_.-]{0,63}$), and every title and counterAction must be non-blank.
  // This is checked here so it applies to both publish and readiness.
  const trackingKeyPattern = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
  const triggers = Array.isArray(data.triggers) ? data.triggers : [];
  const channels = Array.isArray(data.channels) ? data.channels : [];

  if (triggers.length === 0) {
    issues.push({
      code: "TRACKING_EMPTY",
      message: "Tracking triggers must be non-empty for participant flow",
      itemKey: "structure:tracking.triggers",
    });
  } else {
    const triggerKeys = new Set<string>();
    for (const [index, trigger] of triggers.entries()) {
      if (!trigger || typeof trigger !== "object") {
        issues.push({
          code: "TRACKING_INVALID",
          message: "Tracking trigger is not an object",
          itemKey: "structure:tracking.triggers",
        });
        continue;
      }
      const key = String((trigger as Record<string, unknown>).key ?? "");
      const title = String((trigger as Record<string, unknown>).title ?? "");

      if (!trackingKeyPattern.test(key)) {
        issues.push({
          code: "TRACKING_INVALID_KEY",
          message: `Tracking trigger #${index} key does not match TrackingKey`,
          itemKey: "structure:tracking.triggers",
        });
      } else if (triggerKeys.has(key)) {
        issues.push({
          code: "TRACKING_DUPLICATE_KEY",
          message: `Tracking trigger #${index} key is duplicated`,
          itemKey: "structure:tracking.triggers",
        });
      } else {
        triggerKeys.add(key);
      }

      if (!title.trim()) {
        issues.push({
          code: "TRACKING_BLANK_TITLE",
          message: `Tracking trigger #${index} has a blank title`,
          itemKey: "structure:tracking.triggers",
        });
      }
    }
  }

  if (channels.length === 0) {
    issues.push({
      code: "TRACKING_EMPTY",
      message: "Tracking channels must be non-empty for participant flow",
      itemKey: "structure:tracking.channels",
    });
  } else {
    const channelKeys = new Set<string>();
    for (const [index, channel] of channels.entries()) {
      if (!channel || typeof channel !== "object") {
        issues.push({
          code: "TRACKING_INVALID",
          message: "Tracking channel is not an object",
          itemKey: "structure:tracking.channels",
        });
        continue;
      }
      const key = String((channel as Record<string, unknown>).key ?? "");
      const title = String((channel as Record<string, unknown>).title ?? "");
      const counterAction = String((channel as Record<string, unknown>).counterAction ?? "");

      if (!trackingKeyPattern.test(key)) {
        issues.push({
          code: "TRACKING_INVALID_KEY",
          message: `Tracking channel #${index} key does not match TrackingKey`,
          itemKey: "structure:tracking.channels",
        });
      } else if (channelKeys.has(key)) {
        issues.push({
          code: "TRACKING_DUPLICATE_KEY",
          message: `Tracking channel #${index} key is duplicated`,
          itemKey: "structure:tracking.channels",
        });
      } else {
        channelKeys.add(key);
      }

      if (!title.trim()) {
        issues.push({
          code: "TRACKING_BLANK_TITLE",
          message: `Tracking channel #${index} has a blank title`,
          itemKey: "structure:tracking.channels",
        });
      }

      if (!counterAction.trim()) {
        issues.push({
          code: "TRACKING_BLANK_ACTION",
          message: `Tracking channel #${index} has a blank counterAction`,
          itemKey: "structure:tracking.channels",
        });
      }
    }
  }

  issues.push(...exerciseEmergencyIssues(data));
  return issues;
}

/** The 0.11 content rule is conditional: legacy versions without either list remain serveable. */
function exerciseEmergencyIssues(data: AssessmentVersionData): Issue[] {
  const issues: Issue[] = [];
  const keyPattern = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
  const object = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  const nonblank = (v: unknown): v is string => typeof v === "string" && !!v.trim();
  const fail = (list: string, index: number, reason: string) =>
    issues.push({
      code: "CONTENT_INVALID",
      message: `${list} item #${index} ${reason}`,
      itemKey: `structure:${list}`,
    });
  const validateSteps = (
    steps: unknown,
    list: string,
    index: number,
    min: number,
    max: number,
  ): boolean => {
    if (!Array.isArray(steps) || steps.length < min || steps.length > max) {
      fail(list, index, "has an invalid number of steps");
      return false;
    }
    steps.forEach((step, stepIndex) => {
      if (!object(step) || !(step.text === null || nonblank(step.text)))
        fail(list, index, `step #${stepIndex} has invalid text`);
    });
    return true;
  };
  const uniqueKeys = (items: unknown[], list: string): void => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      const key = object(item) && typeof item.key === "string" ? item.key : "";
      if (!keyPattern.test(key)) fail(list, index, "has an invalid key");
      else if (seen.has(key)) fail(list, index, "duplicates a key");
      else seen.add(key);
      if (!object(item) || !nonblank(item.title)) fail(list, index, "has a blank title");
    });
  };

  if (data.exercises !== undefined) {
    if (!Array.isArray(data.exercises)) fail("exercises", 0, "list is invalid");
    else {
      uniqueKeys(data.exercises, "exercises");
      data.exercises.forEach((v, i) => {
        if (!object(v)) {
          fail("exercises", i, "is not an object");
          return;
        }
        validateSteps(v.steps, "exercises", i, 1, 50);
        if (
          !(
            v.timerSeconds === null ||
            (Number.isInteger(v.timerSeconds) &&
              Number(v.timerSeconds) >= 1 &&
              Number(v.timerSeconds) <= 7200)
          )
        )
          fail("exercises", i, "has an invalid timer");
      });
    }
  }
  if (data.emergency !== undefined) {
    if (!object(data.emergency)) fail("emergency", 0, "content is invalid");
    else {
      const emergency = data.emergency;
      const options = emergency.faithOptions;
      const tools = emergency.tools;
      if (!Array.isArray(options) || options.length === 0)
        fail("faithOptions", 0, "list is empty or invalid");
      else {
        uniqueKeys(options, "faithOptions");
        if (!options.some((v) => object(v) && v.key === "islam"))
          fail("faithOptions", 0, "does not contain the default option");
      }
      if (!Array.isArray(tools) || tools.length === 0)
        fail("emergency.tools", 0, "list is empty or invalid");
      else {
        uniqueKeys(tools, "emergency.tools");
        const kinds = new Set<string>();
        let reminders = 0;
        tools.forEach((value, index) => {
          if (!object(value)) {
            fail("emergency.tools", index, "is not an object");
            return;
          }
          const kind = typeof value.kind === "string" ? value.kind : "";
          if (kinds.has(kind)) fail("emergency.tools", index, "repeats a kind");
          kinds.add(kind);
          if (kind === "reminder") {
            reminders += 1;
            if (!Array.isArray(value.steps) || value.steps.length !== 0)
              fail("emergency.tools", index, "reminder must have no steps");
          } else if (kind === "faith") {
            if (value.steps !== undefined)
              fail("emergency.tools", index, "faith tool must not have its own steps");
            const variants = object(value.faithVariants) ? value.faithVariants : {};
            if (Array.isArray(options))
              options.forEach((option, optionIndex) => {
                if (object(option) && typeof option.key === "string") {
                  const variant = variants[option.key];
                  if (
                    !object(variant) ||
                    !validateSteps(variant.steps, "emergency.tools", index, 1, 50)
                  )
                    fail(
                      "emergency.tools",
                      index,
                      `has no valid faith variant for option #${optionIndex}`,
                    );
                }
              });
            const offeredKeys = new Set(
              Array.isArray(options)
                ? options.filter(object).map((option) => String(option.key))
                : [],
            );
            for (const [variantIndex, [variantKey, variant]] of Object.entries(
              variants,
            ).entries()) {
              if (!offeredKeys.has(variantKey))
                fail(
                  "emergency.tools",
                  index,
                  `faith variant #${variantIndex} has no matching option`,
                );
              if (!object(variant))
                fail("emergency.tools", index, `faith variant #${variantIndex} is invalid`);
            }
          } else if (kind === "breathing") {
            validateSteps(value.steps, "emergency.tools", index, 0, 50);
            if (value.breathing !== null) {
              const breathing = value.breathing;
              if (
                !object(breathing) ||
                !Array.isArray(breathing.phases) ||
                breathing.phases.length < 1 ||
                breathing.phases.length > 8 ||
                !Number.isInteger(breathing.cycles) ||
                Number(breathing.cycles) < 1 ||
                Number(breathing.cycles) > 60
              )
                fail("emergency.tools", index, "has invalid breathing settings");
              else
                breathing.phases.forEach((phase, phaseIndex) => {
                  if (
                    !object(phase) ||
                    !keyPattern.test(typeof phase.key === "string" ? phase.key : "") ||
                    !nonblank(phase.title) ||
                    !Number.isInteger(phase.seconds) ||
                    Number(phase.seconds) < 1 ||
                    Number(phase.seconds) > 60
                  )
                    fail("emergency.tools", index, `breathing phase #${phaseIndex} is invalid`);
                });
            }
          } else if (kind === "focusGame" || kind === "approachAvoidance") {
            validateSteps(value.steps, "emergency.tools", index, 0, 50);
          } else fail("emergency.tools", index, "has an unsupported kind");
        });
        if (reminders !== 1) fail("emergency.tools", 0, "must contain exactly one reminder");
      }
    }
  }
  const rawArticles = (data as unknown as Record<string, unknown>).articles;
  if (rawArticles !== undefined) {
    if (!Array.isArray(rawArticles)) fail("articles", 0, "list is invalid");
    else {
      uniqueKeys(rawArticles, "articles");
      const rawEmergency = (data as unknown as Record<string, unknown>).emergency;
      const rawOptions =
        object(rawEmergency) && Array.isArray(rawEmergency.faithOptions)
          ? rawEmergency.faithOptions
          : [];
      const offeredFaithKeys = new Set(
        rawOptions.filter(object).map((option) => String(option.key)),
      );
      const languagePattern = /^[a-z]{2}$/;
      rawArticles.forEach((value, index) => {
        if (!object(value)) {
          fail("articles", index, "is not an object");
          return;
        }
        if (typeof value.language !== "string" || !languagePattern.test(value.language))
          fail("articles", index, "has an invalid language");
        if (
          !(
            value.stage === null ||
            (Number.isInteger(value.stage) && Number(value.stage) >= 1 && Number(value.stage) <= 3)
          )
        )
          fail("articles", index, "has an invalid stage");
        if (
          !Number.isInteger(value.readingMinutes) ||
          Number(value.readingMinutes) < 1 ||
          Number(value.readingMinutes) > 10
        )
          fail("articles", index, "has invalid reading minutes");
        if (
          !(
            value.faith === null ||
            (typeof value.faith === "string" && offeredFaithKeys.has(value.faith))
          )
        )
          fail("articles", index, "has an unoffered faith option");
        if (
          !Array.isArray(value.paragraphs) ||
          value.paragraphs.length < 1 ||
          value.paragraphs.length > 40
        ) {
          fail("articles", index, "has an invalid number of paragraphs");
        } else {
          value.paragraphs.forEach((paragraph, paragraphIndex) => {
            if (
              !(
                paragraph === null ||
                (nonblank(paragraph) && (paragraph as string).length <= 2000)
              )
            )
              fail("articles", index, `paragraph #${paragraphIndex} is invalid`);
          });
        }
      });
    }
  }
  return issues;
}

/** A wording the result renderer resolves (for this sex) to non-blank text. */
function resolvesToText(value: unknown, sex: string | undefined): boolean {
  if (typeof value !== "string" && (value === null || typeof value !== "object")) return false;
  const text: unknown = resolveWording(value as Wording, sex);
  return typeof text === "string" && text.trim().length > 0;
}
