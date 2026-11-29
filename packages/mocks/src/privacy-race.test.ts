import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { createPrivacyHandlers, createPrivacyStore, type PrivacyMockContext } from "./privacy.js";

/**
 * GPT on #58: a privacy request that outlives its session must not act in the session that
 * replaced it — neither after an account switch nor after the SAME account signs back in (the
 * session generation advances). The binding is taken before the first await.
 */
const ORIGIN = "http://localhost";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

type Actor = ReturnType<PrivacyMockContext["actor"]>;
const as = (accountId: string): Actor => ({
  accountId,
  roles: ["user"],
  guest: false,
  emailVerified: true,
});

let actor: Actor;
let generation: number;
let deleted: string[];
let exported: string[];
const store = createPrivacyStore();

function serve(latency: number) {
  server.resetHandlers(
    ...createPrivacyHandlers(store, {
      baseUrl: `${ORIGIN}/api`,
      latency,
      deletionEnabled: true,
      actor: () => actor,
      sessionGeneration: () => generation,
      csrfValid: () => true,
      passwordOf: () => "right",
      exportFor: (accountId) => {
        exported.push(accountId);
        return {} as never;
      },
      deleteAccount: (accountId) => {
        deleted.push(accountId);
      },
    }),
  );
}

beforeEach(() => {
  actor = as("p1");
  generation = 1;
  deleted = [];
  exported = [];
  store.exports.clear();
  store.failures.clear();
});

/** A delete whose body stays open until `release` — the session changes in between. */
function heldDelete(body: unknown) {
  let release: () => void = () => undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      release = () => {
        controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
        controller.close();
      };
    },
  });
  const response = fetch(`${ORIGIN}/api/participant/account/delete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
  return { response, release: () => release() };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

for (const [label, change] of [
  ["another account signs in", () => ((actor = as("p2")), (generation += 1))],
  ["the same account signs back in", () => (generation += 1)],
] as const) {
  it(`a held delete (right password) does nothing when ${label}`, async () => {
    serve(0);
    const held = heldDelete({ confirm: true, password: "right" });
    await tick();
    change();
    held.release();
    expect((await held.response).status).toBe(401);
    expect(deleted).toEqual([]);
  });

  it(`a held delete (wrong password) charges no attempt when ${label}`, async () => {
    serve(0);
    const held = heldDelete({ confirm: true, password: "wrong" });
    await tick();
    change();
    held.release();
    expect((await held.response).status).toBe(401);
    expect(store.failures.size).toBe(0);
  });

  it(`an export in flight returns nothing when ${label}`, async () => {
    serve(40);
    const pending = fetch(`${ORIGIN}/api/participant/data-export`);
    await tick();
    change();
    expect((await pending).status).toBe(401);
    expect(exported).toEqual([]);
    expect(store.exports.size).toBe(0);
  });
}

it("an unchanged session still deletes and exports (the binding is not over-strict)", async () => {
  serve(0);
  expect((await fetch(`${ORIGIN}/api/participant/data-export`)).status).toBe(200);
  expect(exported).toEqual(["p1"]);
  const held = heldDelete({ confirm: true, password: "right" });
  await tick();
  held.release();
  expect((await held.response).status).toBe(204);
  expect(deleted).toEqual(["p1"]);
});
