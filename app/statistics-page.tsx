"use client";

import Decimal from "decimal.js";
import { ArrowLeftRight, ChartColumn, ChevronDown, ChevronLeft, ChevronRight, Layers3, ListFilter, PieChart, TrendingUp, Wallet } from "lucide-react";
import { useEffect, useId, useMemo, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { BreakdownRing, breakdownColors } from "./breakdown-ring";
import { currencyNames, date, type Account, type BookValueDay, type Currency, type Overview, type RecordedEntry } from "../lib/model";
import {
  analyzeStatistics, earliestStatisticsDate, firstSupportedDate, fixedPeriod, periodLabel, periodNames, previousStatisticsRange,
  statisticsBuckets, statisticsRange, type Bucket, type BucketUnit, type DateRange, type FlowKind, type FlowMode, type Period,
} from "../lib/statistics";

const flowModes = { expense: "支出", income: "收入", net: "结余" } as const;
const valueModes = { net: "净资产", assets: "总资产", liabilities: "总负债" } as const;
const unitLabels = { day: "日", month: "月", year: "年" } as const;
type Statistics = ReturnType<typeof analyzeStatistics>;
type FlowPeriod = Statistics["periods"][number];
type Format = (amount: Decimal | string) => string;
type OpenEntries = (title: string, entries: RecordedEntry[]) => void;

export function StatisticsPage({ data, formatMoney, describeAccount, readTrend, onEntries, onCashBreakdown }: {
  data: Overview;
  formatMoney: (amount: Decimal | string, currency: Currency) => string;
  describeAccount: (account: Account) => string;
  readTrend: (query: string, signal: AbortSignal) => Promise<{ points: BookValueDay[] }>;
  onEntries: OpenEntries;
  onCashBreakdown: () => void;
}) {
  const [period, setPeriod] = useState<Period>("year");
  const [anchor, setAnchor] = useState(data.asOf);
  const [custom, setCustom] = useState(() => ({ start: data.asOf.slice(0, 7) + "-01", end: data.asOf }));
  const [filterOpen, setFilterOpen] = useState(false);
  const [preferredCurrency, setCurrency] = useState<Currency>("CNY");
  const [selectedAccount, setAccount] = useState("");
  const currencies = (Object.keys(currencyNames) as Currency[]).filter((item) => data.accounts.some((account) => account.currency === item));
  const currency = currencies.includes(preferredCurrency) ? preferredCurrency : currencies[0] ?? "CNY";
  const availableAccounts = data.accounts.filter((account) => account.currency === currency);
  const account = availableAccounts.find(({ id }) => id === selectedAccount);
  const accountId = account?.id ?? "";
  const first = useMemo(() => earliestStatisticsDate(data, currency, accountId), [data, currency, accountId]);
  const effectiveAnchor = anchor > data.asOf ? data.asOf : anchor;
  const range = statisticsRange(period, effectiveAnchor, data.asOf, first, custom);
  const canStep = period === "week" || period === "month" || period === "year";
  const previous = previousStatisticsRange(period, range, effectiveAnchor);
  const { unit, buckets } = useMemo(() => statisticsBuckets(period, range), [period, range.start, range.end]);
  const stats = useMemo(() => analyzeStatistics(data, range, buckets, currency, accountId, previous),
    [data, range.start, range.end, buckets, currency, accountId, previous?.start, previous?.end]);
  const format: Format = (amount) => formatMoney(amount, currency);
  const flowEntries = (source: Statistics["totals"] | FlowPeriod) => [...source.income.entries, ...source.expense.entries]
    .sort((a, b) => b.entry.date.localeCompare(a.entry.date) || b.recordedAt.localeCompare(a.recordedAt));
  const showFlow = (label: string, source: Statistics["totals"] | FlowPeriod, mode: FlowMode) => {
    onEntries(label, mode === "net" ? flowEntries(source) : source[mode].entries);
  };
  const { totals, transfers, periods } = stats;
  const averageLabel = unitLabels[unit] + "均";
  const average = (amount: Decimal) => amount.div(buckets.length);
  const averages = {
    expense: average(totals.values.expense), income: average(totals.values.income), net: average(totals.values.net),
  };
  const step = (edge: string, days: number) => {
    const next = new Date(edge + "T00:00:00Z");
    next.setUTCDate(next.getUTCDate() + days);
    setAnchor(next.toISOString().slice(0, 10));
  };
  const trendQuery = new URLSearchParams({ dates: buckets.map(({ end }) => end).join(","), currency });
  if (accountId) trendQuery.set("account", accountId);

  return <div className="statistics-page">
    <section className="stats-period balance-hero" aria-label="统计期间">
      <header>
        {canStep ? <button type="button" className="icon-button" aria-label="上一期间"
          disabled={range.start <= firstSupportedDate} onClick={() => step(range.start, -1)}><ChevronLeft size={20} /></button> : <span />}
        <strong aria-live="polite">{periodLabel(period, range)}</strong>
        {canStep ? <button type="button" className="icon-button" aria-label="下一期间"
          disabled={fixedPeriod(period, effectiveAnchor).end >= data.asOf} onClick={() => step(range.end, 1)}><ChevronRight size={20} /></button> : <span />}
      </header>
      <ModePicker label="统计期间" options={periodNames} value={period} onChange={setPeriod} />
      <div className="stats-period-footer">
        <span>{currencyNames[currency]} · {account ? describeAccount(account) : "全部账户"}</span>
        <button type="button" className="stats-filter" aria-expanded={filterOpen} aria-controls="statistics-filter"
          onClick={() => setFilterOpen(!filterOpen)}><ListFilter size={15} /> 筛选</button>
      </div>
      {filterOpen && <div className="stats-filter-fields" id="statistics-filter">
        <label>币种<select value={currency} onChange={(event) => { setCurrency(event.target.value as Currency); setAccount(""); }}>
          {(currencies.length ? currencies : [currency]).map((item) => <option key={item} value={item}>{currencyNames[item]}（{item}）</option>)}
        </select></label>
        <label>账户<select value={accountId} onChange={(event) => setAccount(event.target.value)}>
          <option value="">全部账户</option>
          {availableAccounts.map((item) => <option key={item.id} value={item.id}>{describeAccount(item)}</option>)}
        </select></label>
      </div>}
      {period === "custom" && <RangeEditor value={custom} latest={data.asOf} onApply={setCustom} />}
    </section>

    <div className="stats-grid stats-summary-grid">
      <Card title="收支统计" icon={<Wallet size={17} />}>
        <div className="stats-tiles">
          {(Object.keys(flowModes) as FlowMode[]).map((mode) => <Metric key={mode} label={flowModes[mode]} amount={format(totals.values[mode])}
            tone={mode === "expense" || totals.values[mode].lt(0) ? "amount-out" : mode === "income" ? "amount-in" : undefined}
            onClick={() => showFlow(flowModes[mode] + "明细", totals, mode)} />)}
          <Metric label={averageLabel + "支出"} amount={format(averages.expense)} />
        </div>
      </Card>
      <Card title="流转统计" icon={<ArrowLeftRight size={17} />}>
        <div className="stats-tiles">
          <Metric label="账户转账" amount={format(transfers.transfer.amount)} onClick={() => onEntries("账户转账明细", transfers.transfer.entries)} />
          <Metric label="信用还款" amount={format(transfers.repayment.amount)} onClick={() => onEntries("信用还款明细", transfers.repayment.entries)} />
        </div>
        <p className="analysis-note">收支统计按账本中的收入、支出记录计算。</p>
      </Card>
    </div>

    <div className="stats-grid">
      <FlowChart periods={periods} unit={unit} format={format} averages={averages}
        onDetails={(bucket, mode) => showFlow(bucket.label + " " + flowModes[mode], bucket, mode)} />
      <BookTrend query={trendQuery.toString()} buckets={buckets} format={format} data={data} readTrend={readTrend}
        onCashBreakdown={onCashBreakdown} />
    </div>

    <CategoryBreakdown stats={stats} previous={previous} format={format} onEntries={onEntries} />

    <Card title={(canStep ? periodNames[period] : "") + "账单汇总（" + currency + "）"} icon={<Layers3 size={17} />}>
      <div className="stats-table-wrap" role="region" aria-label="账单汇总" tabIndex={0}>
        <table className="stats-table">
          <thead><tr><th scope="col">日期</th><th scope="col">支出</th><th scope="col">收入</th><th scope="col">结余</th></tr></thead>
          <tbody>
            <SummaryRow label="合计" values={totals.values} format={format} />
            <SummaryRow label={averageLabel} values={averages} format={format} />
            {[...periods].reverse().map((bucket) => <SummaryRow key={bucket.start} label={bucket.compactLabel}
              values={bucket.values} format={format} onClick={() => showFlow(bucket.label + "收支", bucket, "net")} />)}
          </tbody>
        </table>
      </div>
    </Card>
  </div>;
}

function RangeEditor({ value, latest, onApply }: { value: DateRange; latest: string; onApply: (value: DateRange) => void }) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!date.safeParse(draft.start).success || !date.safeParse(draft.end).success || draft.start > draft.end || draft.end > latest) {
      setError("请选择有效的日期范围。");
      return;
    }
    setError("");
    onApply(draft);
  }
  return <form className="stats-range" onSubmit={submit}>
    <label>开始日期<input type="date" required min={firstSupportedDate} max={latest} value={draft.start}
      onChange={(event) => setDraft({ ...draft, start: event.target.value })} /></label>
    <label>结束日期<input type="date" required min={draft.start || firstSupportedDate} max={latest} value={draft.end}
      onChange={(event) => setDraft({ ...draft, end: event.target.value })} /></label>
    <button type="submit" className="button">应用</button>
    {error && <p role="alert">{error}</p>}
  </form>;
}

