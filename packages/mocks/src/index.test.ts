import { describe, expect, it } from "vitest";
import { createHandlers } from "./handlers.js";
import { reviewerFixture } from "./index.js";

describe("msw mocks", () => {
  it("exposes health handlers for the contract paths", () => {
    const handlers = createHandlers();
    // health + the full review surface (invites, auth, consents, cases, attempts, comments, admin)
    expect(handlers.length).toBeGreaterThanOrEqual(14);
  });

  it("gives the mock reviewer review.comment only (no implied permissions)", () => {
    expect(reviewerFixture.permissions).toEqual(["review.comment"]);
  });
});
