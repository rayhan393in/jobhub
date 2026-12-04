import { describe, expect, it } from "vitest";
import { authorizedCronRequest } from "@/lib/cron-auth";

describe("cron authentication", () => {
  const secret = "a".repeat(48);
  it("fails closed when the secret is missing or too short", () => {
    expect(authorizedCronRequest("Bearer x", undefined)).toBe(false);
    expect(authorizedCronRequest("Bearer x", "x")).toBe(false);
  });
  it("requires the exact bearer token", () => {
    expect(authorizedCronRequest(`Bearer ${secret}`, secret)).toBe(true);
    expect(authorizedCronRequest(secret, secret)).toBe(false);
    expect(authorizedCronRequest(`Bearer ${"b".repeat(48)}`, secret)).toBe(false);
    expect(authorizedCronRequest(null, secret)).toBe(false);
  });
});
