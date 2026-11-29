import Decimal from "decimal.js";
import { isCreditAccount, type Currency, type Overview, type RecordedEntry } from "./model";

const Amount = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export const firstSupportedDate = "1900-01-01";
const dayMs = 86_400_000;

export const periodNames = { week: "周", month: "月", year: "年", all: "全部", custom: "范围" } as const;
export type Period = keyof typeof periodNames;
export type DateRange = { start: string; end: string };
export type Bucket = DateRange & { label: string; compactLabel: string };
export type BucketUnit = "day" | "month" | "year";
export type FlowKind = "income" | "expense";
export type FlowMode = FlowKind | "net";
export type TransferKind = "transfer" | "repayment";
type EntryGroup = { amount: Decimal; entries: RecordedEntry[] };

function utc(date: string) {
  return new Date(date + "T00:00:00Z");
}

function iso(date: Date) {
  return date.toISOString().slice(0, 10);
}

function calendarDate(year: number, month: number, day: number) {
  return iso(new Date(Date.UTC(year, month - 1, day)));
}

function shiftDays(date: string, offset: number) {
  return iso(new Date(utc(date).getTime() + offset * dayMs));
}

function daysIn(range: DateRange) {
  return Math.round((utc(range.end).getTime() - utc(range.start).getTime()) / dayMs) + 1;
}

export function fixedPeriod(period: "week" | "month" | "year", anchor: string): DateRange {
  const [year, month] = anchor.split("-").map(Number);
  if (period === "year") return { start: year + "-01-01", end: year + "-12-31" };
  if (period === "month") return { start: anchor.slice(0, 7) + "-01", end: calendarDate(year, month + 1, 0) };
  const start = shiftDays(anchor, -((utc(anchor).getUTCDay() + 6) % 7));
  return { start, end: shiftDays(start, 6) };
}

export function statisticsRange(period: Period, anchor: string, currentDay: string, firstDate: string, custom: DateRange) {
  if (period === "all") return { start: firstDate, end: currentDay };
  if (period === "custom") return custom;
  const { start, end } = fixedPeriod(period, anchor);
  return { start: start < firstSupportedDate ? firstSupportedDate : start, end: end > currentDay ? currentDay : end };
}

export function previousStatisticsRange(period: Period, range: DateRange, anchor: string): DateRange | undefined {
  if (period === "all" || range.start <= firstSupportedDate) return;
  const before = shiftDays(range.start, -1);
  if (period === "custom") {
    const start = shiftDays(before, 1 - daysIn(range));
    return start < firstSupportedDate ? undefined : { start, end: before };
  }
  const previous = fixedPeriod(period, before);
  if (previous.start < firstSupportedDate) return;
  if (range.end === fixedPeriod(period, anchor).end) return previous;
  const aligned = shiftDays(previous.start, daysIn(range) - 1);
  return { start: previous.start, end: aligned < previous.end ? aligned : previous.end };
}

export function periodLabel(period: Period, range: DateRange) {
  if (period === "all") return "全部记录";
  if (period === "year") return range.start.slice(0, 4) + "年";
  if (period === "month") return range.start.slice(0, 4) + "年" + Number(range.start.slice(5, 7)) + "月";
  return range.start + " 至 " + range.end;
}

export function statisticsBuckets(period: Period, range: DateRange): { unit: BucketUnit; buckets: Bucket[] } {
  const [startYear, startMonth] = range.start.split("-").map(Number);
  const [endYear, endMonth] = range.end.split("-").map(Number);
  const months = (endYear - startYear) * 12 + endMonth - startMonth + 1;
  const unit = period === "year" ? "month" : daysIn(range) <= 35 ? "day" : months <= 24 ? "month" : "year";
  const buckets: Bucket[] = [];
  for (let start = range.start; start <= range.end;) {
    const [year, month, day] = start.split("-").map(Number);
    const calendarEnd = unit === "day" ? start : fixedPeriod(unit, start).end;
    const end = calendarEnd < range.end ? calendarEnd : range.end;
    const label = unit === "day" ? start : unit === "month" ? `${year}年${month}月` : `${year}年`;
    const compactLabel = unit === "day" ? `${month}/${day}` : unit === "month" && startYear === endYear ? `${month}月` : label;
    buckets.push({ start, end, label, compactLabel });
    start = shiftDays(end, 1);
  }
  return { unit, buckets };
}

function emptyGroup(): EntryGroup {
  return { amount: new Amount(0), entries: [] };
}

function add(group: EntryGroup, record: RecordedEntry, amount: string) {
  group.amount = group.amount.plus(amount);
  group.entries.push(record);
}

