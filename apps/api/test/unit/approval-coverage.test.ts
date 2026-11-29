import { describe, expect, it } from "vitest";
import { versionPayload } from "../../src/versions/seed-payload";
import { itemHashes } from "../../src/versions/item-hashes";

// Change one scalar without dropping its containing object or array.
function mutate(value: unknown): unknown {
  if (Array.isArray(value)) return [mutate(value[0]), ...value.slice(1)];
  if (value && typeof value === "object") {
    const [key, first] = Object.entries(value)[0]!;
    return { ...value, [key]: mutate(first) };
  }
  if (typeof value === "boolean") return !value;
  if (typeof value === "number") return value + 1;
  return String(value) + "!";
}

describe("approval coverage", () => {
  const payload = versionPayload();
  for (const [field, value] of Object.entries(payload)) {
    it(`covers ${field} according to the contract`, () => {
      const before = itemHashes(payload);
      const after = itemHashes({ ...payload, [field]: mutate(value) });
      if (field === "meta") expect(after).toEqual(before);
      else expect(Object.entries(after).some(([key, hash]) => before[key] !== hash)).toBe(true);
    });
  }
  it("binds the non-administrative meta fields", () => {
    expect(
      itemHashes({ ...payload, meta: { ...payload.meta, status: "different" } })["config:meta"],
    ).not.toBe(itemHashes(payload)["config:meta"]);
  });
  it.each(["remove question", "remove rule", "reorder dimensions"])(
    "invalidates the approved structure: %s",
    (edit) => {
      const approved = itemHashes(payload);
      const draft = structuredClone(payload);
      const dimensions = (draft.severity as { dimensions: { items: string[] }[] }).dimensions;
      if (edit === "remove question") dimensions[0]!.items.pop();
      if (edit === "remove rule") (draft.rules as unknown[]).pop();
      if (edit === "reorder dimensions") dimensions.reverse();
      const blocked = Object.entries(itemHashes(draft))
        .filter(([key, hash]) => approved[key] !== hash)
        .map(([key]) => key);
      expect(blocked).toContain(edit === "remove rule" ? "structure:rules" : "structure:severity");
    },
  );
  it("isolates referral membership from rule and other pathway approvals", () => {
    const pathway = payload.pathway as { referralRules: string[] };
    const before = itemHashes(payload);
    const after = itemHashes({
      ...payload,
      pathway: { ...pathway, referralRules: pathway.referralRules.slice(1) },
    });
    expect(Object.keys(after).filter((key) => after[key] !== before[key])).toEqual([
      "config:pathway.referralRules",
    ]);
  });
});

it("carries removal of a whole config field in the surviving manifest", () => {
  const payload = versionPayload();
  const { channels: _channels, ...without } = payload;
  expect(itemHashes(without)["structure:manifest"]).not.toBe(
    itemHashes(payload)["structure:manifest"],
  );
});

it("covers empty base plan phases even though they have no fine-grained key", () => {
  const a = itemHashes({ basePlan: {} });
  const b = itemHashes({ basePlan: { "1": [] } });
  expect(b).not.toEqual(a);
});
