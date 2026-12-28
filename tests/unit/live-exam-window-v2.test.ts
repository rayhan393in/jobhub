import { describe, expect, it } from "vitest";
import { routineDayWindowV2 } from "@/lib/exams/window-v2";

describe("staged V2 window", () => {
  it("maps 6:00 pm, 9:30 pm and 10:30 pm Dhaka to the right instants", () => {
    const window = routineDayWindowV2("2026-12-04", 60);
    expect(new Date(window.startsAt).toISOString()).toBe("2026-12-04T12:00:00.000Z");
    expect(new Date(window.endsAt).toISOString()).toBe("2026-12-04T15:30:00.000Z");
    expect(window.resultReleaseAt).toBe("2026-12-04T16:30:00.000Z");
  });
  it("waits for a longer individual sitting and validates inputs", () => {
    expect(routineDayWindowV2("2026-12-04", 120).resultReleaseAt).toBe("2026-12-04T17:30:00.000Z");
    expect(() => routineDayWindowV2("2026-02-31", 60)).toThrow();
    expect(() => routineDayWindowV2("2026-12-04", 0)).toThrow();
  });
});
