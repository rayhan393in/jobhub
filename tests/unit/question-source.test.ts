import { describe, expect, it } from "vitest";
import { formatQuestionSource } from "@/lib/question-source";

describe("student question source", () => {
  it("places the structured exam first and excludes internal notes", () => {
    expect(formatQuestionSource({ exam_name: "BCS 30th", source_title: "বাংলাদেশ বিষয়াবলি", source: "Admin review needed" }))
      .toBe("উৎস: BCS 30th | বই: বাংলাদেশ বিষয়াবলি");
  });
  it("does not invent an examination when no exam is given", () => {
    expect(formatQuestionSource({ source: "PYQ; Admin review প্রয়োজন" })).toBeNull();
    expect(formatQuestionSource({ source_title: "বাংলা ব্যাকরণ" })).toBe("বই: বাংলা ব্যাকরণ");
  });
  it("retains editorial source as it was", () => {
    expect(formatQuestionSource({ source: "JobHub editorial — general Bengali grammar" }))
      .toBe("উৎস: JobHub editorial — general Bengali grammar");
  });
  it("does not repeat the same source title", () => {
    expect(formatQuestionSource({ exam_name: "BCS 30th", source_title: "BCS 30th" })).toBe("উৎস: BCS 30th");
  });
});
