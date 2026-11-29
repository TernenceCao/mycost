import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHoldingsReader, parseHoldingsCsv } from "./shared-holdings";

const header = "证券代码,股票名称,持有股数,持仓成本（元）,现价（元/股）,当前市值（元）,浮动盈亏（元）,行情更新时间";
const positions = [
  '000001,"示例证券,甲","1,000","9,800.00",10.005,"10,005.00",205.00,2026-11-27 16:14',
  "600001,示例证券乙,20,90.00,5.10,102.00,12.00,2026-11-26 16:11",
  "000002,已清仓,0,,,,,",
];
const csv = `\ufeff${[header, ...positions, '合计,,,,,"10,107.00",,', "账户现金,,,,,900.00,,"].join("\r\n")}\r\n`;

test("保留证券代码的前导零，识别中文表头及带千位分隔符的金额", () => {
  const snapshot = parseHoldingsCsv(Buffer.from(csv));
  assert.deepEqual(snapshot.holdings.map(({ code }) => code), ["000001", "600001"]);
  assert.deepEqual(snapshot.holdings[0], {
    code: "000001", name: "示例证券,甲", shares: "1000", cost: "9800.00", price: "10.005",
    marketValue: "10005.00", unrealized: "205.00", netInvested: null, realized: null, dividendYield: null, quoteAt: "2026-11-27 16:14",
  });
  assert.equal(snapshot.latestQuoteAt, "2026-11-27 16:14");
  assert.deepEqual(snapshot.totals, { marketValue: "10107.00", cost: "9890.00", unrealized: "217.00", realized: null, netInvested: null });
});

test("只有清仓记录时正确返回空持仓，表内市值不一致时拒绝使用", () => {
  const empty = parseHoldingsCsv([header, positions[2], "合计,,,,,0,,"].join("\n"));
  assert.deepEqual(empty, { holdings: [], brokerCash: [], latestQuoteAt: null, totals: { marketValue: "0.00", cost: "0.00", unrealized: "0.00", realized: null, netInvested: null } });
  assert.throws(() => parseHoldingsCsv(csv.replace("10,107.00", "11,007.00")), /合计.*不一致/);
});

test("导出暂时不完整时保留上次成功读取的持仓，替换文件后自动恢复", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ledger-holdings-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "持仓.csv");
  const read = createHoldingsReader(file);
  assert.equal((await read()).status, "unavailable");

  await writeFile(file, csv);
  const first = await read();
  assert.equal(first.status, "ready");
  assert.deepEqual(await read(), first);

  await writeFile(file, [header, ...positions].join("\n"));
  const retained = await read();
  assert.equal(retained.status, "retained");
  assert.deepEqual(retained.snapshot, first.snapshot);
  assert.match(retained.message, /缺少「合计」行/);

  const replacement = join(directory, "replacement.csv");
  await writeFile(replacement, csv.replace("2026-11-27 16:14", "2026-11-30 16:14"));
  await rename(replacement, file);
  const updated = await read();
  assert.equal(updated.status, "ready");
  assert.equal(updated.snapshot.latestQuoteAt, "2026-11-30 16:14");
});

test("用已核对的交易现金、累计已实现盈亏和年度分红补充持仓", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ledger-holdings-metrics-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const holdingsFile = join(directory, "持仓.csv");
  const tradesFile = join(directory, "交易流水.csv");
  const dividendFile = join(directory, "股息资料.json");
  const read = createHoldingsReader(holdingsFile);
  const snapshot = [
    header + ",已实现盈亏(自动),历史已实现盈亏（累计）",
    positions[0] + ",0,-10.50",
    positions[1] + ",0,0",
    positions[2] + ",400,430.50",
    '合计,,,,,"10,107.00",,,400,420.00',
  ].join("\n");
  const transactions = [
    "证券代码,股数,现金支出（+）/回收（-）",
    '000001,"1,100","11,000.00"',
    "000001,-100,-1050.00",
    "600001,20,90.00",
    "000002,5,26.00",
    "000002,-5,-28.00",
  ].join("\n");
  const sources = ["https://example.com/dividends"];
  await Promise.all([
    writeFile(holdingsFile, snapshot),
    writeFile(tradesFile, transactions),
    writeFile(dividendFile, JSON.stringify({
      "000001": { year: 2025, perShare: "0.35", sources },
      "600001": { year: 2025, perShare: "0", sources },
    })),
  ]);

  const result = await read();
  assert.equal(result.status, "ready");
  assert.equal(result.snapshot.totals.netInvested, "10038.00");
  assert.equal(result.snapshot.totals.realized, "420.00");
  assert.equal(result.snapshot.holdings[0].realized, "-10.50");
  assert.equal(result.snapshot.holdings[0].netInvested, "9950.00");
  assert.deepEqual(result.snapshot.holdings[0].dividendYield, { year: 2025, perShare: "0.35", percent: "3.50", sources });
  assert.equal(result.snapshot.holdings[1].dividendYield?.percent, "0.00");

  await writeFile(holdingsFile, snapshot.replace("10.005", "11.005").replace("10,005.00", "11,005.00").replace("10,107.00", "11,107.00"));
  const quoteUpdate = await read();
  assert.equal(quoteUpdate.status, "ready");
  assert.equal(quoteUpdate.snapshot.holdings[0].dividendYield?.percent, "3.18");

  await writeFile(tradesFile, transactions.replace("600001,20", "600001,2"));
  await writeFile(dividendFile, "{}");
  const mismatched = await read();
  assert.equal(mismatched.status, "ready");
  assert.equal(mismatched.snapshot.totals.netInvested, null);
  assert.equal(mismatched.snapshot.holdings[0].netInvested, null);
  assert.equal(mismatched.snapshot.holdings[0].dividendYield, null);
  assert.equal(mismatched.snapshot.totals.marketValue, "11107.00");
});

