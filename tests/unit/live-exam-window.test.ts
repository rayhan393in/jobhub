import { describe, expect, it } from "vitest";
import {
  LIVE_EXAM_CLOSES_AT, LIVE_EXAM_OPENS_AT, LIVE_EXAM_RESULT_DELAY_MINUTES,
  LIVE_EXAM_RULE_LABEL, routineDayWindow,
} from "@/lib/exams/window";

/**
 * The live exam opens at 5 PM Dhaka and closes its entry window at 9:30 PM.
 * `jh_routine_day_timing` in the database returns the same instants; these
 * assertions pin the browser-side mirror so a stray "21:00" cannot creep back
 * into the admin panel.
 */
describe("live exam window", () => {
  it("opens 17:00 and closes 21:30 Dhaka", () => {
    expect(LIVE_EXAM_OPENS_AT).toBe("17:00");
    expect(LIVE_EXAM_CLOSES_AT).toBe("21:30");
    expect(LIVE_EXAM_RESULT_DELAY_MINUTES).toBe(30);
    expect(LIVE_EXAM_RULE_LABEL).toBe("17:00–21:30 Asia/Dhaka");
  });

  it("maps a routine day to 11:00Z–15:30Z on 1 December 2026", () => {
    const win = routineDayWindow("2026-12-01");
    expect(new Date(win.startsAt).toISOString()).toBe("2026-12-01T11:00:00.000Z");
    expect(new Date(win.endsAt).toISOString()).toBe("2026-12-01T15:30:00.000Z");
    expect(new Date(win.resultReleaseAt).toISOString()).toBe("2026-12-01T16:00:00.000Z");
    expect(win.durationMinutes).toBe(60);
  });

  it("keeps a 60-minute sitting inside the 4.5-hour entry window", () => {
    const win = routineDayWindow("2026-12-02");
    const span = new Date(win.endsAt).getTime() - new Date(win.startsAt).getTime();
    expect(span / 60_000).toBe(270);
    expect(win.durationMinutes).toBeLessThan(span / 60_000);
  });

  it("releases results after the entry window, never before", () => {
    const win = routineDayWindow("2027-02-28");
    expect(new Date(win.resultReleaseAt).getTime()).toBeGreaterThan(new Date(win.endsAt).getTime());
    expect(new Date(win.resultReleaseAt).toISOString()).toBe("2027-02-28T16:00:00.000Z");
  });
});
