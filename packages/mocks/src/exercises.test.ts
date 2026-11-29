import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { setupServer } from "msw/node";
import Ajv2020 from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import type { AssessmentVersionData } from "@masaha/assessment";
import { assessmentV1Data, MOCK_EXERCISE_VERSION } from "./fixtures.js";
import {
  createExerciseStore,
  createExercisesHandlers,
  type ExerciseMockContext,
} from "./exercises.js";

const origin = "http://localhost";
const csrf = "mock-csrf";
const server = setupServer();
const contract = parse(
  readFileSync(path.resolve(__dirname, "../../../contracts/openapi/masaha-v0.yaml"), "utf8"),
) as { components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
ajv.addSchema({ $id: "masaha", components: contract.components });
const conforms = (schema: string, body: unknown) =>
  expect(
    ajv.validate({ $ref: `masaha#/components/schemas/${schema}` }, body),
    `${schema}: ${JSON.stringify(ajv.errors)}`,
  ).toBe(true);
let actor: NonNullable<ReturnType<ExerciseMockContext["actor"]>> | null;
let settings: { timeZone: string; startedOn: string } | null;
let documentData = assessmentV1Data;
const client = (method: string, pathName: string, body?: unknown) =>
  fetch(`${origin}/api${pathName}`, {
    method,
    headers: { "content-type": "application/json", "x-masaha-csrf": csrf },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
beforeEach(() => {
  actor = {
    accountId: "participant",
    roles: ["user"],
    pendingConsents: [],
    guest: false,
    emailVerified: true,
  };
  settings = { timeZone: "Asia/Riyadh", startedOn: "2026-11-01" };
  documentData = assessmentV1Data;
  server.resetHandlers(
    ...createExercisesHandlers(createExerciseStore(), {
      baseUrl: `${origin}/api`,
      latency: 0,
      actor: () => actor,
      activeVersionId: () => MOCK_EXERCISE_VERSION,
      document: () => documentData,
      csrfValid: (request) => request.headers.get("x-masaha-csrf") === csrf,
      trackingSettings: () => settings,
      now: () => Date.parse("2026-11-28T09:00:00Z"),
    }),
  );
});

it("serves placeholder exercises and emergency tools with contract shapes", async () => {
  const libraryResponse = await client("GET", "/exercises");
  const library = await libraryResponse.json();
  expect(libraryResponse.status).toBe(200);
  conforms("ExerciseLibrary", library);
  expect(library.exercises.every((x: { available: boolean }) => !x.available)).toBe(true);
  const toolsResponse = await client("GET", "/emergency/tools");
  const tools = await toolsResponse.json();
  expect(toolsResponse.status).toBe(200);
  conforms("EmergencyTools", tools);
  expect(tools.tools.find((x: { kind: string }) => x.kind === "breathing").breathing).toBeNull();
});

it("refuses a placeholder session and malformed schema without storing a record", async () => {
  const result = await client("POST", "/exercises/sessions", {
    versionId: MOCK_EXERCISE_VERSION,
    exerciseKey: "exercise.breathing",
    startedAt: "2026-11-28T08:00:00Z",
    endedAt: "2026-11-28T08:01:00Z",
    completedSteps: 0,
  });
  const body = await result.json();
  expect(result.status).toBe(422);
  conforms("ContentKeyInvalidProblem", body);
  const malformed = await client("POST", "/emergency/uses", {
    versionId: MOCK_EXERCISE_VERSION,
    toolKey: "emergency.reminder",
    cravingBefore: 22,
    cravingAfter: null,
    startedAt: "bad",
    endedAt: "bad",
  });
  expect(malformed.status).toBe(400);
});

it("allows a consented guest to read emergency tools but not write a use", async () => {
  actor = {
    accountId: "guest",
    roles: ["user"],
    pendingConsents: [],
    guest: true,
    emailVerified: false,
  };
  const response = await client("GET", "/emergency/tools");
  expect(response.status).toBe(200);
  conforms("EmergencyTools", await response.json());
  const write = await client("POST", "/emergency/uses", {});
  expect(write.status).toBe(403);
  expect((await write.json()).code).toBe("EMAIL_VERIFICATION_REQUIRED");
});

it("keeps the stored preference when a later version stops offering the key", async () => {
  const content = assessmentV1Data as AssessmentVersionData & {
    emergency: { faithOptions: { key: string; title: string }[]; tools: unknown[] };
  };
  documentData = {
    ...content,
    emergency: {
      ...content.emergency,
      faithOptions: [...content.emergency.faithOptions, { key: "other-faith", title: "Other" }],
    },
  };
  const save = await client("PUT", "/participant/preferences", { faith: "other-faith" });
  expect(save.status).toBe(200);
  conforms("ParticipantPreferences", await save.json());
  documentData = assessmentV1Data;
  const read = await client("GET", "/participant/preferences");
  const result = await read.json();
  expect(read.status).toBe(200);
  conforms("ParticipantPreferences", result);
  expect(result).toMatchObject({ faith: "islam", storedFaithOffered: false });
});
