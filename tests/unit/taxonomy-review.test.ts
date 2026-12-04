import { describe, expect, it } from "vitest";
import { reviewSchema } from "@/lib/taxonomy-review";

/**
 * The taxonomy workbench used to force an admin to expand every subject and tick
 * individual boxes — 185 pending topics across 37 subjects is not a review, it
 * is data entry. `allPendingForCourseId` lets one click approve a whole course,
 * resolved server-side.
 *
 * These assertions pin the contract: either explicit ids OR a course scope, a
 * course scope that is a real uuid, and never a request that would silently
 * update nothing.
 */
const COURSE = "599509ae-c4c3-440a-9463-802a4efc7a0c";
const TOPIC = "4cad9d57-18a5-4fae-aa31-32faee44d8ed";

describe("taxonomy review schema", () => {
  it("accepts explicit ids", () => {
    const parsed = reviewSchema.safeParse({ entity: "topic", ids: [TOPIC], action: "approve" });
    expect(parsed.success).toBe(true);
  });

  it("accepts a course-wide scope without ids", () => {
    const parsed = reviewSchema.safeParse({
      entity: "topic",
      action: "approve",
      allPendingForCourseId: COURSE,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.allPendingForCourseId).toBe(COURSE);
  });

  it("rejects a request with neither ids nor a course scope", () => {
    expect(reviewSchema.safeParse({ entity: "topic", action: "approve" }).success).toBe(false);
    expect(reviewSchema.safeParse({ entity: "topic", ids: [], action: "approve" }).success).toBe(false);
  });

  it("rejects a course scope that is not a uuid", () => {
    expect(
      reviewSchema.safeParse({ entity: "subtopic", action: "approve", allPendingForCourseId: "all" })
        .success,
    ).toBe(false);
  });

  it("only allows the three reviewable entities and two actions", () => {
    expect(reviewSchema.safeParse({ entity: "subject", ids: [TOPIC], action: "approve" }).success).toBe(false);
    expect(reviewSchema.safeParse({ entity: "topic", ids: [TOPIC], action: "delete" }).success).toBe(false);
  });
});
