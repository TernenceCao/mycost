"use client";

import type Decimal from "decimal.js";
import { BookOpen, CalendarDays, ChevronDown, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { analyzeMonth } from "../lib/monthly-analysis";
import { currencyNames, eventNames, type Account, type Currency, type Entry, type Overview, type RecordedEntry } from "../lib/model";
import { CashCalendar, MonthStepper } from "./month-controls";

const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", weekday: "long", timeZone: "UTC" });

export function LedgerHome({ data, asOf, today, loading, onMonthChange, formatMoney, describeAccount, renderEntries }: {
  data?: Overview; asOf: string; today: string; loading: boolean; onMonthChange: (date: string) => void;
  formatMoney: (amount: Decimal | string, currency: Currency) => string;
  describeAccount: (entry: Entry, accounts: Account[]) => { currency: Currency; name: string };
  renderEntries: (entries: RecordedEntry[]) => ReactNode;
}) {
  const [keyword, setKeyword] = useState("");
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string>();
  const [selectedCurrency, setSelectedCurrency] = useState<Currency>("CNY");
  const available = (Object.keys(currencyNames) as Currency[]).filter((currency) => data?.accounts.some((a) => a.currency === currency));
  const currency = available.includes(selectedCurrency) ? selectedCurrency : available[0] ?? "CNY";
  const month = useMemo(() => data && analyzeMonth(data, currency), [data, currency]);
  const format = (amount: Decimal | string) => formatMoney(amount, currency);
  const monthPrefix = asOf.slice(0, 7);
  const dayFilter = selectedDate?.startsWith(monthPrefix) && selectedDate <= asOf ? selectedDate : undefined;
  const term = keyword.trim().normalize("NFKC").toLocaleLowerCase("zh-CN");

  const byDate = new Map<string, RecordedEntry[]>();
  if (data) for (const record of data.entries) {
    const { entry } = record;
    if ("market" in entry || !entry.date.startsWith(monthPrefix) || entry.date > asOf) continue;
    if (dayFilter && entry.date !== dayFilter) continue;
    const account = describeAccount(entry, data.accounts);
    if (account.currency !== currency) continue;
    if (term) {
      const category = "category" in entry ? entry.category : "";
      const text = [category, entry.memo, account.name, eventNames[entry.kind], entry.date, entry.amount]
        .join(" ").normalize("NFKC").toLocaleLowerCase("zh-CN");
      if (!text.includes(term)) continue;
    }
    const rows = byDate.get(entry.date);
    if (rows) rows.push(record);
    else byDate.set(entry.date, [record]);
  }

  return <div className="ledger-home">
    <div className="ledger-period">
      <MonthStepper asOf={asOf} today={today} onChange={(date) => { setSelectedDate(undefined); onMonthChange(date); }} />
      <button className="button ledger-calendar-button" type="button" aria-expanded={calendarOpen} aria-controls="ledger-calendar"
        onClick={() => setCalendarOpen(!calendarOpen)}><CalendarDays size={17} />收支日历</button>
    </div>

    <section className="balance-hero" aria-labelledby="ledger-month-label">
      <header>
        <h2 id="ledger-month-label">本月支出</h2>
        {available.length > 1 && <select aria-label="账本币种" value={currency} onChange={(event) => setSelectedCurrency(event.target.value as Currency)}>
          {available.map((item) => <option key={item} value={item}>{currencyNames[item]}</option>)}
        </select>}
      </header>
      <strong className="balance-hero-amount">{month ? format(month.totals.expense) : "—"}</strong>
      <dl>
        <div><dt>本月收入</dt><dd>{month ? format(month.totals.income) : "—"}</dd></div>
        <div><dt>本月结余</dt><dd>{month ? format(month.totals.net) : "—"}</dd></div>
      </dl>
    </section>

    {calendarOpen && <section id="ledger-calendar" className="surface ledger-calendar">
      <h2>收支日历</h2>
      {month && <CashCalendar days={month.days} firstWeekday={month.firstWeekday} selectedDate={dayFilter}
        asOf={asOf} format={format} onSelect={(date) => { setSelectedDate(date); setCalendarOpen(false); }} />}
    </section>}

    <div className="ledger-search" role="search">
      <label><Search size={19} aria-hidden="true" /><input type="search" value={keyword} aria-label="搜索本月流水"
        placeholder="搜索分类、备注或账户" onChange={(event) => setKeyword(event.target.value)} /></label>
      {keyword && <button type="button" className="icon-button" aria-label="清空搜索" onClick={() => setKeyword("")}><X size={16} /></button>}
    </div>
    {dayFilter && <button className="ledger-date-filter" type="button" onClick={() => setSelectedDate(undefined)}>
      <CalendarDays size={15} />{dayFilter}<span>清除日期</span><X size={14} />
    </button>}

    <section className="ledger-feed" aria-label="流水" aria-busy={loading && !data}>
      {byDate.size ? [...byDate].map(([date, entries]) => {
        const day = month?.days[Number(date.slice(8)) - 1];
        return <details className="ledger-day" key={date} open>
          <summary>
            <time dateTime={date}>{shortDate.format(Date.parse(date + "T00:00:00Z"))}</time>
            <span className="ledger-day-totals">
              {!term && day?.expense.gt(0) && <span>支出 {format(day.expense)}</span>}
              {!term && day?.income.gt(0) && <span>收入 {format(day.income)}</span>}
              <ChevronDown size={16} aria-hidden="true" />
            </span>
          </summary>
          <div className="surface ledger-day-list">{renderEntries(entries)}</div>
        </details>;
      }) : <div className="surface ledger-empty">
        {loading && !data ? <RefreshCw size={21} className="spin" /> : <BookOpen size={21} />}
        <p>{!data ? loading ? "正在读取账本…" : "账本暂时未载入。" : term ? "没有找到匹配的流水。" : dayFilter ? "当天暂无流水。" : "本月暂无流水。"}</p>
      </div>}
    </section>
  </div>;
}
