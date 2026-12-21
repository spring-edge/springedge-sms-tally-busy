// Reminder schedule. Offsets are days relative to the due date: negative = before, positive = after.
// For a bill, only the LATEST stage already reached is eligible, and each stage is sent at most once per bill.
// So a connector that was off for a week sends one reminder, not a burst of missed ones.

const IST_MS = 5.5 * 3600e3;
export const todayIso = (now) => new Date(now.getTime() + IST_MS).toISOString().slice(0, 10);
const dayNumber = (iso) => Date.parse(`${iso}T00:00:00Z`) / 864e5;

/** Sorted stage offsets from the schedule: [-3, 1, 7, 15]. */
export function stages(schedule) {
  return [...schedule.daysBeforeDue.map((d) => -Math.abs(d)), ...schedule.daysAfterDue.map((d) => Math.abs(d))].sort((a, b) => a - b);
}

/** Reminder due now for one bill, or null: { stage, daysOverdue, id }. */
export function dueReminder(bill, schedule, now) {
  if (!(bill.balance > 0)) return null;
  const daysOverdue = dayNumber(todayIso(now)) - dayNumber(bill.dueDate);
  if (daysOverdue > schedule.maxOverdueDays) return null;
  const reached = stages(schedule).filter((s) => s <= daysOverdue);
  if (!reached.length) return null;
  const stage = reached[reached.length - 1];
  return { stage, daysOverdue, id: `rem|${bill.party.toLowerCase()}|${bill.billNo}|${bill.dueDate}|${stage}` };
}
