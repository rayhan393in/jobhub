/** Staged V2 routine window. No existing schedules are modified by this helper. */
export function routineDayWindowV2(date: string, durationMinutes = 60) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 300) {
    throw new Error("Invalid routine date or duration");
  }
  const day = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) throw new Error("Invalid routine date");
  const startsAt = `${date}T18:00:00+06:00`;
  const endsAt = `${date}T21:30:00+06:00`;
  const resultReleaseAt = new Date(new Date(endsAt).getTime() + durationMinutes * 60_000).toISOString();
  return { startsAt, endsAt, resultReleaseAt, durationMinutes };
}
