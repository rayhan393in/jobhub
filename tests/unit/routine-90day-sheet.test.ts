import { describe, expect, it } from "vitest";
import {
  GRID_SLOTS,
  DAILY_STUDY_MINUTES,
  gridSlotFor,
  phaseForDay,
  PHASES,
} from "@/lib/routine-day-lines";

/**
 * The 90-day sheet puts each published row into one of three columns. If the
 * slot labels ever change, rows would silently vanish from the grid (the
 * component renders nothing for an unknown slot), so the mapping is pinned.
 */
describe("gridSlotFor", () => {
  it("maps the three study slots to their pillars", () => {
    expect(gridSlotFor("P1 Main · সকাল ৭:০০–৯:৩০")).toBe("p1");
    expect(gridSlotFor("P2 Second · সকাল ১০:০০–১১:১৫")).toBe("p2");
    expect(gridSlotFor("P3/P4 Third · বিকাল ৫:০০–৫:৪৫")).toBe("p3");
  });

  it("keeps any non-study block out of the three study columns", () => {
    // The approved plan has no MCQ column at all; an older plan's leftover
    // label (or junk input) must fall through instead of inventing a column.
    expect(gridSlotFor("MCQ ও ভুল বিশ্লেষণ · রাত ৮:০০–৮:৫০")).toBeNull();
    expect(gridSlotFor(null)).toBeNull();
    expect(gridSlotFor("")).toBeNull();
  });

  it("does not confuse P3/P4 with P2", () => {
    expect(GRID_SLOTS.map((slot) => slot.slot)).toEqual(["p1", "p2", "p3"]);
    expect(gridSlotFor("P3/P4 Third · যেকোনো সময়")).toBe("p3");
  });
});

describe("phaseForDay", () => {
  it("covers all 90 days exactly once", () => {
    for (let day = 1; day <= 90; day += 1) {
      expect(phaseForDay(day), `day ${day}`).not.toBeNull();
    }
    expect(PHASES.map((p) => [p.from, p.to])).toEqual([
      [1, 30],
      [31, 60],
      [61, 90],
    ]);
  });

  it("puts the boundaries on the right side", () => {
    expect(phaseForDay(30)?.from).toBe(1);
    expect(phaseForDay(31)?.from).toBe(31);
    expect(phaseForDay(60)?.from).toBe(31);
    expect(phaseForDay(61)?.from).toBe(61);
  });

  it("returns null outside the plan instead of inventing a phase", () => {
    expect(phaseForDay(0)).toBeNull();
    expect(phaseForDay(91)).toBeNull();
  });
});

describe("GRID_SLOTS", () => {
  it("declares the plan's own durations and sums to ৩ ঘণ্টা ৪৫ মিনিট", () => {
    expect(GRID_SLOTS.map((slot) => [slot.slot, slot.minutes])).toEqual([
      ["p1", 120],
      ["p2", 60],
      ["p3", 45],
    ]);
    const total = GRID_SLOTS.reduce((sum, slot) => sum + slot.minutes, 0);
    expect(total).toBe(225);
    expect(DAILY_STUDY_MINUTES).toBe(total);
  });

  it("has no fourth (MCQ) column", () => {
    expect(GRID_SLOTS).toHaveLength(3);
    expect(GRID_SLOTS.some((slot) => /mcq|রিভিশন/i.test(slot.title))).toBe(false);
  });
});