function emptyFlow() {
  return { income: emptyGroup(), expense: emptyGroup() };
}

type CategoryGroup = EntryGroup & { children: Map<string, EntryGroup> };
type Categories = Record<FlowKind, Map<string, CategoryGroup>>;

function categoryParts(name: string) {
  const split = name.match(/^(.+?)\s*[-－—/／]\s*(.+)$/);
  return split && split[1].trim() && split[2].trim() ? [split[1].trim(), split[2].trim()] : [name, ""];
}

function ranked<T extends EntryGroup>(groups: Map<string, T>, total: Decimal) {
  return [...groups].map(([name, group]) => ({
    ...group, name, share: total.isZero() ? 0 : group.amount.div(total).times(100).toNumber(),
  })).sort((a, b) => b.amount.comparedTo(a.amount) || a.name.localeCompare(b.name, "zh-CN"));
}

export function earliestStatisticsDate(data: Overview, currency: Currency, accountId: string) {
  let first = data.asOf;
  const matches = new Set(data.accounts.filter((account) => account.currency === currency && (!accountId || accountId === account.id))
    .map((account) => {
      if (account.openedOn && account.openedOn < first) first = account.openedOn;
      return account.id;
    }));
  for (const { entry } of data.entries) {
    const ids = entry.kind === "transfer" ? [entry.fromId, entry.toId] : [entry.accountId];
    if (entry.date < first && ids.some((id) => matches.has(id))) first = entry.date;
  }
  return first;
}

export function analyzeStatistics(data: Overview, range: DateRange, buckets: Bucket[], currency: Currency, accountId: string, previous?: DateRange) {
  const accounts = new Map(data.accounts.map((account) => [account.id, account]));
  const matches = (id: string) => accounts.get(id)?.currency === currency && (!accountId || id === accountId);
  const totals = emptyFlow();
  const transfers = { transfer: emptyGroup(), repayment: emptyGroup() };
  const categories: Categories = { income: new Map(), expense: new Map() };
  const prior: Categories = { income: new Map(), expense: new Map() };
  const periods = buckets.map((bucket) => ({ ...bucket, ...emptyFlow() }));
  // Ledger records and period ends are both scanned in descending date order.
  let index = periods.length - 1;
  for (const record of data.entries) {
    const { entry } = record;
    const inRange = entry.date >= range.start && entry.date <= range.end;
    if (entry.kind === "transfer" && inRange && (matches(entry.fromId) || matches(entry.toId))) {
      const source = accounts.get(entry.fromId);
      const target = accounts.get(entry.toId);
      const repayment = source && target && !isCreditAccount(source.kind) && isCreditAccount(target.kind);
      add(transfers[repayment ? "repayment" : "transfer"], record, entry.amount);
    }
    if ((entry.kind !== "income" && entry.kind !== "expense") || !matches(entry.accountId)) continue;
    const inPrior = previous && entry.date >= previous.start && entry.date <= previous.end;
    if (!inRange && !inPrior) continue;
    const [name, child] = categoryParts(entry.category);
    const groups = (inRange ? categories : prior)[entry.kind];
    const group = groups.get(name) ?? { ...emptyGroup(), children: new Map<string, EntryGroup>() };
    const subgroup = group.children.get(child) ?? emptyGroup();
    add(group, record, entry.amount);
    add(subgroup, record, entry.amount);
    group.children.set(child, subgroup);
    groups.set(name, group);
    if (inRange) {
      add(totals[entry.kind], record, entry.amount);
      while (index > 0 && periods[index].start > entry.date) index--;
      add(periods[index][entry.kind], record, entry.amount);
    }
  }

  const values = (flow: ReturnType<typeof emptyFlow>) => ({
    expense: flow.expense.amount, income: flow.income.amount, net: flow.income.amount.minus(flow.expense.amount),
  });
  function categoryRows(kind: FlowKind) {
    return ranked(categories[kind], totals[kind].amount).map((group) => {
      const comparison = prior[kind].get(group.name);
      return {
        ...group, difference: group.amount.minus(comparison?.amount ?? 0),
        children: ranked(group.children, group.amount).map((child) => ({
          ...child, difference: child.amount.minus(comparison?.children.get(child.name)?.amount ?? 0),
        })),
      };
    });
  }
  return { totals: { ...totals, values: values(totals) }, transfers, income: categoryRows("income"), expense: categoryRows("expense"),
    periods: periods.map((bucket) => ({ ...bucket, values: values(bucket) })) };
}
