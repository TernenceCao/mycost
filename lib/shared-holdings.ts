import { readFile, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { parse } from "csv-parse/sync";
import Decimal from "decimal.js";
import { z } from "zod";
import { date, today } from "./model";

export interface HoldingDividendYield {
  year: number;
  perShare: string;
  percent: string;
  sources: string[];
}

export interface SharedHolding {
  code: string;
  name: string;
  shares: string;
  price: string | null;
  marketValue: string;
  cost: string;
  unrealized: string;
  realized: string | null;
  realizedFromTrades?: string | null;
  netInvested: string | null;
  dividendYield: HoldingDividendYield | null;
  quoteAt: string | null;
}

export interface BrokerCash {
  code: string;
  name: string;
  amount: string;
}

export interface ClosedTrade {
  reference: string;
  name: string;
  code: string | null;
  openedOn: string | null;
  closedOn: string;
  realized: string;
  returnPercent: string | null;
}

export interface RepoTrade {
  broker: string;
  openedOn: string;
  principal: string;
  receivedOn: string | null;
  realized: string | null;
  pendingInterest: string | null;
}

export interface HoldingsSnapshot {
  latestQuoteAt: string | null;
  holdings: SharedHolding[];
  brokerCash: BrokerCash[];
  totals: {
    marketValue: string;
    cost: string;
    unrealized: string;
    realized: string | null;
    realizedFromTrades?: string | null;
    netInvested: string | null;
  };
  portfolio?: {
    cash: string | null;
    assets: string | null;
    realized: string | null;
    unrealized: string;
    closedTrades: ClosedTrade[];
    eastmoneyRealized: string | null;
    closedOverlap: boolean;
    repos: RepoTrade[] | null;
    repoRealized: string | null;
    repoPendingInterest: string | null;
  };
}

export type SharedHoldingsResponse =
  | { status: "disabled" }
  | { status: "ready"; snapshot: HoldingsSnapshot }
  | { status: "retained"; snapshot: HoldingsSnapshot; message: string }
  | { status: "unavailable"; message: string };

const Amount = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const decimalPattern = /^[+-]?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?$/;
const symbolPattern = /^\d{6}$/;
const csvOptions = { bom: true, trim: true, skip_empty_lines: true };

const dividendReference = z.record(z.string().regex(symbolPattern), z.object({
  year: z.number().int().min(1900).max(2199),
  perShare: z.string().regex(/^\d+(?:\.\d+)?$/),
  sources: z.array(z.url({ protocol: /^https$/ })).min(1),
}));
const columns = {
  code: "证券代码", name: "股票名称", shares: "持有股数", price: "现价(元/股)",
  marketValue: "当前市值(元)", cost: "持仓成本(元)", unrealized: "浮动盈亏(元)", quoteAt: "行情更新时间",
};

class HoldingsFileError extends Error {}

function decimal(value: string, column: string, row: number) {
  const amount = optionalDecimal(value);
  if (amount === null) throw new HoldingsFileError(`持仓 CSV 第 ${row} 行的「${column}」需要有效数字。`);
  return amount;
}

function optionalDecimal(value: string | undefined) {
  return value && decimalPattern.test(value) ? value.replaceAll(",", "").replace(/^\+/, "") : null;
}

function columnsIn(header: string[] | undefined, labels: string[]) {
  return labels.map((label) => header?.findIndex((column) => column.normalize("NFKC") === label) ?? -1);
}

function sumAmounts(values: readonly string[]) {
  return values.reduce((total, value) => total.plus(value), new Amount(0));
}

function quoteTime(value: string, row: number) {
  if (!value) return null;
  const match = /^(\d{4}-\d{2}-\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)$/.exec(value);
  if (!match || !date.safeParse(match[1]).success) throw new HoldingsFileError(`持仓 CSV 第 ${row} 行的行情时间格式有误。`);
  return `${match[1]} ${match[2]}`;
}

export function parseHoldingsCsv(contents: Buffer | string): HoldingsSnapshot {
  let records: string[][];
  try {
    records = parse(contents, csvOptions);
  } catch {
    throw new HoldingsFileError("持仓 CSV 的格式不完整，稍后会重新读取。");
  }
  const [header, ...rows] = records;
  const indexes = Object.fromEntries(Object.entries(columns).map(([key, label]) => [
    key, header?.findIndex((cell) => cell.normalize("NFKC") === label) ?? -1,
  ])) as Record<keyof typeof columns, number>;
  if (Object.values(indexes).some((index) => index < 0)) throw new HoldingsFileError("持仓 CSV 缺少所需表头。");
  const subtotalIndex = rows.findIndex((row) => row[indexes.code] === "合计");
  if (subtotalIndex < 0) throw new HoldingsFileError("持仓 CSV 缺少「合计」行，稍后会重新读取。");

  const [realizedIndex, autoRealizedIndex] = columnsIn(header, ["历史已实现盈亏(累计)", "已实现盈亏(自动)"]);
  const holdings: SharedHolding[] = [];
  for (const [index, row] of rows.slice(0, subtotalIndex).entries()) {
    if (row.every((cell) => !cell)) continue;
    const line = index + 2;
    const code = row[indexes.code];
    const name = row[indexes.name];
    if (!symbolPattern.test(code) || !name) throw new HoldingsFileError(`持仓 CSV 第 ${line} 行缺少有效证券代码或名称。`);
    const shares = decimal(row[indexes.shares], columns.shares, line);
    const quantity = new Amount(shares);
    if (quantity.lt(0)) throw new HoldingsFileError(`持仓 CSV 第 ${line} 行的持有股数不能为负数。`);
    if (quantity.isZero()) continue;
    const price = row[indexes.price] ? decimal(row[indexes.price], columns.price, line) : null;
    const marketValue = decimal(row[indexes.marketValue], columns.marketValue, line);
    const cost = decimal(row[indexes.cost], columns.cost, line);
    const unrealized = decimal(row[indexes.unrealized], columns.unrealized, line);
    holdings.push({
      code, name, shares, price, marketValue, cost, unrealized,
      realized: optionalDecimal(row[realizedIndex]), netInvested: null, dividendYield: null,
      ...(autoRealizedIndex >= 0 && { realizedFromTrades: optionalDecimal(row[autoRealizedIndex]) }),
      quoteAt: quoteTime(row[indexes.quoteAt], line),
    });
  }
  if (new Set(holdings.map((holding) => holding.code)).size !== holdings.length) {
    throw new HoldingsFileError("持仓 CSV 含重复的在持证券代码，请核对源表。");
  }

  const sum = (key: "marketValue" | "cost" | "unrealized") =>
    holdings.reduce((total, holding) => total.plus(holding[key]), new Amount(0));
  const marketValue = sum("marketValue");
  const declared = decimal(rows[subtotalIndex][indexes.marketValue], columns.marketValue, subtotalIndex + 2);
  const roundingTolerance = new Amount("0.005").times(holdings.length + 1);
  if (marketValue.minus(declared).abs().gt(roundingTolerance)) {
    throw new HoldingsFileError("持仓市值明细与表内「合计」不一致，稍后会重新读取。");
  }
  const brokerCash = rows.slice(subtotalIndex + 1).flatMap((row, offset) => {
    const code = row[indexes.code];
    if (!/^CASH[0-9]+$/i.test(code)) return [];
    const name = row[indexes.name];
    if (!name) throw new HoldingsFileError("券商资金行缺少账户名称。");
    return [{ code, name, amount: decimal(row[indexes.marketValue], "券商资金", subtotalIndex + offset + 3) }];
  });
  if (new Set(brokerCash.map(({ code }) => code.toUpperCase())).size !== brokerCash.length) {
    throw new HoldingsFileError("券商资金行编号重复。");
  }
  if (brokerCash.length) {
    const subtotal = rows.find((row) => row[indexes.code] === "现金合计");
    const total = subtotal && decimal(subtotal[indexes.marketValue], "现金合计", rows.indexOf(subtotal) + 2);
    if (total !== undefined && sumAmounts(brokerCash.map(({ amount }) => amount)).minus(total).abs().gt("0.01")) {
      throw new HoldingsFileError("券商资金明细与合计不一致。");
    }
  }
  const latestQuoteAt = holdings.map((holding) => holding.quoteAt).filter((quoteAt) => quoteAt !== null).sort().at(-1) ?? null;
  return {
    holdings, latestQuoteAt, brokerCash,
    totals: {
      marketValue: marketValue.toFixed(2), cost: sum("cost").toFixed(2), unrealized: sum("unrealized").toFixed(2),
      realized: optionalDecimal(rows[subtotalIndex][realizedIndex]), netInvested: null,
      ...(autoRealizedIndex >= 0 && { realizedFromTrades: optionalDecimal(rows[subtotalIndex][autoRealizedIndex]) }),
    },
  };
}

function netInvestments([header, ...rows]: string[][], holdings: SharedHolding[]) {
  const [codeIndex, sharesIndex, cashIndex] = columnsIn(header, ["证券代码", "股数", "现金支出(+)/回收(-)"]);
  if ([codeIndex, sharesIndex, cashIndex].includes(-1)) return;

  const trades = new Map<string, { shares: Decimal; cash: Decimal }>();
  for (const row of rows) {
    if (row.every((cell) => !cell)) continue;
    const code = row[codeIndex];
    // Standard exchange reverse-repo codes represent lending cash, not equity shares.
    if (/^(?:2040|1318)\d{2}$/.test(code)) continue;
    const shares = optionalDecimal(row[sharesIndex]);
    const cash = optionalDecimal(row[cashIndex]);
    if (!symbolPattern.test(code) || shares === null || cash === null) return;
    const current = trades.get(code) ?? { shares: new Amount(0), cash: new Amount(0) };
    trades.set(code, { shares: current.shares.plus(shares), cash: current.cash.plus(cash) });
  }

  const openShares = new Map(holdings.map(({ code, shares }) => [code, shares]));
  if (holdings.some(({ code, shares }) => !trades.get(code)?.shares.eq(shares))) return;

  let total = new Amount(0);
  for (const [code, position] of trades) {
    if (!position.shares.eq(openShares.get(code) ?? 0)) return;
    total = total.plus(position.cash);
  }
  return { trades, total: total.toFixed(2) };
}

function parseOptional<T>(contents: Buffer | undefined, parseFile: (contents: Buffer) => T) {
  if (!contents) return;
  try {
    return parseFile(contents);
  } catch {
    return;
  }
}

function eastmoneyClosures(contents: Buffer): ClosedTrade[] {
  const [header, ...rows]: string[][] = parse(contents, csvOptions);
  const columns = columnsIn(header, ["序号", "买入日期", "清仓日期", "标的", "代码", "盈亏", "收益率"]);
  if (columns.includes(-1)) throw new HoldingsFileError("东财清仓记录的表头不完整。");
  const [reference, opened, closed, name, code, pnl, percent] = columns;
  const end = rows.findIndex((row) => row[reference] === "合计");
  const declared = end < 0 ? null : optionalDecimal(rows[end][pnl]);
  if (declared === null) throw new HoldingsFileError("东财清仓记录缺少有效的盈亏合计。");
  const trades = rows.slice(0, end).filter((row) => row.some(Boolean)).map((row) => {
    const realized = optionalDecimal(row[pnl]);
    const openedOn = row[opened] || null;
    const closedOn = row[closed];
    if (!/^\d+$/.test(row[reference]) || !row[name] || realized === null ||
        !date.safeParse(closedOn).success || (openedOn && (!date.safeParse(openedOn).success || openedOn > closedOn)) ||
        (row[code] && !symbolPattern.test(row[code]))) {
      throw new HoldingsFileError("东财清仓记录有无效的日期、代码或金额。");
    }
    const ratio = row[percent].normalize("NFKC");
    return { reference: row[reference], name: row[name], code: row[code] || null, openedOn, closedOn,
      realized, returnPercent: ratio.endsWith("%") ? optionalDecimal(ratio.slice(0, -1)) : null };
  });
  const uniqueClosures = new Set(trades.map((trade) => JSON.stringify([trade.closedOn, trade.openedOn, trade.code || trade.name, new Amount(trade.realized).toFixed(2)])));
  if (uniqueClosures.size !== trades.length || new Set(trades.map(({ reference }) => reference)).size !== trades.length ||
      sumAmounts(trades.map(({ realized }) => realized)).minus(declared).abs().gt("0.01")) {
    throw new HoldingsFileError("东财清仓记录重复或盈亏合计不一致。");
  }
  return trades.sort((a, b) => b.closedOn.localeCompare(a.closedOn));
}

function overlapsEastmoneyClosures(closedTrades: ClosedTrade[], [header, ...rows]: string[][]) {
  const [day, code, name, kind, broker] = columnsIn(header, ["日期", "证券代码", "名称", "类型", "券商"]);
  if (day < 0 || kind < 0) return false;
  return rows.some((row) => row[kind].startsWith("卖出") &&
    (broker < 0 || !row[broker] || /东财|东方财富/.test(row[broker])) &&
    closedTrades.some((trade) => row[day].slice(0, 10) === trade.closedOn &&
      (trade.code ? row[code] === trade.code : row[name]?.normalize("NFKC") === trade.name.normalize("NFKC"))));
}

function reverseRepos(contents: Buffer): RepoTrade[] {
  const [header, ...rows]: string[][] = parse(contents, csvOptions);
  const columns = columnsIn(header, ["券商", "成交日期", "本金(元)", "到账日期", "净到账本息(元)", "待结净利息(元)"]);
  const [broker, deal, principal, receipt, proceeds, pendingInterest] = columns;
  if (columns.slice(0, 5).includes(-1)) throw new HoldingsFileError("逆回购流水的表头不完整。");
  const latest = today();
  return rows.filter((row) => row.some(Boolean)).map((row) => {
    const amount = optionalDecimal(row[principal]);
    const receivedOn = row[receipt] || null;
    const cashReceived = optionalDecimal(row[proceeds]);
    const pending = optionalDecimal(row[pendingInterest]);
    const openedOn = row[deal];
    if (!row[broker] || amount === null || !new Amount(amount).gt(0) || !date.safeParse(openedOn).success || openedOn > latest ||
        (receivedOn ? !date.safeParse(receivedOn).success || receivedOn < openedOn || receivedOn > latest ||
          cashReceived === null || new Amount(cashReceived).lt(0) : Boolean(row[proceeds])) ||
        (row[pendingInterest] && pending === null)) {
      throw new HoldingsFileError("逆回购流水有无效的本金、到账日期或利息。");
    }
    return { broker: row[broker], openedOn, principal: amount, receivedOn,
      realized: receivedOn && cashReceived !== null ? new Amount(cashReceived).minus(amount).toFixed(2) : null,
      pendingInterest: receivedOn ? null : pending };
  }).sort((a, b) => b.openedOn.localeCompare(a.openedOn));
}

function addSupplementalMetrics(snapshot: HoldingsSnapshot, files: {
  trades?: Buffer; dividendFile?: Buffer; eastmoneyFile?: Buffer; repoFile?: Buffer;
}): HoldingsSnapshot {
  const trades = parseOptional(files.trades, (contents): string[][] => parse(contents, csvOptions)) ?? [];
  const net = netInvestments(trades, snapshot.holdings);
  const dividends = parseOptional(files.dividendFile, (contents) => dividendReference.parse(JSON.parse(contents.toString("utf8").replace(/^\uFEFF/, ""))));
  const closedTrades = files.eastmoneyFile ? eastmoneyClosures(files.eastmoneyFile) : [];
  const closedOverlap = overlapsEastmoneyClosures(closedTrades, trades);
  const eastmoneyRealized = files.eastmoneyFile ? sumAmounts(closedTrades.map(({ realized }) => realized)) : null;
  const repos = files.repoFile ? reverseRepos(files.repoFile) : null;
  const repoRealized = repos ? sumAmounts(repos.flatMap(({ realized }) => realized === null ? [] : [realized])) : null;
  const outstanding = repos?.filter(({ receivedOn }) => receivedOn === null);
  const repoPendingInterest = outstanding?.every(({ pendingInterest }) => pendingInterest !== null)
    ? sumAmounts(outstanding.map(({ pendingInterest }) => pendingInterest!)) : null;
  const knownPendingInterest = sumAmounts(outstanding?.flatMap(({ pendingInterest }) => pendingInterest === null ? [] : [pendingInterest]) ?? []);
  const cash = snapshot.brokerCash.length ? sumAmounts(snapshot.brokerCash.map(({ amount }) => amount)) : null;
  const sourceRealized = files.eastmoneyFile ? snapshot.totals.realizedFromTrades ?? null : snapshot.totals.realized;
  return {
    ...snapshot,
    holdings: snapshot.holdings.map((holding) => {
      const dividend = dividends?.[holding.code];
      const price = holding.price === null ? null : new Amount(holding.price);
      const base = files.eastmoneyFile ? holding.realizedFromTrades ?? null : holding.realized;
      const applicable = closedOverlap ? [] : closedTrades.filter(({ code }) => code === holding.code);
      return {
        ...holding,
        realized: base !== null && applicable.length
          ? new Amount(base).plus(sumAmounts(applicable.map(({ realized }) => realized))).toFixed(2) : base,
        netInvested: net?.trades.get(holding.code)?.cash.toFixed(2) ?? null,
        dividendYield: dividend && price?.gt(0)
          ? { ...dividend, percent: new Amount(dividend.perShare).div(price).times(100).toFixed(2) }
          : null,
      };
    }),
    totals: { ...snapshot.totals, netInvested: net?.total ?? null },
    portfolio: {
      cash: cash?.toFixed(2) ?? null,
      assets: cash?.plus(snapshot.totals.marketValue).toFixed(2) ?? null,
      realized: sourceRealized !== null && !closedOverlap
        ? new Amount(sourceRealized).plus(eastmoneyRealized ?? 0).plus(repoRealized ?? 0).toFixed(2) : null,
      unrealized: new Amount(snapshot.totals.unrealized).plus(knownPendingInterest).toFixed(2),
      closedTrades, eastmoneyRealized: eastmoneyRealized?.toFixed(2) ?? null, closedOverlap,
      repos, repoRealized: repoRealized?.toFixed(2) ?? null,
      repoPendingInterest: repoPendingInterest?.toFixed(2) ?? null,
    },
  };
}

function sameFile(first: Stats, second: Stats) {
  return first.dev === second.dev && first.ino === second.ino && first.size === second.size &&
    first.mtimeMs === second.mtimeMs && first.ctimeMs === second.ctimeMs;
}

async function readOptional(file: string, reportFailure = false) {
  try {
    const first = await stat(file);
    if (first.isFile()) {
      const contents = await readFile(file);
      if (sameFile(first, await stat(file))) return contents;
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
  }
  if (reportFailure) throw new HoldingsFileError("券商记录正在更新或暂时无法读取。");
}

export function createHoldingsReader(file: string) {
  let saved: { stat: Stats; original: HoldingsSnapshot; snapshot: HoldingsSnapshot } | undefined;
  let pending: Promise<SharedHoldingsResponse> | undefined;

  async function read(): Promise<SharedHoldingsResponse> {
    try {
      if (!isAbsolute(file)) throw new HoldingsFileError("持仓 CSV 需要配置为绝对路径。");
      const first = await stat(file);
      if (!first.isFile()) throw new HoldingsFileError("配置的持仓 CSV 路径需要指向文件。");
      const original = saved && sameFile(saved.stat, first) ? saved.original : parseHoldingsCsv(await readFile(file));
      const folder = dirname(file);
      const [trades, dividendFile, eastmoneyFile, repoFile] = await Promise.all([
        readOptional(join(folder, "交易流水.csv")),
        readOptional(join(folder, "股息资料.json")),
        readOptional(join(folder, "东财清仓记录.csv"), true),
        readOptional(join(folder, "逆回购流水.csv"), true),
      ]);
      const previousPortfolio = saved?.snapshot.portfolio;
      if ((previousPortfolio?.eastmoneyRealized != null && !eastmoneyFile) || (previousPortfolio?.repos != null && !repoFile)) {
        throw new HoldingsFileError("正在等待券商历史记录恢复。");
      }
      const next = await stat(file);
      if (!sameFile(first, next)) throw new HoldingsFileError("WorkBuddy 正在更新持仓文件，稍后会重新读取。");
      const snapshot = addSupplementalMetrics(original, { trades, dividendFile, eastmoneyFile, repoFile });
      saved = { stat: next, original, snapshot };
      return { status: "ready", snapshot };
    } catch (error) {
      const message = error instanceof HoldingsFileError ? error.message :
        "暂时无法读取持仓 CSV，请检查 WorkBuddy 导出文件和本机文稿访问权限。";
      return saved ? { status: "retained", snapshot: saved.snapshot, message } : { status: "unavailable", message };
    }
  }

  return () => {
    pending ??= read().finally(() => { pending = undefined; });
    return pending;
  };
}
