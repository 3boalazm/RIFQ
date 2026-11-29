/** Partition the version document, not the lossy projection used for review comments. */
export function approvalItems(payload: Record<string, unknown>): Map<string, unknown> {
  const items = new Map<string, unknown>();
  const put = (key: string, value: unknown) => {
    if (items.has(key)) throw new Error(`duplicate approval key: ${key}`);
    items.set(key, value);
  };
  const object = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  for (const [field, value] of Object.entries(payload)) {
    const start = items.size;
    if (field === "meta" && object(value)) {
      const { name: _id, ...metadata } = value;
      put("config:meta", metadata);
      continue;
    }
    const config = (rest: unknown) => put(`config:${field}`, rest);
    if (field === "pathway" && object(value)) {
      const { referralRules, urgentRules, ...rest } = value;
      if (referralRules !== undefined) put("config:pathway.referralRules", referralRules);
      if (urgentRules !== undefined) put("config:pathway.urgentRules", urgentRules);
      config(rest);
    } else if ((field === "severity" || field === "impact") && object(value)) {
      const group = field === "severity" ? "dimensions" : "domains";
      const entries = value[group];
      if (!Array.isArray(entries)) {
        config(value);
        continue;
      }
      config({
        ...value,
        [group]: entries.map((entry) => {
          if (!object(entry) || !Array.isArray(entry.items)) return entry;
          const { items: questions, ...rest } = entry;
          questions.forEach((q, i) => put(`item:${field}.${entry.key}.q${i + 1}`, q));
          return rest;
        }),
      });
    } else if (
      (field === "icdPattern" || field === "moralIncongruence") &&
      object(value) &&
      Array.isArray(value.items)
    ) {
      const { items: questions, ...rest } = value;
      if (field === "icdPattern") {
        for (const q of questions) {
          if (!object(q)) throw new Error("invalid icdPattern item");
          put(`item:icd.${q.key}`, q);
        }
      } else questions.forEach((q, i) => put(`item:moral.q${i + 1}`, q));
      config(rest);
    } else if (field === "rules" && Array.isArray(value)) {
      for (const rule of value) {
        if (!object(rule)) throw new Error("invalid rule");
        const { advice, ...body } = rule;
        put(`rule:${rule.id}`, body);
        if (advice !== undefined) put(`advice:${rule.id}`, advice);
      }
    } else if (field === "consents" && Array.isArray(value)) {
      for (const consent of value) {
        if (!object(consent)) throw new Error("invalid consent");
        put(`text:consent.${consent.consentKey}`, consent);
      }
    } else if ((field === "thresholds" || field === "stages") && object(value)) {
      for (const [key, item] of Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
        put(`${field === "stages" ? "stage" : "threshold"}:${key}`, item);
    } else if (field === "planPhases" && Array.isArray(value)) {
      value.forEach((phase, i) => put(`phase:${i}`, phase));
    } else if (field === "basePlan" && object(value)) {
      const emptyPhases: string[] = [];
      for (const [phase, plan] of Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (!Array.isArray(plan)) throw new Error("invalid basePlan phase");
        if (!plan.length) emptyPhases.push(phase);
        plan.forEach((entry, i) => put(`plan:basePlan.${phase}.${i + 1}`, entry));
      }
      if (emptyPhases.length) config(Object.fromEntries(emptyPhases.map((phase) => [phase, []])));
    } else {
      config(value);
      continue;
    }
    if (field !== "pathway")
      put(
        `structure:${field}`,
        Array.from(items.keys())
          .slice(start)
          .filter((key) => !key.startsWith("config:")),
      );
  }
  put("structure:manifest", [...items.keys()].sort());
  return items;
}

type ApprovalType =
  | "item"
  | "rule"
  | "advice"
  | "stage"
  | "threshold"
  | "text"
  | "config"
  | "structure";
export function approvalType(key: string): ApprovalType {
  const prefix = key.split(":")[0];
  return (prefix === "phase" || prefix === "plan" ? "text" : prefix) as ApprovalType;
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => equalJson(v, b[i]));
  return (
    record(a) &&
    record(b) &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && equalJson(a[k], b[k]))
  );
}
export function diffHashes(
  before: Record<string, string>,
  after: Record<string, string>,
  fromDoc: Record<string, unknown>,
  toDoc: Record<string, unknown>,
) {
  const from = approvalItems(fromDoc),
    to = approvalItems(toDoc);
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return keys
    .filter((k) => before[k] !== after[k])
    .map((itemKey) => {
      const itemType = approvalType(itemKey),
        fromItemHash = before[itemKey],
        toItemHash = after[itemKey];
      if (fromItemHash === undefined)
        return {
          itemKey,
          itemType,
          change: "added" as const,
          fromItemHash: null,
          toItemHash: toItemHash!,
        };
      if (toItemHash === undefined)
        return { itemKey, itemType, change: "removed" as const, fromItemHash, toItemHash: null };
      const a = from.get(itemKey),
        b = to.get(itemKey);
      const fields =
        record(a) && record(b)
          ? [...new Set([...Object.keys(a), ...Object.keys(b)])]
              .filter((k) => !equalJson(a[k], b[k]))
              .sort()
          : [];
      return {
        itemKey,
        itemType,
        change: "changed" as const,
        fromItemHash,
        toItemHash,
        ...(fields.length ? { fields } : {}),
      };
    });
}
