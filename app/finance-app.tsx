"use client";

import Decimal from "decimal.js";
import {
  ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Banknote, BookOpen,
  ChartNoAxesColumnIncreasing, ChevronDown, ChevronRight, CircleCheck, Clock3, CreditCard, Eye, EyeOff, Landmark,
  LogOut, Pencil, PiggyBank, Plus, RefreshCw, Trash2, TrendingUp, Wallet, X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { BreakdownRing, breakdownColors } from "./breakdown-ring";
import { LedgerHome } from "./ledger-home";
import { StatisticsPage } from "./statistics-page";
import { accountBookValue, summarizeAccountAssets } from "../lib/account-assets";
import { summarizeCash } from "../lib/cash-summary";
import type { Book, BookCommand, BookList } from "../lib/books";
import type { HoldingsSnapshot, SharedHolding, SharedHoldingsResponse } from "../lib/shared-holdings";
import {
  acceptsInvestmentDistribution, accountGroups, accountNames, countsAsNetCash, currencyNames, currencySigns,
  eventNames, isCreditAccount, marketInfo, today, usesValuation,
  type Account, type AccountKind, type BookValueDay, type Command, type Currency, type Entry, type EntryKind, type Market,
  type Overview, type RecordedEntry, type SummaryMode, type TrashedAccount,
} from "../lib/model";

const menu = [
  { id: "entries", label: "账本", icon: BookOpen },
  { id: "accounts", label: "资产", icon: Wallet },
  { id: "overview", label: "统计", icon: ChartNoAxesColumnIncreasing },
  { id: "stocks", label: "股票", icon: TrendingUp },
] as const;
type Tab = (typeof menu)[number]["id"];
type Modal = { type: "account"; account?: Account } | { type: "delete_account" | "restore_account"; account: TrashedAccount }
  | { type: "entry"; kind: EntryKind; accountId?: string }
  | { type: "detail"; record: RecordedEntry } | { type: "correct"; record: RecordedEntry }
  | { type: "cash_breakdown" } | { type: "statistics_entries"; title: string; entries: RecordedEntry[] };
const currencies = Object.keys(currencyNames) as Currency[];
const marketKeys = Object.keys(marketInfo) as Market[];
const Amount = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const isSecurity = (entry: Entry) => "market" in entry;
const assetGroupOrder = ["credit", "investment", "funding", "earmarked", "restricted"];
const assetGroups = [...accountGroups].sort((a, b) => assetGroupOrder.indexOf(a.id) - assetGroupOrder.indexOf(b.id));

function money(value: string | Decimal, currency: Currency = "CNY") {
  const [units, cents] = new Amount(value).abs().toFixed(2).split(".");
  return `${new Amount(value).isNegative() ? "−" : ""}${currencySigns[currency]}${BigInt(units).toLocaleString("zh-CN")}.${cents}`;
}

function amountTone(amount: Decimal) {
  return amount.gt(0) ? "amount-in" : amount.lt(0) ? "amount-out" : undefined;
}

async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const result = await fetch(path, body === undefined ? { cache: "no-store", signal } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const payload = await result.json();
  if (!result.ok) throw Object.assign(new Error(payload.error ?? "请求失败，请重试"), { status: result.status });
  return payload as T;
}

function bookPath(path: string, bookId: string) {
  return path + (path.includes("?") ? "&" : "?") + "book=" + encodeURIComponent(bookId);
}

function requestStatus(problem: unknown) {
  return problem instanceof Error && "status" in problem ? problem.status : undefined;
}

type Session = { authenticated: boolean; cloud: boolean };
const preference = "finance-active-book";

function readBookPreference() {
  try { return localStorage.getItem(preference) ?? undefined; }
  catch { return undefined; }
}

function Brand() {
  // The initial HTML uses a CSS mark so Dark Reader has no SVG attributes to rewrite before hydration.
  return <div className="brand">
    <span className="brand-mark" aria-hidden="true"><span className="brand-bars" /></span>
    <span>资产账本</span>
  </div>;
}

export function FinanceApp() {
  const [tab, setTab] = useState<Tab>("entries");
  const [session, setSession] = useState<Session>();
  const [list, setList] = useState<BookList>();
  const [preferred, setPreferred] = useState<string>();
  const [managing, setManaging] = useState(false);
  const [error, setError] = useState("");
  const listRequest = useRef(0);
  const book = list?.books.find(({ id }) => id === preferred) ?? list?.books[0];
  const bookId = book?.id;

  const expire = useCallback(() => {
    listRequest.current++;
    setSession({ authenticated: false, cloud: true });
    setList(undefined);
    setManaging(false);
    setError("");
  }, []);

  const checkSession = useCallback(async () => {
    setError("");
    try {
      setSession(await api("/api/session"));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "连接失败，请重试");
    }
  }, []);

  const refreshBooks = useCallback(async () => {
    const request = ++listRequest.current;
    setError("");
    try {
      const result = await api<BookList>("/api/books");
      if (request === listRequest.current) setList(result);
    } catch (problem) {
      if (request !== listRequest.current) return;
      if (requestStatus(problem) === 401) expire();
      else setError(problem instanceof Error ? problem.message : "无法读取账本列表");
    }
  }, [expire]);

  useEffect(() => { void checkSession(); }, [checkSession]);
  const authenticated = session?.authenticated;
  useEffect(() => {
    if (!authenticated) return;
    setPreferred(readBookPreference());
    const reload = () => { if (document.visibilityState === "visible") void refreshBooks(); };
    void refreshBooks();
    document.addEventListener("visibilitychange", reload);
    return () => document.removeEventListener("visibilitychange", reload);
  }, [authenticated, refreshBooks]);
  useEffect(() => {
    if (!bookId) return;
    setPreferred(bookId);
    try { localStorage.setItem(preference, bookId); } catch {}
  }, [bookId]);

  function selectBook(id: string) {
    setPreferred(id);
    setManaging(false);
    window.scrollTo(0, 0);
  }

  async function saveBook(command: BookCommand) {
    let updated: Book;
    try {
      updated = await api<Book>("/api/books", command);
    } catch (problem) {
      const status = requestStatus(problem);
      if (status === 401) expire();
      if (status === 404 || status === 409) void refreshBooks();
      throw problem;
    }
    listRequest.current++;
    setList((previous) => {
      const sorted = [...(previous?.books ?? []), ...(previous?.trash ?? [])];
      const index = sorted.findIndex(({ id }) => id === updated.id);
      if (index < 0) sorted.push(updated);
      else sorted[index] = updated;
      return { books: sorted.filter(({ deleted }) => !deleted), trash: sorted.filter(({ deleted }) => deleted) };
    });
    if (command.action === "create" && !updated.deleted) selectBook(updated.id);
    void refreshBooks();
  }

  async function logout() {
    try {
      await api("/api/session", { action: "logout" });
      expire();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "退出失败，请重试");
    }
  }

  if (!session) return <div className="center-shell"><p>{error || "正在连接账本…"}</p>{error && <button className="button" onClick={checkSession}>重试</button>}</div>;
  if (!session.authenticated) return <SignIn onLogin={() => setSession({ authenticated: true, cloud: true })} />;
  if (!book || !list) return <div className="center-shell">
    <p>{error || "正在读取账本…"}</p>{error && <button className="button" onClick={refreshBooks}>重试</button>}
  </div>;

  return <>
    <BookApp key={book.id} book={book} tab={tab} onTab={setTab} onManage={() => { setManaging(true); void refreshBooks(); }}
      onMissingBook={refreshBooks} onExpired={expire} />
    {managing && <Dialog title="账本管理" onClose={() => setManaging(false)}>
      <BookManager list={list} current={book.id} onSelect={selectBook} onSave={saveBook} error={error}
        onLogout={session.cloud ? logout : undefined} />
    </Dialog>}
  </>;
}

