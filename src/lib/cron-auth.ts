import { timingSafeEqual } from "node:crypto";

/** Fail closed if the operator has not configured a strong cron secret. */
export function authorizedCronRequest(header: string | null, secret: string | undefined): boolean {
  if (!secret || Buffer.byteLength(secret, "utf8") < 32 || !header) return false;
  const expected = Buffer.from(`Bearer ${secret}`, "utf8");
  const received = Buffer.from(header, "utf8");
  return received.length === expected.length && timingSafeEqual(received, expected);
}