test("合并券商和逆回购资金，按清仓子表的口径归集合计盈亏", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ledger-brokerage-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "持仓.csv");
  const closures = join(directory, "东财清仓记录.csv");
  const repo = join(directory, "逆回购流水.csv");
  const trades = join(directory, "交易流水.csv");
  const read = createHoldingsReader(file);
  const quoteTable = [
    header + ",已实现盈亏(自动),历史已实现盈亏(累计)",
    positions[0] + ",150,40",
    positions[1] + ",10,0",
    '合计,,,,,"10,107.00",,,160,40',
    "CASH01,东北证券·现金(国债逆回购),,,,2000,,,,",
    "CASH02,东方财富·现金,,,,3000,,,,",
    "CASH03,广发证券·现金,,,,4000,,,,",
    "现金合计,,,,,9000,,,,",
    "投资资产合计,,,,,19107,,,,",
  ].join("\n");
  const closeTable = [
    "序号,买入日期,清仓日期,标的,代码,盈亏,收益率,持股天数,备注",
    "1,2025-07-03,2025-07-21,示例证券,000001,-75,-7.50%,18,",
    "2,,2025-08-02,原券商未提供证券代码,,25,2.50%,25,",
    "合计,,,,,-50,,,",
    "说明：买入日期由持股天数推算。,,,,,,,,",
  ].join("\n");
  const repoTable = [
    "券商,成交日期,本金(元),到账日期,净到账本息(元),待结净利息(元)",
    "东北证券,2025-08-01,1000,2025-08-02,1002.50,",
    "广发证券,2025-08-02,2000,,,4.50",
  ].join("\n");
  await Promise.all([writeFile(file, quoteTable), writeFile(closures, closeTable), writeFile(repo, repoTable)]);
  const result = await read();
  assert.equal(result.status, "ready");
  const p = result.snapshot.portfolio!;
  assert.deepEqual(result.snapshot.brokerCash.map(({ name }) => name), ["东北证券·现金(国债逆回购)", "东方财富·现金", "广发证券·现金"]);
  assert.equal(p.cash, "9000.00");
  assert.equal(p.assets, "19107.00"); // Reported balances already include principal.
  assert.equal(p.realized, "112.50");
  assert.equal(p.unrealized, "221.50");
  assert.equal(p.repoRealized, "2.50");
  assert.equal(p.repoPendingInterest, "4.50");
  assert.equal(p.closedTrades[0].code, null);
  assert.equal(result.snapshot.holdings[0].realized, "75.00");

  await writeFile(trades, [
    "日期,证券代码,名称,类型,股数,现金支出(+)/回收(-)",
    "2025-07-21,000001,示例证券,卖出·清仓,-100,-1000",
  ].join("\n"));
  const overlap = await read();
  assert.equal(overlap.status, "ready");
  assert.equal(overlap.snapshot.portfolio?.realized, null);
  assert.equal(overlap.snapshot.portfolio?.closedOverlap, true);

  await writeFile(closures, closeTable.replace("-50", "-99"));
  const retained = await read();
  assert.equal(retained.status, "retained");
  assert.deepEqual(retained.snapshot, overlap.snapshot);
});
