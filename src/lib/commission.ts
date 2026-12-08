/** Paint & Co style commission math. Pure functions, safe on server and client. */
import type { Business, BusinessType, Job } from "./types";

export const DEFAULT_COMMISSION = { rate: 13, costPct: 35 };

export const BUSINESS_TYPES: { id: BusinessType; label: string; hint: string }[] = [
  { id: "app", label: "Mobile App", hint: "Subscriptions through Stripe: MRR, paying subscribers, revenue per user" },
  { id: "ecommerce", label: "E-Commerce", hint: "Store sales: revenue, orders, average order value" },
  { id: "saas", label: "SaaS", hint: "Recurring revenue: MRR, ARR, paying customers" },
  { id: "commission", label: "Commission", hint: "Jobs you sell: estimates, sold, completed, and when you get paid" },
];

/** The business's type; when it hasn't been picked yet, a sensible guess from its name and data sources. */
export function businessType(b: Pick<Business, "type" | "model" | "name" | "sources">): BusinessType {
  if (b.type) return b.type;
  if (b.model === "commission" || /paint\s*(&|and)?\s*co/i.test(b.name)) return "commission";
  if (/ask\s*away|sitcom/i.test(b.name)) return "app";
  if (/little\s*tan/i.test(b.name)) return "ecommerce";
  if (/home\s*love/i.test(b.name)) return "saas";
  return b.sources?.shopify?.length ? "ecommerce" : "saas";
}
export const typeLabel = (t: BusinessType) => BUSINESS_TYPES.find((x) => x.id === t)!.label;

export function isCommission(b: Pick<Business, "type" | "model" | "name" | "sources">) {
  return businessType(b) === "commission";
}
export function commissionSettings(b: Pick<Business, "commission">) {
  return { ...DEFAULT_COMMISSION, ...(b.commission ?? {}) };
}

export const monthOf = (iso?: string) => (iso ? iso.slice(0, 7) : undefined); // YYYY-MM
export function nextMonth(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}
export const monthLabel = (ym: string, opts: Intl.DateTimeFormatOptions = { month: "long", year: "numeric" }) =>
  new Date(ym + "-01T00:00").toLocaleDateString(undefined, opts);

/** Chance an open estimate closes, 0-1. Unset counts as a coin flip. */
export const DEFAULT_LIKELIHOOD = 50;
export const CHANCES = [10, 25, 50, 75, 90] as const;
export const chanceOf = (j: Job) => (j.likelihood ?? DEFAULT_LIKELIHOOD) / 100;

export function jobCost(j: Job, costPct: number) {
  return j.actualCost ?? (j.amount * (j.costPct ?? costPct)) / 100;
}
export function jobProfit(j: Job, costPct: number) {
  return j.amount - jobCost(j, costPct);
}
export function jobCommission(j: Job, s: { rate: number; costPct: number }) {
  return Math.max(0, (jobProfit(j, s.costPct) * s.rate) / 100);
}
const isSale = (j: Job) => !!j.soldDate && (j.status === "sold" || j.status === "completed");

/** Monthly sales bonus: needs ≥45% margin; $500 at $100k, +$500 per further full $25k. */
export function monthlyBonus(volume: number, margin: number) {
  if (volume < 100_000 || margin < 0.45) return 0;
  return 500 + 500 * Math.floor((volume - 100_000) / 25_000);
}
export function nextMonthlyTier(volume: number) {
  return volume < 100_000 ? 100_000 : 100_000 + 25_000 * (Math.floor((volume - 100_000) / 25_000) + 1);
}
const ANNUAL = [
  [2_000_000, 12_000],
  [1_750_000, 8_750],
  [1_500_000, 6_000],
  [1_250_000, 3_750],
] as const;
export function annualBonus(volume: number) {
  return ANNUAL.find(([t]) => volume >= t)?.[1] ?? 0;
}
export function nextAnnualTier(volume: number) {
  return [...ANNUAL].reverse().find(([t]) => volume < t) ?? null;
}

export function salesInMonth(jobs: Job[], ym: string, costPct: number) {
  const sold = jobs.filter((j) => isSale(j) && monthOf(j.soldDate) === ym);
  const volume = sold.reduce((t, j) => t + j.amount, 0);
  const profit = sold.reduce((t, j) => t + jobProfit(j, costPct), 0);
  return { jobs: sold, volume, margin: volume ? profit / volume : 0 };
}
export function salesInYear(jobs: Job[], year: string) {
  return jobs.filter((j) => isSale(j) && j.soldDate!.startsWith(year)).reduce((t, j) => t + j.amount, 0);
}

/** Proposals issued in the last 30 days (Scott prefers a 30-day window) vs. how many were accepted. */
export function winRate(jobs: Job[], today: string) {
  const from = new Date(today + "T00:00");
  from.setDate(from.getDate() - 30);
  const since = from.toISOString().slice(0, 10);
  const issued = jobs.filter((j) => j.sentDate >= since && j.sentDate <= today);
  const won = issued.filter((j) => !!j.soldDate || j.status === "sold" || j.status === "completed");
  return { issued: issued.length, won: won.length, rate: issued.length ? won.length / issued.length : null };
}

export interface Payout {
  month: string; // YYYY-MM when it is paid (first pay cycle of that month)
  commission: number;
  bonus: number;
  jobs: Job[];
  expected: boolean; // true when based on scheduled (not actual) completion
}

/**
 * Commission is paid the month after the job is completed; the monthly bonus the month after the sale month.
 * Jobs sold but not done yet are placed by their scheduled completion date when there is one.
 */
export function payouts(jobs: Job[], s: { rate: number; costPct: number }) {
  const map = new Map<string, Payout>();
  const get = (m: string) => {
    if (!map.has(m)) map.set(m, { month: m, commission: 0, bonus: 0, jobs: [], expected: false });
    return map.get(m)!;
  };
  const unscheduled: Job[] = [];
  for (const j of jobs) {
    if (j.status === "completed" && j.completedDate) {
      const p = get(nextMonth(monthOf(j.completedDate)!));
      p.commission += jobCommission(j, s);
      p.jobs.push(j);
    } else if (j.status === "sold") {
      if (j.scheduledDate) {
        const p = get(nextMonth(monthOf(j.scheduledDate)!));
        p.commission += jobCommission(j, s);
        p.jobs.push(j);
        p.expected = true;
      } else unscheduled.push(j);
    }
  }
  const saleMonths = new Set(jobs.filter(isSale).map((j) => monthOf(j.soldDate)!));
  for (const m of saleMonths) {
    const { volume, margin } = salesInMonth(jobs, m, s.costPct);
    const b = monthlyBonus(volume, margin);
    if (b) get(nextMonth(m)).bonus += b;
  }
  return { list: [...map.values()].sort((a, b) => a.month.localeCompare(b.month)), unscheduled };
}

/** Jobs usually start 2 weeks after they're sold and take 5–7 days; plan on the full week. */
export const START_AFTER_DAYS = 14;
export const JOB_LENGTH_DAYS = 7;
const addDaysIso = (iso: string, n: number) => {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** Expected start and finish for a job sold on `soldDate`. */
export function autoSchedule(soldDate: string) {
  const startDate = addDaysIso(soldDate, START_AFTER_DAYS);
  return { startDate, scheduledDate: addDaysIso(startDate, JOB_LENGTH_DAYS), scheduleAuto: true };
}