function BookApp({ book, tab, onTab, onManage, onMissingBook, onExpired }: {
  book: Book; tab: Tab; onTab: (tab: Tab) => void; onManage: () => void;
  onMissingBook: () => void; onExpired: () => void;
}) {
  const bookId = book.id;
  const [asOf, setAsOf] = useState(today);
  const [data, setData] = useState<Overview>();
  const [sync, setSync] = useState<Date>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [modal, setModal] = useState<Modal>();
  const [showTrash, setShowTrash] = useState(false);
  const [hideAssetAmounts, setHideAssetAmounts] = useState(false);
  const requestNumber = useRef(0);
  const currentDay = today();
  const requestedAsOf = tab === "entries" || tab === "stocks" ? asOf : currentDay;
  const readTrend = useCallback((query: string, signal: AbortSignal) =>
    api<{ points: BookValueDay[] }>(bookPath(`/api/statistics?${query}`, bookId), undefined, signal), [bookId]);

  const refresh = useCallback(async (viewDate: string) => {
    const revision = ++requestNumber.current;
    setLoading(true);
    setError("");
    try {
      const view = await api<Overview>(bookPath(`/api/ledger?asOf=${encodeURIComponent(viewDate)}`, bookId));
      if (revision !== requestNumber.current) return;
      setData(view);
      setSync(new Date());
    } catch (problem) {
      if (revision !== requestNumber.current) return;
      const status = requestStatus(problem);
      if (status === 401) onExpired();
      else {
        if (status === 404) { setData(undefined); onMissingBook(); }
        setError(problem instanceof Error ? problem.message : "连接失败，请重试");
      }
    } finally {
      if (revision === requestNumber.current) setLoading(false);
    }
  }, [bookId, onExpired, onMissingBook]);

  useEffect(() => {
    const reload = () => { if (document.visibilityState === "visible") void refresh(requestedAsOf); };
    void refresh(requestedAsOf);
    document.addEventListener("visibilitychange", reload);
    return () => {
      requestNumber.current++;
      document.removeEventListener("visibilitychange", reload);
    };
  }, [requestedAsOf, refresh]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const accounts = data?.accounts ?? [];
  const hasBroker = accounts.some((a) => a.kind === "broker");
  const openRecord = (kind: EntryKind, accountId?: string) => setModal({ type: "entry", kind, accountId });
  const current = data?.asOf === requestedAsOf ? data : undefined;
  const heading = menu.find((item) => item.id === tab)?.label;
  const lightPage = tab !== "stocks";

  function navigate(next: Tab) {
    if (tab === next) return;
    onTab(next);
    window.scrollTo(0, 0);
  }

  async function onSave(command: Command) {
    try { await api(bookPath("/api/ledger", bookId), command); }
    catch (problem) {
      const status = requestStatus(problem);
      if (status === 401) onExpired();
      if (status === 404) onMissingBook();
      throw problem;
    }
    setModal(undefined);
    const messages = {
      account: "已添加账户", update_bank: "已更新银行卡", update_account: "已更新账户",
      delete_account: "已移到回收站", restore_account: "已恢复账户", correct: "已保存更正", record: "已保存记录",
    };
    setNotice(messages[command.action]);
    if (requestedAsOf === currentDay || command.action.endsWith("_account") || command.action === "update_bank") await refresh(requestedAsOf);
    else setAsOf(currentDay);
  }

  return <div className="app-shell">
    <aside className="sidebar">
      <nav aria-label="账本导航">{menu.map(({ id, label, icon: Icon }) => <button
        key={id} className={tab === id ? "nav-item selected" : "nav-item"} aria-current={tab === id ? "page" : undefined}
        onClick={() => navigate(id)}
      ><Icon size={18} /><span>{label}</span><ChevronRight className="nav-arrow" size={13} /></button>)}</nav>
    </aside>
    <main>
      <div className={`main-content${lightPage ? " ledger-content" : ""}`}>
        <section className="page-heading">
          <h1>{tab === "entries" ? <button className="book-title" type="button" onClick={onManage}
            aria-haspopup="dialog" aria-label={`${book.name}，切换或管理账本`}>
            <span>{book.name}</span><ChevronDown size={17} aria-hidden="true" />
          </button> : heading}</h1>
          <div className="heading-actions">
            {tab === "entries" && <button className="icon-button ledger-refresh" type="button" onClick={() => void refresh(asOf)}
              disabled={loading} aria-label="刷新账本"><RefreshCw size={17} className={loading ? "spin" : ""} /></button>}
            {tab === "accounts" && <button className="button" type="button" aria-label={showTrash ? "返回账户" : "账户回收站"}
              onClick={() => setShowTrash(!showTrash)}>{showTrash ? "返回账户" : <><Trash2 size={15} />回收站</>}</button>}
            {tab === "overview" ? <button className="icon-button ledger-refresh" type="button" onClick={() => void refresh(requestedAsOf)}
              disabled={loading} aria-label="刷新统计"><RefreshCw size={17} className={loading ? "spin" : ""} /></button>
              : tab === "accounts" && showTrash ? null : tab === "accounts" || !accounts.length
              ? <button className="button primary" onClick={() => setModal({ type: "account" })}><Plus size={18} />新增账户</button>
              : tab === "stocks" && !hasBroker
                ? <button className="button primary" onClick={() => setModal({ type: "account" })}><Plus size={18} />新增账户</button>
                : <button className="button primary" onClick={() => openRecord(tab === "stocks" ? "buy" : "expense")}><Plus size={18} />{tab === "stocks" ? "记录交易" : "记一笔"}</button>}
          </div>
        </section>
        {error && <div role="alert" className="alert">{error}</div>}
        {!current && loading && (tab === "overview" || (tab === "accounts" && showTrash)) &&
          <div className="surface empty"><RefreshCw className="spin" size={24} />正在读取账本…</div>}
        {tab === "entries" && <LedgerHome data={current} asOf={asOf} today={currentDay} loading={loading} onMonthChange={setAsOf}
          formatMoney={money} describeAccount={entryAccount} renderEntries={(entries) => <EntryList entries={entries} accounts={accounts} ledger
            onSelect={(record) => setModal({ type: "detail", record })} />} />}
        {tab === "overview" && current && <StatisticsPage data={current} formatMoney={money} describeAccount={accountLabel}
          readTrend={readTrend} onEntries={(title, entries) => setModal({ type: "statistics_entries", title, entries })}
          onCashBreakdown={() => setModal({ type: "cash_breakdown" })} />}
        {tab === "accounts" && (showTrash
          ? current && <AccountTrash accounts={current.trash} onRestore={(account) => setModal({ type: "restore_account", account })} />
          : <AssetOverview data={current} loading={loading} hideAmounts={hideAssetAmounts}
            onToggleAmounts={() => setHideAssetAmounts((hidden) => !hidden)}
            onValuation={(id) => openRecord("valuation", id)}
            onDistribution={(id) => openRecord("investment_distribution", id)}
            onEdit={(account) => setModal({ type: "account", account })} />)}
        {tab === "stocks" && <>
          <HoldingsPanel data={current} loading={loading} bookId={bookId} />
          <section className="surface" aria-labelledby="trade-records-title">
            <header className="section-head trade-records-head">
              <h2 id="trade-records-title">交易记录</h2>
              <div className="trade-date-slot">
                <span>截至</span>
                <div className="view-date-controls">
                  <input className="date-control" aria-label="交易记录截至日期" title="交易记录截至日期"
                    type="date" value={asOf} min="1900-01-01" max={currentDay}
                    onChange={(event) => { if (event.target.value && event.target.value <= currentDay) setAsOf(event.target.value); }} />
                  <button className="icon-button view-date-refresh" type="button" onClick={() => void refresh(asOf)} disabled={loading}
                    aria-label="刷新交易记录" title="刷新交易记录"><RefreshCw size={15} className={loading ? "spin" : ""} /></button>
                </div>
              </div>
              {hasBroker && <button className="text-button" type="button" onClick={() => openRecord("opening_security")}><Plus size={15} />登记期初股数</button>}
            </header>
            {current ? <EntryList entries={current.entries.filter(({ entry }) => isSecurity(entry))} accounts={accounts}
              emptyText="所选日期及之前暂无股票交易或分红记录。" onSelect={(record) => setModal({ type: "detail", record })} />
              : loading && <div className="empty" role="status"><RefreshCw size={18} className="spin" />正在读取交易记录…</div>}
          </section>
        </>}
        {sync && <footer className="sync-time"><CircleCheck size={14} />最近读取于 {sync.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Shanghai", hour12: false })}</footer>}
      </div>
    </main>
    {notice && <div className="toast" role="status"><CircleCheck size={18} />{notice}</div>}
    {modal && <Dialog key={modal.type} title={modalTitle(modal)} onClose={() => setModal(undefined)}>
      {modal.type === "cash_breakdown" && current && <CashBreakdown data={current} />}
      {modal.type === "statistics_entries" && <EntryList entries={modal.entries} accounts={accounts} emptyText="所选范围暂无记录。"
        onSelect={(record) => setModal({ type: "detail", record })} />}
      {modal.type === "account" && <AccountForm account={modal.account} onSave={onSave}
        onDelete={(account) => setModal({ type: "delete_account", account })} onClose={() => setModal(undefined)} />}
      {(modal.type === "delete_account" || modal.type === "restore_account") && <AccountLifecycleForm modal={modal}
        onSave={onSave} onClose={() => setModal(undefined)} />}
      {modal.type === "entry" && <EntryEditor accounts={accounts} defaultKind={modal.kind} preferredAccountId={modal.accountId} onSave={onSave} onClose={() => setModal(undefined)} />}
      {modal.type === "correct" && <EntryEditor accounts={accounts} original={modal.record} defaultKind={modal.record.entry.kind} onSave={onSave} onClose={() => setModal(undefined)} />}
      {modal.type === "detail" && <EntryDetail record={modal.record} bookId={bookId} accounts={accounts} onEdit={(record) => setModal({ type: "correct", record })} />}
    </Dialog>}
  </div>;
}

type BookEdit = { action: "create" } | { action: "rename" | "delete" | "restore"; book: Book };

function BookManager({ list, current, onSelect, onSave, error, onLogout }: {
  list: BookList; current: string; onSelect: (id: string) => void; onSave: (command: BookCommand) => Promise<void>;
  error: string; onLogout?: () => void;
}) {
  const [edit, setEdit] = useState<BookEdit>();
  if (edit) return <BookEditor edit={edit} onBack={() => setEdit(undefined)} onSave={async (command) => {
    await onSave(command);
    setEdit(undefined);
  }} />;

  return <div className="book-manager">
    <div className="book-manager-actions">
      <button className="button primary" type="button" onClick={() => setEdit({ action: "create" })}><Plus size={16} />新建账本</button>
    </div>
    {error && <div className="alert" role="alert">{error}</div>}
    <ul className="book-list">{list.books.map((book) => <li key={book.id}>
      <button className="book-choice" type="button" onClick={() => onSelect(book.id)} aria-current={book.id === current ? "true" : undefined}>
        {book.id === current ? <CircleCheck size={18} aria-hidden="true" /> : <BookOpen size={17} aria-hidden="true" />}
        <span>{book.name}</span>
      </button>
      <button className="icon-button" type="button" aria-label={`改名 ${book.name}`}
        onClick={() => setEdit({ action: "rename", book })}><Pencil size={16} /></button>
      <button className="icon-button" type="button" aria-label={`删除 ${book.name}`}
        title={list.books.length === 1 ? "请至少保留一个账本" : undefined} disabled={list.books.length === 1}
        onClick={() => setEdit({ action: "delete", book })}><Trash2 size={16} /></button>
    </li>)}</ul>
    {!!list.trash.length && <details className="book-trash">
      <summary>账本回收站 <ChevronDown size={15} aria-hidden="true" /></summary>
      <ul className="book-list">{list.trash.map((book) => <li key={book.id}>
        <span>{book.name}</span>
        <button className="text-button" type="button" aria-label={`恢复 ${book.name}`}
          onClick={() => setEdit({ action: "restore", book })}>恢复</button>
      </li>)}</ul>
    </details>}
    {onLogout && <button className="text-button book-logout" type="button" onClick={onLogout}><LogOut size={15} />退出登录</button>}
  </div>;
}

function BookEditor({ edit, onBack, onSave }: {
  edit: BookEdit; onBack: () => void; onSave: (command: BookCommand) => Promise<void>;
}) {
  const save = useSave<BookCommand>(onSave);
  const names = { create: "新建账本", rename: "修改账本名称", delete: "删除账本", restore: "恢复账本" };
  const naming = edit.action === "create" || edit.action === "rename";
  const deleting = edit.action === "delete";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = value(new FormData(event.currentTarget), "name").trim();
    if (edit.action === "create") void save.submit((operationId) => ({ action: "create", operationId, name }));
    else {
      const { action, book: { id, version } } = edit;
      if (action === "rename") void save.submit(() => ({ action, id, version, name }));
      else void save.submit(() => ({ action, id, version }));
    }
  }

  return <form className="entry-form" onSubmit={submit}>
    <h3 className="book-form-title">{names[edit.action]}</h3>
    {naming ? <Field label="账本名称"><input name="name" required maxLength={40}
      defaultValue={edit.action === "rename" ? edit.book.name : undefined} autoFocus /></Field>
      : <p className="confirmation-copy">{edit.action === "delete"
        ? `将「${edit.book.name}」移入账本回收站？其中的账户和流水可随账本恢复。`
        : edit.action === "restore" && `恢复「${edit.book.name}」及其中的账户和流水？`}</p>}
    <SaveBar error={save.error} busy={save.busy} onClose={onBack}
      label={deleting ? "移入回收站" : edit.action === "restore" ? "恢复" : "保存"} danger={deleting} />
  </form>;
}

function modalTitle(modal: Modal) {
  switch (modal.type) {
    case "cash_breakdown": return "账面汇总明细";
    case "statistics_entries": return modal.title;
    case "account": return modal.account ? "编辑账户" : "新增账户";
    case "delete_account": return "删除账户";
    case "restore_account": return "恢复账户";
    case "detail": return "记录详情";
    case "correct": return "更正记录";
    case "entry":
      if (modal.kind === "valuation") return "更新估值";
      if (modal.kind === "investment_distribution") return "登记分红到账";
      if (modal.kind === "opening_security") return "登记期初股数";
      return stockKinds.some((kind) => kind === modal.kind) ? "记录交易" : "记一笔";
  }
}

function SectionHead({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="section-head"><h2>{title}</h2>{children}</div>;
}

function Empty({ icon, text }: { icon: ReactNode; text: string }) {
  return <div className="empty"><span className="empty-icon">{icon}</span><p>{text}</p></div>;
}

function CashBreakdown({ data }: { data: Overview }) {
  return <div className="cash-breakdown">
    <p className="field-help">截至 {data.asOf}。日常资金净额等于资金账户余额加上信用账户余额。</p>
    {summarizeCash(data.accounts).map(({ currency, total, netCash, daily, groups, includesAssets }) => <section className="cash-breakdown-currency" key={currency}>
      <h3>{currencyNames[currency]}（{currency}）</h3>
      {groups.filter((group) => group.rows.length).map((group) => <details className="cash-breakdown-group" key={group.label}>
        <summary><span>{group.label}</span><strong>{group.rows.every((row) => row.amount === null) ? "待估值" : money(group.subtotal, currency)}</strong></summary>
        <ul>{group.rows.map(({ account, amount, date }) => <li key={account.id}>
          <span>{accountLabel(account)}{date && <small> · 估值于 {date}</small>}</span>
          <span>{amount === null ? "待估值" : money(amount, currency)}</span>
        </li>)}</ul>
      </details>)}
      <dl className="cash-breakdown-totals">
        {includesAssets && <div><dt>账面汇总</dt><dd>{money(total, currency)}</dd></div>}
        <div><dt>账面净现金</dt><dd>{money(netCash, currency)}</dd></div>
        <div><dt>日常资金净额</dt><dd>{money(daily, currency)}</dd></div>
      </dl>
    </section>)}
  </div>;
}

function AssetOverview({ data, loading, hideAmounts, onToggleAmounts, onValuation, onDistribution, onEdit }: {
  hideAmounts: boolean; onToggleAmounts: () => void;
  data?: Overview; loading: boolean;
  onValuation: (id: string) => void; onDistribution: (id: string) => void; onEdit: (account: Account) => void;
}) {
  const accounts = data?.accounts ?? [];
  const totals = summarizeAccountAssets(accounts);
  if (!totals.length) totals.push({ currency: "CNY", valued: 0, pending: 0, assets: "0.00", liabilities: "0.00", net: "0.00" });
  const format = (amount: string, currency: Currency) => hideAmounts ? "••••" : money(amount, currency);
  const waiting = totals.reduce((count, total) => count + total.pending, 0);
  return <div className="asset-overview">
    <section className="balance-hero asset-summary" aria-labelledby="asset-summary-title">
      <header>
        <h2 id="asset-summary-title">账面净资产</h2>
        <button className="icon-button asset-visibility" type="button" onClick={onToggleAmounts}
          aria-label={hideAmounts ? "显示资产金额" : "隐藏资产金额"} title={hideAmounts ? "显示金额" : "隐藏金额"}>
          {hideAmounts ? <EyeOff size={19} /> : <Eye size={19} />}
        </button>
      </header>
      <div className="asset-currencies" aria-busy={loading}>
        {data ? totals.map(({ currency, assets, liabilities, net, valued, pending }) => <div className="asset-currency" key={currency}>
          {totals.length > 1 && <p>{currencyNames[currency]}</p>}
          <strong className="balance-hero-amount">{valued || !pending ? format(net, currency) : "待估值"}</strong>
          <dl>
            <div><dt>总资产</dt><dd>{valued || !pending ? format(assets, currency) : "待估值"}</dd></div>
            <div><dt>总负债</dt><dd>{format(liabilities, currency)}</dd></div>
          </dl>
        </div>) : <strong className="balance-hero-amount" aria-label={loading ? "正在读取资产" : "暂无资产数据"}>—</strong>}
      </div>
      {waiting > 0 && <p className="asset-valuation-note">{waiting} 个账户待估值</p>}
    </section>

    {data && (accounts.length ? assetGroups.map((group) => {
      const members = accounts.filter((account) => group.kinds.includes(account.kind));
      if (!members.length) return null;
      const credit = group.id === "credit";
      return <details className="asset-account-group" key={group.id} data-group={group.id} open>
        <summary>
          <span className="asset-group-label"><strong>{group.label}</strong><span>{members.length} 个</span></span>
          <span className="asset-group-subtotals"><span>{credit ? "欠款" : "余额"}</span>
            {summarizeAccountAssets(members).map(({ currency, valued, liabilities, net }) => <strong key={currency}>
              {valued ? format(credit ? liabilities : net, currency) : "待估值"}
            </strong>)}
            <ChevronDown aria-hidden="true" size={17} />
          </span>
        </summary>
        <div className="surface asset-group-surface">
          <AccountList accounts={members} full hideAmounts={hideAmounts} onValuation={onValuation} onDistribution={onDistribution}
            distributionView={{ month: data.asOf.slice(0, 7), entries: data.entries }} onEdit={onEdit} />
        </div>
      </details>;
    }) : <section className="surface"><AccountList accounts={accounts} /></section>)}
  </div>;
}

function accountProviderName(account: Pick<Account, "bankName" | "moneyMarketProduct">) {
  return account.bankName ?? account.moneyMarketProduct;
}

function accountLabel(account: Pick<Account, "name" | "bankName" | "moneyMarketProduct">) {
  const provider = accountProviderName(account);
  return provider ? `${account.name} · ${provider}` : account.name;
}

function AccountList({ accounts, limit, full, hideAmounts = false, onValuation, onDistribution, distributionView, onEdit }: {
  accounts: Account[]; limit?: number; full?: boolean; hideAmounts?: boolean;
  onValuation?: (id: string) => void; onDistribution?: (id: string) => void; onEdit?: (account: Account) => void;
  distributionView?: { month: string; entries: RecordedEntry[] };
}) {
  if (!accounts.length) return <Empty icon={<Wallet size={20} />} text="新增账户后，余额会显示在这里。" />;
  return <ul className={full ? "plain-list asset-account-rows" : "plain-list"}>{accounts.slice(0, limit).map((account) => {
    const manual = usesValuation(account.kind);
    const Icon = isCreditAccount(account.kind) ? CreditCard :
      manual || account.kind === "broker" ? TrendingUp :
      account.kind === "bank" ? Landmark :
      account.kind === "earmarked" ? PiggyBank :
      countsAsNetCash(account.kind) ? Wallet : Banknote;
    const shown = accountBookValue(account);
    const format = (amount: string) => hideAmounts ? "••••" : money(amount, account.currency);
    const debt = full && !hideAmounts && shown !== null && new Amount(shown).lt(0);
    return <li className="account-row" key={account.id}>
      <div className="item-row">
        <span className="row-icon"><Icon size={17} /></span>
        <div className="item-label"><strong>{account.name}</strong><small>{accountProviderName(account) ?? accountNames[account.kind]} · {currencyNames[account.currency]}</small>
          {full && account.purpose && <small>{account.purpose}</small>}
          {full && account.monthlyDividendFrom && <small>
            {account.monthlyDividendFrom} 起预计每月分红
            {distributionView && distributionView.month >= account.monthlyDividendFrom && ` · ${dividendStatus(account, distributionView, hideAmounts)}`}
          </small>}
        </div>
        <div className="item-value"><strong className={debt ? "amount-out" : undefined}>{shown === null ? "待估值" : format(shown)}</strong>
          {account.kind === "broker" && <small>账面现金</small>}
          {manual && account.valuation && <small>估值于 {account.valuation.date}</small>}
          {full && account.kind === "broker" && <small>已结算 {format(account.settled)}{account.pending > 0 ? ` · ${account.pending} 笔待结算或待补交割日` : ""}</small>}
          {full && manual && !new Amount(account.balance).isZero() && <small>账面资金净流入 {format(account.balance)}</small>}
        </div>
      </div>
      {manual && onValuation && <div className="investment-account-actions">
        <button className="text-button" type="button" aria-label={`更新${account.name}估值`} onClick={() => onValuation(account.id)}>更新估值</button>
        {onDistribution && <button className="text-button" type="button" aria-label={`登记${account.name}分红`} onClick={() => onDistribution(account.id)}>登记分红</button>}
      </div>}
      {onEdit && <button className="icon-button asset-account-edit" type="button" title="编辑账户"
        aria-label={`编辑 ${accountLabel(account)}`} onClick={() => onEdit(account)}><Pencil size={16} /></button>}
    </li>;
  })}</ul>;
}

function dividendStatus(account: Account, view: { month: string; entries: RecordedEntry[] }, hideAmounts: boolean) {
  const total = view.entries.reduce((sum, { entry }) => entry.kind === "investment_distribution" &&
    entry.investmentAccountId === account.id && entry.month === view.month ? sum.plus(entry.amount) : sum, new Amount(0));
  return total.isZero() ? "本月待登记" : hideAmounts ? "本月已登记" : `本月已登记 ${money(total, account.currency)}`;
}

function AccountTrash({ accounts, onRestore }: { accounts: TrashedAccount[]; onRestore: (account: TrashedAccount) => void }) {
  return <section className="surface">
    <SectionHead title="账户回收站" />
    {accounts.length === 0 ? <Empty icon={<Trash2 size={20} />} text="回收站为空。" /> :
      <ul className="plain-list">{accounts.map((account) => <li className="account-row" key={account.id}>
        <div className="item-row"><span className="row-icon"><Trash2 size={16} /></span>
          <div className="item-label"><strong>{account.name}</strong>
            <small>{accountProviderName(account) ?? accountNames[account.kind]} · {currencyNames[account.currency]}</small></div>
        </div>
        <button className="text-button" aria-label={`恢复 ${accountLabel(account)}`} onClick={() => onRestore(account)}>恢复</button>
      </li>)}</ul>}
  </section>;
}

function LedgerPositions({ data }: { data: Overview }) {
  if (!data.positions.length) return <Empty icon={<TrendingUp size={21} />} text="当前没有股票持仓。" />;
  return <ul className="plain-list">{data.positions.map((item) => <li className="item-row" key={`${item.accountId}:${item.market}:${item.symbol}`}>
    <span className="row-icon"><TrendingUp size={17} /></span>
    <div className="item-label"><strong>{item.symbol}</strong><small>{marketInfo[item.market].label} · {data.accounts.find((a) => a.id === item.accountId)?.name}</small></div>
    <div className="item-value"><strong>{item.quantity} 股</strong></div>
  </li>)}</ul>;
}

function HoldingsPanel({ data, bookId, loading }: { data?: Overview; bookId: string; loading: boolean }) {
  const [feed, setFeed] = useState<SharedHoldingsResponse>();
  const [refreshing, setRefreshing] = useState(true);
  const requestNumber = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++requestNumber.current;
    setRefreshing(true);
    try {
      const next = await api<SharedHoldingsResponse>(bookPath("/api/shared-holdings", bookId));
      if (request === requestNumber.current) setFeed(next);
    } catch {
      if (request !== requestNumber.current) return;
      const message = "暂时无法连接账本服务。";
      setFeed((previous) => previous && "snapshot" in previous
        ? { status: "retained", snapshot: previous.snapshot, message } : { status: "unavailable", message });
    } finally {
      if (request === requestNumber.current) setRefreshing(false);
    }
  }, [bookId]);

  useEffect(() => {
    const refreshVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    void refresh();
    const interval = window.setInterval(refreshVisible, 60_000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      requestNumber.current++;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [refresh]);

  const useLedgerPositions = feed?.status === "disabled";
  const snapshot = feed && "snapshot" in feed ? feed.snapshot : undefined;
  const hasPositions = Boolean(snapshot?.holdings.length || snapshot?.brokerCash.length);
  const status = feed && "message" in feed && <p className="alert holdings-alert" role="status">
    {feed.status === "retained" ? "持仓暂未更新。当前显示上次成功读取的数据。" : "暂时无法读取持仓，请稍后刷新。"}
  </p>;
  const refreshButton = !useLedgerPositions && <button className="text-button" type="button" onClick={() => void refresh()} disabled={refreshing}>
    <RefreshCw size={14} className={refreshing ? "spin" : ""} />刷新持仓
  </button>;
  if (snapshot) return <section className="stock-dashboard" aria-label="当前持仓">
    <div className="stock-dashboard-head">
      <span>{snapshot.latestQuoteAt ? `行情 ${snapshot.latestQuoteAt}` : "暂无行情时间"}</span>
      {refreshButton}
    </div>
    {status}
    <StockSummary snapshot={snapshot} />
    <div className={hasPositions ? "stock-grid" : undefined}>
      <HoldingPositions snapshot={snapshot} />
      {hasPositions && <StockAllocation snapshot={snapshot} />}
    </div>
  </section>;

  return <section className="surface">
    <SectionHead title="当前持仓">
      {refreshButton}
    </SectionHead>
    {useLedgerPositions && data && <LedgerPositions data={data} />}
    {(!feed || (useLedgerPositions && !data && loading)) &&
      <Empty icon={<RefreshCw size={18} className="spin" />} text="正在读取持仓…" />}
    {status}
  </section>;
}

function StockSummary({ snapshot }: { snapshot: HoldingsSnapshot }) {
  const { marketValue, netInvested, cost, realized, unrealized } = snapshot.totals;
  const { portfolio } = snapshot;
  return <div className="summary-grid stock-summary">
    <article className="metric balance-card">
      <div className="metric-top"><span>证券投资资产</span><span className="metric-icon" aria-hidden="true"><TrendingUp size={18} /></span></div>
      <div className="metric-value"><HoldingAmount value={portfolio?.assets ?? null} /></div>
      <dl className="stock-assets">
        <div><dt>股票及 ETF 市值</dt><dd>{money(marketValue)}</dd></div>
      </dl>
    </article>
    <StockMetric label="证券交易净投入" value={netInvested} icon={<Banknote size={18} />}
      caption={netInvested === null ? "待核对交易流水" : undefined} />
    <StockMetric label="当前持仓成本" value={cost} icon={<Wallet size={18} />} />
    <StockMetric label="累计已实现盈亏" value={portfolio ? portfolio.realized : realized} signed icon={<CircleCheck size={18} />}
      caption={portfolio?.closedOverlap ? "数据重合，待核对" : undefined} />
    <StockMetric label="当前浮动盈亏" value={portfolio?.unrealized ?? unrealized} signed icon={<ChartNoAxesColumnIncreasing size={18} />} />
  </div>;
}

function StockMetric({ label, value, icon, caption, signed = false }: {
  label: string; value: string | null; icon: ReactNode; caption?: string; signed?: boolean;
}) {
  return <article className="metric">
    <div className="metric-top"><span>{label}</span><span className="metric-icon" aria-hidden="true">{icon}</span></div>
    <div className="metric-value"><HoldingAmount value={value} signed={signed} /></div>
    {caption && <p className="metric-caption">{caption}</p>}
  </article>;
}

function HoldingAmount({ value, signed = false }: { value: string | null; signed?: boolean }) {
  if (value === null) return <span className="holding-unavailable" aria-label="暂无数据">—</span>;
  const amount = new Amount(value);
  return <strong className={signed ? amountTone(amount) : undefined}>{signed && amount.gt(0) && "+"}{money(amount)}</strong>;
}

function HoldingPositions({ snapshot }: { snapshot: HoldingsSnapshot }) {
  const [selectedCode, setSelectedCode] = useState<string>();
  const holding = snapshot.holdings.find(({ code }) => code === selectedCode);
  const cash = snapshot.brokerCash.find(({ code }) => code === selectedCode);
  const selected = holding ?? cash;
  const items = [
    ...snapshot.brokerCash.map(({ code, name, amount }) => ({ code, name, amount, caption: undefined, icon: Wallet })),
    ...snapshot.holdings.map(({ code, name, marketValue }) => ({ code, name, amount: marketValue, caption: code, icon: TrendingUp })),
  ];

  return <>
    <details className="surface holding-list" open>
      <summary className="section-head"><span>持仓明细</span><ChevronDown size={17} aria-hidden="true" /></summary>
      {items.length ? <ul className="plain-list">
        {items.map(({ code, name, amount, caption, icon: Icon }) => <li key={code}>
          <button className="item-row row-button" type="button" aria-haspopup="dialog" onClick={() => setSelectedCode(code)}>
            <span className="row-icon" aria-hidden="true"><Icon size={17} /></span>
            <span className="item-label"><strong>{name}</strong>{caption && <small>{caption}</small>}</span>
            <span className="item-value"><strong>{money(amount)}</strong></span>
            <ChevronRight className="row-arrow" size={15} aria-hidden="true" />
          </button>
        </li>)}
      </ul> : <Empty icon={<TrendingUp size={20} />} text="暂无持仓与券商资金。" />}
    </details>
    {selected && <Dialog title={selected.name} onClose={() => setSelectedCode(undefined)}>
      {holding ? <HoldingMetrics holding={holding} /> : cash && <dl className="holding-metrics">
        <div><dt>余额</dt><dd><HoldingAmount value={cash.amount} /></dd></div>
      </dl>}
    </Dialog>}
  </>;
}

function HoldingMetrics({ holding }: { holding: SharedHolding }) {
  const { code, shares, price, marketValue, cost, unrealized, netInvested, quoteAt, dividendYield } = holding;
  return <dl className="holding-metrics">
    <div><dt>证券代码</dt><dd>{code}</dd></div>
    <div><dt>持有数量</dt><dd><strong>{shares} 股/份</strong></dd></div>
    <div><dt>当前市值</dt><dd><HoldingAmount value={marketValue} /></dd></div>
    <div><dt>收盘价</dt><dd>{price === null
      ? <span className="holding-unavailable" aria-label="暂无收盘价">—</span> : <strong>¥{price}</strong>}
      {quoteAt && <small className="holding-quote-date">{quoteAt}</small>}
    </dd></div>
    <div><dt>实际净投入</dt><dd><HoldingAmount value={netInvested} /></dd></div>
    <div><dt>持仓成本</dt><dd><HoldingAmount value={cost} /></dd></div>
    <div><dt>浮动盈亏</dt><dd><HoldingAmount value={unrealized} signed /></dd></div>
    <div><dt>股息率{dividendYield && <small> {dividendYield.year}年</small>}</dt><dd><StockYield value={dividendYield} /></dd></div>
  </dl>;
}

function StockYield({ value }: { value: SharedHolding["dividendYield"] }) {
  if (value === null) return <span className="holding-unavailable" aria-label="暂无股息率数据">—</span>;
  return <details className="holding-yield">
    <summary aria-label={`${value.year}年股息率 ${value.percent}%，查看分红依据`}><strong>{value.percent}%</strong><ChevronDown size={13} aria-hidden="true" /></summary>
    <p>每股/份分红 ¥{value.perShare} ÷ 收盘价</p>
    <div>{value.sources.map((url, index) => <a key={url} href={url} target="_blank" rel="noreferrer">
      {value.sources.length === 1 ? "分红披露" : `披露 ${index + 1}`}
    </a>)}</div>
  </details>;
}

function StockAllocation({ snapshot }: { snapshot: HoldingsSnapshot }) {
  const positions = [
    ...snapshot.holdings.map(({ name, code, marketValue }) => ({ name, code, value: new Amount(marketValue), cash: false })),
    ...snapshot.brokerCash.map(({ name, code, amount }) => ({ name, code, value: new Amount(amount), cash: true })),
  ].sort((a, b) => b.value.comparedTo(a.value));
  const assets = positions.filter(({ value }) => value.gt(0));
  const total = assets.reduce((sum, { value }) => sum.plus(value), new Amount(0));
  const shares = assets.map(({ value }) => value.div(total).times(100).toNumber());
  const label = positions.some(({ value }) => value.lt(0)) ? "正值资产" :
    snapshot.brokerCash.length ? "证券投资资产" : "持仓市值";
  return <section className="surface">
    <SectionHead title="持仓占比" />
    <div className="stock-breakdown">
      {assets.length > 0 && <BreakdownRing shares={shares} label={label} total={money(total)} />}
      <ul>{positions.map(({ code, name, value, cash }, index) => {
        const share = shares[index];
        return <li key={code} className={cash ? "stock-cash-allocation" : undefined}>
          <span className="category-dot" style={{ backgroundColor: share === undefined ? "var(--line)" : breakdownColors[index % breakdownColors.length] }} />
          <span>{name}{cash && <small> {money(value)}</small>}</span>
          {share !== undefined && <strong>{share.toFixed(1)}%</strong>}
        </li>;
      })}</ul>
    </div>
  </section>;
}

function entryAccount(entry: Entry, accounts: Account[]) {
  const source = entry.kind === "transfer" ? entry.fromId :
    entry.kind === "investment_distribution" ? entry.investmentAccountId : entry.accountId;
  const destination = entry.kind === "transfer" ? entry.toId :
    entry.kind === "investment_distribution" ? entry.accountId : undefined;
  const first = accounts.find((account) => account.id === source);
  const second = accounts.find((account) => account.id === destination);
  const from = first ? accountLabel(first) : "";
  return { currency: first?.currency ?? "CNY", name: second ? `${from} → ${accountLabel(second)}` : from };
}

function entryValue(entry: Entry, currency: Currency) {
  if (entry.kind === "opening_security") return `${entry.quantity} 股`;
  if (entry.kind === "buy" || entry.kind === "sell") {
    const gross = new Amount(entry.quantity).mul(entry.price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return money((entry.kind === "buy" ? gross.neg() : gross).minus(entry.fee).minus(entry.tax), currency);
  }
  return money(entry.kind === "expense" ? new Amount(entry.amount).neg() : entry.amount, currency);
}

function EntryList({ entries, accounts, onSelect, emptyText = "这个日期之前还没有记录。", ledger = false }: {
  entries: RecordedEntry[]; accounts: Account[]; onSelect: (record: RecordedEntry) => void; emptyText?: string; ledger?: boolean;
}) {
  if (!entries.length) return <Empty icon={<BookOpen size={20} />} text={emptyText} />;
  return <ul className={ledger ? "plain-list ledger-rows" : "plain-list"}>{entries.map((record) => {
    const { entry } = record;
    const { currency, name } = entryAccount(entry, accounts);
    const Icon = entry.kind === "transfer" ? ArrowLeftRight : entry.kind === "expense" || entry.kind === "buy" ? ArrowUpRight : ArrowDownLeft;
    const note = entry.kind === "investment_distribution" ? entry.month : "category" in entry ? entry.category : "symbol" in entry ? entry.symbol : "";
    const headline = ledger && "category" in entry ? entry.category : `${eventNames[entry.kind]}${note ? ` · ${note}` : ""}`;
    const secondary = ledger ? entry.memo : `${name} · ${entry.date}`;
    return <li key={record.id}><button className="item-row row-button" type="button" onClick={() => onSelect(record)}>
      <span className={`row-icon ${entry.kind === "expense" ? "warm" : entry.kind === "income" && ledger ? "positive" : ""}`}><Icon size={17} /></span>
      <span className="item-label"><strong>{headline}</strong>{secondary && <small>{secondary}</small>}</span>
      <span className="item-value"><strong className={ledger && entry.kind === "income" ? "amount-in" : undefined}>
        {ledger && entry.kind === "income" && "+"}{entryValue(entry, currency)}</strong>{ledger && name && <small>{name}</small>}</span>
      <ChevronRight className="row-arrow" size={15} />
    </button></li>;
  })}</ul>;
}

function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog className="dialog" ref={ref} aria-labelledby="dialog-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <div className="dialog-heading"><h2 id="dialog-title">{title}</h2><button className="icon-button" type="button" aria-label="关闭" onClick={onClose}><X size={20} /></button></div>
    {children}
  </dialog>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

function useSave<T>(onSave: (command: T) => Promise<void>) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const retry = useRef<{ content: string; id: string }>(null);
  async function submit(makeCommand: (operationId: string) => T) {
    if (locked.current) return;
    const content = JSON.stringify(makeCommand(""));
    if (retry.current?.content !== content) retry.current = { content, id: crypto.randomUUID() };
    locked.current = true;
    setBusy(true);
    setError("");
    try { await onSave(makeCommand(retry.current.id)); }
    catch (problem) { setError(problem instanceof Error ? problem.message : "提交失败，请重试"); }
    finally { locked.current = false; setBusy(false); }
  }
  return { error, busy, submit };
}

function SaveBar({ error, busy, onClose, extra, label = "保存", danger = false }: {
  error: string; busy: boolean; onClose: () => void; extra?: ReactNode; label?: string; danger?: boolean;
}) {
  return <>{error && <div className="alert" role="alert">{error}</div>}
    <div className="form-actions">{extra}<button className="button" type="button" onClick={onClose}>取消</button>
      <button className={danger ? "button primary danger" : "button primary"} disabled={busy}>{busy ? "处理中…" : label}</button></div></>;
}

function value(form: FormData, key: string) {
  return String(form.get(key) ?? "");
}

type ProviderChoices = { label: string; item: string; options: readonly string[] };
const bankChoices: ProviderChoices = {
  label: "开户银行", item: "银行", options: [
    "招商银行", "交通银行", "中国工商银行", "中国农业银行", "中国银行", "中国建设银行", "中国邮政储蓄银行",
    "平安银行", "中信银行", "兴业银行", "浦发银行", "中国光大银行", "中国民生银行", "广发银行",
    "华夏银行", "北京银行", "上海银行", "江苏银行", "南京银行", "宁波银行", "微众银行", "网商银行",
  ],
};
const moneyMarketChoices: ProviderChoices = { label: "理财产品", item: "产品", options: ["余额宝", "零钱通"] };
const customProvider = "__custom__";

function providerChoices(kind: AccountKind) {
  if (kind === "bank") return bankChoices;
  if (kind === "money_market") return moneyMarketChoices;
}

function ProviderField({ choices, initial }: { choices: ProviderChoices; initial?: string | null }) {
  const initialIsCustom = !!initial && !choices.options.includes(initial);
  const [selected, setSelected] = useState(initialIsCustom ? customProvider : initial ?? "");
  return <>
    <Field label={`${choices.label}（选填）`}><select name="provider" value={selected} onChange={(event) => setSelected(event.target.value)}>
      <option value="">请选择{choices.item}</option>
      {choices.options.map((option) => <option key={option} value={option}>{option}</option>)}
      <option value={customProvider}>其他{choices.item}（手动填写）</option>
    </select></Field>
    {selected === customProvider && <Field label={`${choices.item}名称`}><input name="customProvider" defaultValue={initialIsCustom ? initial ?? "" : ""}
      placeholder={`输入${choices.label}`} required maxLength={40} /></Field>}
  </>;
}

function providerFromForm(form: FormData) {
  const selected = value(form, "provider");
  return (selected === customProvider ? value(form, "customProvider").trim() : selected) || null;
}

const savingsPresets = [
  { name: "家庭保险基金", purpose: "为父母预留商业保险保费和后续社保缴费" },
  { name: "生活备用金", purpose: "应付临时生活开支和突发情况" },
  { name: "购车基金", purpose: "为购车预留资金" },
  { name: "奖励基金", purpose: "购买大件电子产品或外出旅游" },
];

function AccountForm({ account, onSave, onDelete, onClose }: {
  account?: Account; onSave: (command: Command) => Promise<void>; onDelete: (account: Account) => void; onClose: () => void;
}) {
  const save = useSave(onSave);
  const [kind, setKind] = useState<AccountKind>(account?.kind ?? "bank");
  const storedProvider = account && accountProviderName(account);
  const inferredProvider = account && !storedProvider
    ? providerChoices(account.kind)?.options.find((option) => account.name.endsWith(`（${option}）`) || account.name.endsWith(`(${option})`))
    : undefined;
  const inferredName = inferredProvider ? account?.name.slice(0, -(inferredProvider.length + 2)).trim() : undefined;
  const [name, setName] = useState(inferredName || account?.name || "");
  const [purpose, setPurpose] = useState(account?.purpose ?? "");
  const manual = usesValuation(kind);
  const earmarked = kind === "earmarked";
  const choices = providerChoices(kind);
  const lockedClassification = !!account?.activityCount;
  const openingRequired = !manual || account?.opening != null;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const provider = providerFromForm(form);
    const fields = {
      name, kind, purpose: earmarked ? purpose.trim() || undefined : undefined,
      bankName: kind === "bank" ? provider ?? undefined : undefined,
      moneyMarketProduct: kind === "money_market" ? provider : undefined,
      summaryMode: value(form, "summaryMode") as SummaryMode,
      monthlyDividendFrom: manual ? value(form, "monthlyDividendFrom") || null : undefined,
      currency: lockedClassification && account ? account.currency : value(form, "currency") as Currency,
      date: value(form, "date") || undefined, opening: value(form, "opening") || undefined,
    };
    void save.submit((operationId) => account
      ? { action: "update_account", operationId, accountId: account.id, version: account.version, ...fields }
      : { action: "account", operationId, ...fields });
  }
  return <form className="entry-form" onSubmit={submit}>
    <Field label="账户名称"><input name="name" placeholder={earmarked ? "例如 家庭保险基金" : "例如 生活开支"}
      required maxLength={60} autoFocus value={name} onChange={(event) => setName(event.target.value)} /></Field>
    <div className="field-pair">
      <Field label="账户类型"><select name="kind" value={kind} disabled={lockedClassification} onChange={(event) => setKind(event.target.value as AccountKind)}>
        {accountGroups.map((group) => <optgroup key={group.label} label={group.label}>
          {group.kinds.map((id) => <option key={id} value={id}>{accountNames[id]}</option>)}
        </optgroup>)}
      </select></Field>
      <Field label="币种"><select name="currency" defaultValue={account?.currency ?? "CNY"} disabled={lockedClassification}>
        {currencies.map((item) => <option key={item} value={item}>{currencyNames[item]} ({item})</option>)}</select></Field>
    </div>
    {lockedClassification && <p className="field-help">该账户已有流水，类型和币种沿用原流水的设置。</p>}
    {choices && <ProviderField key={kind} choices={choices} initial={account?.kind === kind ? storedProvider ?? inferredProvider : undefined} />}
    {earmarked && <>
      <fieldset className="account-presets">
        <legend>用途模板（选填）</legend>
        <div>{savingsPresets.map((preset) => <button className="button" type="button" key={preset.name} onClick={() => {
          setName(preset.name);
          setPurpose(preset.purpose);
        }}>{preset.name}</button>)}</div>
      </fieldset>
      <Field label="用途备注（选填）"><input name="purpose" maxLength={120} value={purpose} onChange={(event) => setPurpose(event.target.value)} /></Field>
    </>}
    <div className="field-pair" key={String(manual)}>
      <Field label={openingRequired ? "期初日期" : "期初日期（选填）"}><input name="date" type="date" max={today()} required={openingRequired}
        defaultValue={account?.openedOn ?? (manual ? "" : today())} /></Field>
      <Field label={manual ? (openingRequired ? "期初市值" : "期初市值（选填）") : kind === "broker" ? "期初现金余额" : "期初余额"}><input name="opening" inputMode="decimal"
        defaultValue={account?.opening ?? (manual ? "" : "0")} required={openingRequired} /></Field>
    </div>
    {kind === "broker" && <p className="field-help">填写券商对账单的现金余额。已有股票的期初股数可在「股票 → 交易记录」登记。</p>}
    <Field label="总览汇总"><select name="summaryMode" defaultValue={account?.summaryMode ?? "auto"}>
      <option value="auto">按账户类型自动</option>
      <option value="include">纳入账面汇总</option>
      <option value="exclude">从账面汇总排除</option>
    </select></Field>
    {manual && <>
      <p className="field-help">纳入汇总时使用最近一次估值。</p>
      <Field label="每月分红起始月份（选填）"><input name="monthlyDividendFrom" placeholder="YYYY-MM"
        pattern="[0-9]{4}-(0[1-9]|1[0-2])" defaultValue={account?.monthlyDividendFrom ?? ""} /></Field>
    </>}
    {!account && kind !== "broker" && <p className="field-help">{earmarked ? "如果钱已记在银行卡或钱包里，期初余额填 0，再登记一笔转入专项账户的转账。" :
      manual ? "可以先建账户，拿到对账单后再填市值。" :
      isCreditAccount(kind) ? "期初欠款用负数填写。消费记支出，还款记转账。" : "同一账户的不同币种分别建立。"}</p>}
    <SaveBar error={save.error} busy={save.busy} onClose={onClose} extra={account &&
      <button className="button danger delete-account" type="button" disabled={save.busy} onClick={() => onDelete(account)}>
        <Trash2 size={16} />删除账户
      </button>} />
  </form>;
}

function AccountLifecycleForm({ modal, onSave, onClose }: {
  modal: Extract<Modal, { type: "delete_account" | "restore_account" }>;
  onSave: (command: Command) => Promise<void>;
  onClose: () => void;
}) {
  const save = useSave(onSave);
  const deleting = modal.type === "delete_account";
  return <form className="entry-form" onSubmit={(event) => {
    event.preventDefault();
    void save.submit((operationId) => ({
      action: modal.type, operationId, accountId: modal.account.id, version: modal.account.version,
    }));
  }}>
    <p className="confirmation-copy">{deleting
      ? `将「${accountLabel(modal.account)}」及其关联流水移到回收站？相关转账会同时从两边的余额移除。`
      : `恢复「${accountLabel(modal.account)}」及其关联流水？涉及其他已删除账户的转账会在两边都恢复后重新计入。`}</p>
    <SaveBar error={save.error} busy={save.busy} onClose={onClose} label={deleting ? "移到回收站" : "恢复账户"} danger={deleting} />
  </form>;
}

const personalKinds = ["expense", "income", "transfer"] as const;
const stockKinds = ["buy", "sell", "dividend"] as const;

function EntryEditor({ accounts, defaultKind, original, preferredAccountId, onSave, onClose }: {
  accounts: Account[]; defaultKind: EntryKind; original?: RecordedEntry; preferredAccountId?: string;
  onSave: (command: Command) => Promise<void>; onClose: () => void;
}) {
  const [kind, setKind] = useState(defaultKind);
  let choices: readonly EntryKind[] = [defaultKind];
  if (!original && (personalKinds as readonly EntryKind[]).includes(defaultKind)) choices = personalKinds;
  if (!original && (stockKinds as readonly EntryKind[]).includes(defaultKind)) choices = stockKinds;
  return <>
    {choices.length > 1 && <div className="entry-tabs" aria-label="记录类型">{choices.map((item) => <button type="button" aria-pressed={kind === item} className={kind === item ? "active" : ""} key={item} onClick={() => setKind(item)}>{eventNames[item]}</button>)}</div>}
    <EntryForm key={kind} kind={kind} accounts={accounts} original={original} preferredAccountId={preferredAccountId} onSave={onSave} onClose={onClose} />
  </>;
}

function EntryForm({ kind, accounts, original, preferredAccountId, onSave, onClose }: {
  kind: EntryKind; accounts: Account[]; original?: RecordedEntry; preferredAccountId?: string;
  onSave: (command: Command) => Promise<void>; onClose: () => void;
}) {
  const initial = original?.entry;
  const trades = kind === "buy" || kind === "sell";
  const distribution = kind === "investment_distribution";
  const needsDestination = kind === "transfer" || distribution;
  const stock = trades || kind === "opening_security" || kind === "dividend";
  const validAccounts = accounts.filter((account) => {
    if (stock) return account.kind === "broker";
    if (kind === "valuation" || distribution) return usesValuation(account.kind);
    return true;
  });
  const initialAccount = initial?.kind === "transfer" ? initial.fromId :
    initial?.kind === "investment_distribution" ? initial.investmentAccountId :
    initial?.accountId ?? preferredAccountId ?? validAccounts[0]?.id;
  const [accountId, setAccountId] = useState(initialAccount ?? "");
  const account = validAccounts.find((item) => item.id === accountId);
  const destinations = accounts.filter((item) => item.id !== accountId && item.currency === account?.currency
    && (!distribution || acceptsInvestmentDistribution(item.kind)));
  const markets = marketKeys.filter((item) => marketInfo[item].currency === account?.currency);
  const save = useSave(onSave);
  const canSave = !!account && (!needsDestination || destinations.length > 0);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    const form = new FormData(event.currentTarget);
    const date = kind === "opening_security" || kind === "opening_cash" ? account.openedOn ?? "" : value(form, "date");
    const base = { date, memo: value(form, "memo") };
    const amount = value(form, "amount");
    const security = { market: value(form, "market") as Market, symbol: value(form, "symbol") };
    const quantity = value(form, "quantity");
    let entry: Entry;
    switch (kind) {
      case "transfer": entry = { ...base, kind, fromId: accountId, toId: value(form, "destination"), amount }; break;
      case "investment_distribution":
        entry = { ...base, kind, investmentAccountId: accountId, accountId: value(form, "destination"),
          month: value(form, "distributionMonth") || date.slice(0, 7), amount };
        break;
      case "income":
      case "expense": entry = { ...base, kind, accountId, amount, category: value(form, "category") }; break;
      case "opening_cash": entry = { ...base, kind, accountId, amount }; break;
      case "valuation": entry = { ...base, kind, accountId, amount }; break;
      case "opening_security": entry = { ...base, ...security, kind, accountId, quantity, cost: value(form, "cost") || undefined }; break;
      case "dividend": entry = { ...base, ...security, kind, accountId, amount }; break;
      case "buy":
      case "sell": entry = { ...base, ...security, kind, accountId, quantity, price: value(form, "price"),
        fee: value(form, "fee") || "0", tax: value(form, "tax") || "0", settlement: value(form, "settlement") || undefined }; break;
    }
    void save.submit((operationId) => original
      ? { action: "correct", operationId, eventId: original.id, revision: original.revision, entry }
      : { action: "record", operationId, entry });
  }

  return <form className="entry-form" onSubmit={submit}>
    <div className="field-pair">
      <Field label={kind === "transfer" ? "转出账户" : distribution ? "分红来源" : "账户"}><select required value={accountId} disabled={kind === "opening_cash"} onChange={(event) => setAccountId(event.target.value)}>
        {!validAccounts.length && <option value="">请先新增{stock ? "券商" : ""}账户</option>}
        {validAccounts.map((item) => <option key={item.id} value={item.id}>{accountLabel(item)} ({item.currency})</option>)}
      </select></Field>
      <Field label={kind === "opening_security" || kind === "opening_cash" ? "期初日期" : trades ? "成交日期" : kind === "valuation" ? "估值日期" : distribution ? "到账日期" : "日期"}>
        {kind === "opening_security" || kind === "opening_cash" ? <input type="date" value={account?.openedOn ?? ""} disabled /> : <input name="date" type="date" max={today()} min={account?.openedOn ?? undefined} defaultValue={initial?.date ?? today()} required />}
      </Field>
    </div>
    {needsDestination && <Field label={distribution ? "收款账户" : "转入账户"}>
      <select name="destination" key={accountId} required defaultValue={initial?.kind === "transfer" ? initial.toId :
        initial?.kind === "investment_distribution" ? initial.accountId : destinations[0]?.id}>
      {!destinations.length && <option value="">需要另一个同币种账户</option>}
      {destinations.map((item) => <option key={item.id} value={item.id}>{accountLabel(item)} ({item.currency})</option>)}
    </select></Field>}
    {distribution && <Field label="分红所属月份（选填）"><input name="distributionMonth" placeholder="留空使用到账月份"
      pattern="[0-9]{4}-(0[1-9]|1[0-2])" defaultValue={initial?.kind === "investment_distribution" ? initial.month : ""} /></Field>}
    {stock && <div className="field-pair">
      <Field label="交易所"><select name="market" key={account?.currency} required
        defaultValue={initial && "market" in initial && markets.includes(initial.market) ? initial.market : markets[0]}>
        {markets.map((item) => <option value={item} key={item}>{marketInfo[item].label}</option>)}
      </select></Field>
      <Field label="证券代码"><input name="symbol" required maxLength={12} placeholder="例如 600519" defaultValue={initial && "symbol" in initial ? initial.symbol : ""} /></Field>
    </div>}
    {(trades || kind === "opening_security") ? <>
      <div className="field-pair"><Field label="股数"><input name="quantity" inputMode="decimal" required defaultValue={initial && "quantity" in initial ? initial.quantity : ""} /></Field>
        {trades ? <Field label="成交单价"><input name="price" inputMode="decimal" required defaultValue={initial && "price" in initial ? initial.price : ""} /></Field>
          : <Field label="总成本（选填）"><input name="cost" inputMode="decimal" defaultValue={initial?.kind === "opening_security" ? initial.cost : ""} /></Field>}
      </div>
      {trades && <>
        <div className="field-pair">
          <Field label="手续费"><input name="fee" inputMode="decimal" defaultValue={initial && "fee" in initial ? initial.fee : "0"} /></Field>
          <Field label="税费"><input name="tax" inputMode="decimal" defaultValue={initial && "tax" in initial ? initial.tax : "0"} /></Field>
        </div>
        <Field label="交割日（选填）"><input name="settlement" type="date" defaultValue={initial && "settlement" in initial ? initial.settlement : ""} /></Field>
      </>}
    </> : <div className={kind === "expense" || kind === "income" ? "field-pair" : ""}>
      <Field label={`${kind === "valuation" ? "账户总市值" : "金额"}${account ? `（${account.currency}）` : ""}`}><input name="amount" inputMode="decimal" required defaultValue={initial && "amount" in initial ? initial.amount : ""} /></Field>
      {(kind === "expense" || kind === "income") && <Field label="分类"><input name="category" maxLength={40} required placeholder={kind === "expense" ? "例如 餐饮" : "例如 工资"}
        defaultValue={initial && "category" in initial ? initial.category : ""} /></Field>}
    </div>}
    <Field label="备注（选填）"><input name="memo" maxLength={200} defaultValue={initial?.memo} /></Field>
    {distribution && <p className="field-help">分红按实收金额记入收款账户。拿到分红后的估值时，可在账户页更新市值。</p>}
    {canSave ? <SaveBar error={save.error} busy={save.busy} onClose={onClose} /> : <p className="field-help">请先在账户页添加需要的账户。</p>}
  </form>;
}

function EntryDetail({ record, bookId, accounts, onEdit }: { record: RecordedEntry; bookId: string; accounts: Account[]; onEdit: (record: RecordedEntry) => void }) {
  const [history, setHistory] = useState<RecordedEntry[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api<{ history: RecordedEntry[] }>(bookPath(`/api/ledger?eventId=${record.id}`, bookId))
      .then((result) => { if (active) setHistory(result.history); })
      .catch((problem) => { if (active) setError(problem instanceof Error ? problem.message : "无法读取历史版本"); });
    return () => { active = false; };
  }, [record.id, bookId]);
  return <div className="detail-pane">
    {(history ?? [record]).map(({ entry, revision, recordedAt }) => {
      const account = entryAccount(entry, accounts);
      return <section key={revision} className="detail-version">
        <div className="detail-meta"><strong>{eventNames[entry.kind]}{ "symbol" in entry ? ` · ${entry.symbol}` : ""}</strong><span>版本 {revision}</span></div>
        <div className="detail-amount">{entryValue(entry, account.currency)}</div>
        <p>{account.name} · {entry.date}{"category" in entry ? ` · ${entry.category}` : ""}</p>
        {entry.kind === "investment_distribution" && <p>分红所属月份 {entry.month}</p>}
        {("price" in entry) && <p>{entry.quantity} 股 × {entry.price} {account.currency} · 手续费 {entry.fee} · 税费 {entry.tax}<br />交割日 {entry.settlement ?? "待补"}</p>}
        {entry.kind === "opening_security" && <p>总成本 {entry.cost === undefined ? "待补" : money(entry.cost, account.currency)}</p>}
        {entry.memo && <p>{entry.memo}</p>}
        <p>保存于 {new Date(recordedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</p>
      </section>;
    })}
    {error && <div className="alert" role="alert">{error}</div>}
    <div className="form-actions"><button className="button primary" onClick={() => onEdit(history?.[0] ?? record)}><Clock3 size={16} />更正记录</button></div>
  </div>;
}

function SignIn({ onLogin }: { onLogin: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try { await api("/api/session", { email: value(form, "email"), password: value(form, "password") }); onLogin(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : "登录失败"); }
    finally { setBusy(false); }
  }
  return <div className="center-shell"><Brand /><form className="surface login-form" onSubmit={submit}>
    <h1>登录账本</h1>
    <Field label="邮箱"><input name="email" type="email" autoComplete="username" required /></Field>
    <Field label="密码"><input name="password" type="password" autoComplete="current-password" required /></Field>
    {error && <div className="alert" role="alert">{error}</div>}
    <button className="button primary" disabled={busy}>{busy ? "正在登录…" : "登录"}</button>
  </form></div>;
}