function Card({ title, icon, actions, children }: { title: string; icon: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return <section className="surface analysis-card">
    <header className="analysis-card-head"><h2><span aria-hidden="true">{icon}</span>{title}</h2>{actions}</header>
    {children}
  </section>;
}

function Metric({ label, amount, tone, onClick }: { label: string; amount: string; tone?: string; onClick?: () => void }) {
  const contents = <><span>{label}{onClick && <ChevronRight size={13} />}</span><strong className={tone}>{amount}</strong></>;
  return onClick ? <button type="button" className="stats-tile" onClick={onClick}>{contents}</button> : <div className="stats-tile">{contents}</div>;
}

function ModePicker<T extends string>({ label, options, value, onChange }: {
  label: string; options: Record<T, string>; value: T; onChange: (value: T) => void;
}) {
  return <div className="analysis-modes" role="group" aria-label={label}>
    {(Object.keys(options) as T[]).map((mode) => <button key={mode} type="button"
      aria-pressed={value === mode} onClick={() => onChange(mode)}>{options[mode]}</button>)}
  </div>;
}

function Axis({ buckets }: { buckets: Bucket[] }) {
  if (buckets.length < 2) return <div className="analysis-axis"><span>{buckets[0]?.compactLabel}</span></div>;
  const labels = buckets.length === 2 ? buckets : [buckets[0], buckets[Math.floor((buckets.length - 1) / 2)], buckets.at(-1)!];
  return <div className="analysis-axis" aria-hidden="true">{labels.map(({ start, compactLabel }) => <span key={start}>{compactLabel}</span>)}</div>;
}

function FlowChart({ periods, unit, format, averages, onDetails }: {
  periods: FlowPeriod[]; unit: BucketUnit; format: Format; averages: FlowPeriod["values"];
  onDetails: (bucket: FlowPeriod, mode: FlowMode) => void;
}) {
  const [mode, setMode] = useState<FlowMode>("expense");
  const [selected, setSelected] = useState("");
  const current = periods.find(({ start }) => start === selected) ?? periods.at(-1)!;
  const values = periods.map((bucket) => bucket.values[mode]);
  const scale = Decimal.max("0.01", ...values.map((amount) => amount.abs()));
  const signed = values.some((amount) => amount.lt(0));
  const mean = averages[mode];
  const position = (amount: Decimal) => signed ? 50 - amount.div(scale).times(47).toNumber() : 100 - amount.div(scale).times(94).toNumber();

  return <Card title={flowModes[mode] + "走势"} icon={<ChartColumn size={17} />}
    actions={<span className="stats-average">{unitLabels[unit]}均 {format(mean)}</span>}>
    <button className="analysis-chart-value stats-chart-trigger" type="button" onClick={() => onDetails(current, mode)}>
      <span>{current.label}</span><strong>{format(current.values[mode])}</strong><ChevronRight size={15} />
    </button>
    <div className="stats-chart-scroll">
      <div style={periods.length > 36 ? { minWidth: periods.length * 12 } : undefined}>
        <div className={`flow-bars${signed ? " flow-signed" : ""}`} style={{ gridTemplateColumns: `repeat(${periods.length}, minmax(0, 1fr))` }}>
          {periods.map((bucket, index) => {
            const amount = values[index];
            const label = `${bucket.label} ${flowModes[mode]} ${format(amount)}`;
            const baseline = signed ? 50 : 100;
            return <button key={bucket.start} type="button" aria-label={label} title={label} aria-pressed={bucket.start === current.start}
              onClick={() => setSelected(bucket.start)}>
              {!amount.isZero() && <span className={amount.lt(0) || mode === "expense" ? "bar-out" : "bar-in"}
                style={{ top: `${Math.min(baseline, position(amount))}%`, height: `${Math.max(.9, Math.abs(baseline - position(amount)))}%` }} />}
            </button>;
          })}
          {!mean.isZero() && <span className="stats-mean-line" style={{ top: `${position(mean)}%` }} aria-hidden="true" />}
        </div>
        <Axis buckets={periods} />
      </div>
    </div>
    <ModePicker label="收支走势指标" options={flowModes} value={mode} onChange={setMode} />
  </Card>;
}

function BookTrend({ query, buckets, data, format, readTrend, onCashBreakdown }: {
  query: string; buckets: Bucket[]; data: Overview; format: Format;
  readTrend: (query: string, signal: AbortSignal) => Promise<{ points: BookValueDay[] }>;
  onCashBreakdown: () => void;
}) {
  const [mode, setMode] = useState<keyof typeof valueModes>("net");
  const [selected, setSelected] = useState("");
  const [result, setResult] = useState<{ query: string; data: Overview; points?: BookValueDay[]; error?: string }>();
  const [retry, setRetry] = useState(0);
  const gradient = useId();
  useEffect(() => {
    const controller = new AbortController();
    readTrend(query, controller.signal).then(({ points }) => {
      if (!controller.signal.aborted) setResult({ query, data, points });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setResult({ query, data, error: error.message });
    });
    return () => controller.abort();
  }, [query, data, readTrend, retry]);
  const resolved = result?.query === query && result.data === data ? result : undefined;
  const values = resolved?.points ?? [];
  const current = values.find(({ date: end }) => end === selected) ?? values.at(-1);
  const amounts = values.map((value) => new Decimal(value[mode]));
  const min = amounts.length ? Decimal.min(...amounts) : new Decimal(0);
  const max = amounts.length ? Decimal.max(...amounts) : min;
  const span = max.minus(min);
  const indexByEnd = new Map(buckets.map(({ end }, index) => [end, index]));
  const points = values.map(({ date: end }, index) => ({
    end, x: buckets.length === 1 ? 240 : 8 + (indexByEnd.get(end) ?? 0) * 464 / (buckets.length - 1),
    y: span.isZero() ? 63 : 106 - amounts[index].minus(min).div(span).toNumber() * 84,
  }));
  const line = points.map(({ x, y }) => `${x},${y}`).join(" ");
  const active = points.find(({ end }) => end === current?.date);

  return <Card title={valueModes[mode] + "走势"} icon={<TrendingUp size={17} />}
    actions={<button type="button" className="text-button stats-cash-button" onClick={onCashBreakdown}>账面汇总明细 <ChevronRight size={14} /></button>}>
    {resolved?.error ? <div className="analysis-empty" role="alert">{resolved.error}
      <button type="button" className="text-button" onClick={() => { setResult(undefined); setRetry(retry + 1); }}>重试</button></div>
      : current && active ? <>
        <div className="analysis-chart-value stats-book-value">
          <label><select aria-label="资产走势日期" value={current.date} onChange={(event) => setSelected(event.target.value)}>
            {values.map(({ date: end }) => <option key={end} value={end}>{end}</option>)}
          </select></label>
          <strong>{format(current[mode])}</strong>
        </div>
        <div className="stats-line-layout">
          <div className="stats-line-scale" aria-hidden="true">
            <span>{format(max)}</span>{!span.isZero() && <span>{format(min)}</span>}
          </div>
          <div>
            <svg className="book-line" viewBox="0 0 480 120" preserveAspectRatio="none" aria-hidden="true">
              <defs><linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1" gradientUnits="objectBoundingBox">
                <stop offset="0%" stopColor="#d4a04c" stopOpacity=".30" /><stop offset="100%" stopColor="#d4a04c" stopOpacity=".04" />
              </linearGradient></defs>
              {[22, 64, 106].map((y) => <line key={y} className="book-gridline" x1="0" x2="480" y1={y} y2={y} />)}
              {points.length > 1 && <polygon fill={`url(#${gradient})`} points={`${points[0].x},106 ${line} ${points.at(-1)!.x},106`} />}
              <polyline fill="none" vectorEffect="non-scaling-stroke" points={line} />
              <circle cx={active.x} cy={active.y} r="4" />
            </svg>
            <Axis buckets={buckets} />
          </div>
        </div>
      </> : <p className="analysis-empty" role="status">{resolved ? "所选期间暂无账户余额或估值。" : "正在读取资产走势…"}</p>}
    <ModePicker label="资产走势指标" options={valueModes} value={mode} onChange={setMode} />
  </Card>;
}

function CategoryBreakdown({ stats, previous, format, onEntries }: {
  stats: Statistics; previous?: DateRange; format: Format; onEntries: OpenEntries;
}) {
  const [kind, setKind] = useState<FlowKind>("expense");
  const [expanded, setExpanded] = useState("");
  const [all, setAll] = useState(false);
  const [compare, setCompare] = useState(false);
  const categories = stats[kind];
  const label = flowModes[kind];
  const compareLabel = (amount: Decimal) => (amount.gt(0) ? "+" : "") + format(amount);
  return <Card title={label + "分类详情"} icon={<PieChart size={17} />}
    actions={previous && <button type="button" className="stats-compare" aria-pressed={compare}
      title={`对比 ${previous.start} 至 ${previous.end}`} onClick={() => setCompare(!compare)}>环比金额</button>}>
    <div className="stats-category-layout">
      <div className="stats-category-chart">
        {categories.length > 0 && <BreakdownRing shares={categories.map(({ share }) => share)} label={`总${label}`} total={format(stats.totals.values[kind])} />}
        <ModePicker label="收支分类指标" options={{ expense: "支出", income: "收入" }} value={kind}
          onChange={(mode) => { setKind(mode); setExpanded(""); setAll(false); }} />
      </div>
      {categories.length ? <div className="stats-category-data">
        {compare && previous && <p className="analysis-note stats-compare-note">对比 {previous.start} 至 {previous.end}</p>}
        <ul className="analysis-categories">
          {(all ? categories : categories.slice(0, 6)).map(({ name, share, amount, difference, entries, children }, index) => {
            const color = breakdownColors[index % breakdownColors.length];
            const nested = children.some((child) => child.name);
            return <li key={name}>
              <button type="button" className="analysis-category" aria-expanded={nested ? expanded === name : undefined}
                onClick={() => nested ? setExpanded(expanded === name ? "" : name) : onEntries(name + label + "明细", entries)}>
                <span className="category-dot" style={{ backgroundColor: color }} />
                <span><strong>{name}</strong><small>{share.toFixed(1)}% · {entries.length} 笔</small></span>
                <span className="stats-category-amount"><strong>{format(amount)}</strong>
                  {compare && previous && <small>{compareLabel(difference)}</small>}
                </span>
                {nested && expanded === name ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <span className="stats-category-share" style={{ "--share": `${share}%`, "--category-color": color } as CSSProperties} />
              </button>
              {nested && expanded === name && <ul className="stats-children">
                {children.map((child) => <li key={child.name}>
                  <button type="button" onClick={() => onEntries(`${name} · ${child.name || "未细分"}`, child.entries)}>
                    <span>{child.name || "未细分"} <small>{child.entries.length} 笔 · {child.share.toFixed(1)}%</small></span>
                    <span><strong>{format(child.amount)}</strong>{compare && previous && <small>{compareLabel(child.difference)}</small>}</span>
                  </button>
                </li>)}
              </ul>}
            </li>;
          })}
        </ul>
        {categories.length > 6 && <button type="button" className="text-button stats-expand" aria-expanded={all}
          onClick={() => { setAll(!all); setExpanded(""); }}>{all ? "收起" : `展开全部 ${categories.length} 类`}</button>}
      </div> : <p className="analysis-empty">所选期间暂无{label}记录。</p>}
    </div>
  </Card>;
}

function SummaryRow({ label, values, format, onClick }: { label: string; values: FlowPeriod["values"]; format: Format; onClick?: () => void }) {
  return <tr>
    <th scope="row">{onClick ? <button type="button" className="text-button" onClick={onClick}>{label}</button> : label}</th>
    <td>{format(values.expense)}</td><td>{format(values.income)}</td>
    <td className={values.net.lt(0) ? "amount-out" : values.net.gt(0) ? "amount-in" : undefined}>{format(values.net)}</td>
  </tr>;
}
