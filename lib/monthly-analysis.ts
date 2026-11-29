import Decimal from "decimal.js";
import type { Currency, Overview, RecordedEntry } from "./model";

const Amount = Decimal.clone({ precision: 40 });

export function monthDates(asOf: string) {
  const [year, month] = asOf.split("-").map(Number);
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    firstWeekday: new Date(Date.UTC(year, month - 1, 1)).getUTCDay(),
    dates: Array.from({ length }, (_, index) => `${asOf.slice(0, 7)}-${String(index + 1).padStart(2, "0")}`),
  };
}

export function adjacentMonth(asOf: string, offset: -1 | 1, today: string) {
  const [year, month] = asOf.split("-").map(Number);
  const last = new Date(Date.UTC(year, month + offset, 0)).toISOString().slice(0, 10);
  return last > today ? today : last;
}

type FlowKind = "income" | "expense";
export type FlowMode = FlowKind | "net";

function flowTotals() {
  return { income: new Amount(0), expense: new Amount(0), net: new Amount(0) };
}

export function analyzeMonth(data: Overview, currency: Currency) {
  const { firstWeekday, dates } = monthDates(data.asOf);
  const accounts = new Map(data.accounts.map((account) => [account.id, account.currency]));
  const days = dates.map((date) => ({ date, entries: [] as RecordedEntry[], ...flowTotals() }));
  const categories = { income: new Map<string, { amount: Decimal; entries: RecordedEntry[] }>(),
    expense: new Map<string, { amount: Decimal; entries: RecordedEntry[] }>() };
  const totals = flowTotals();
  for (const record of data.entries) {
    const { entry } = record;
    if (entry.kind !== "income" && entry.kind !== "expense") continue;
    if (entry.date < dates[0] || entry.date > data.asOf || accounts.get(entry.accountId) !== currency) continue;
    const day = days[Number(entry.date.slice(8)) - 1];
    day.entries.push(record);
    day[entry.kind] = day[entry.kind].plus(entry.amount);
    totals[entry.kind] = totals[entry.kind].plus(entry.amount);
    const byName = categories[entry.kind];
    const category = byName.get(entry.category) ?? { amount: new Amount(0), entries: [] };
    category.entries.push(record);
    category.amount = category.amount.plus(entry.amount);
    byName.set(entry.category, category);
  }
  for (const day of days) day.net = day.income.minus(day.expense);
  totals.net = totals.income.minus(totals.expense);
  function ranked(kind: FlowKind) {
    return [...categories[kind]].map(([name, category]) => ({
      name, ...category, percent: category.amount.div(totals[kind]).times(100).toNumber(),
    })).sort((a, b) => b.amount.comparedTo(a.amount) || a.name.localeCompare(b.name, "zh-CN"));
  }
  return { days, firstWeekday, totals, income: ranked("income"), expense: ranked("expense") };
}
