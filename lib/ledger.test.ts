import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { summarizeAccountAssets } from "./account-assets";
import { changeBook, listBooks } from "./books";
import { summarizeCash } from "./cash-summary";
import { localDatabase } from "./database";
import { getAssetTrend, getHistory, getOverview, writeLedger } from "./ledger";
import { adjacentMonth, analyzeMonth, monthDates } from "./monthly-analysis";
import { analyzeStatistics, previousStatisticsRange, statisticsBuckets, statisticsRange } from "./statistics";
import { accountGroups, commandSchema, countsAsNetCash, type Entry } from "./model";

test("按银行和券商样例核对现金、交割、持仓与更正历史", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const submit = (input: unknown) => writeLedger(db, owner, commandSchema.parse(input));
  const account = async (name: string, kind: string, opening: string) => (await submit({
    action: "account", operationId: randomUUID(), name, kind, currency: "CNY", date: "2024-05-01", opening,
  })).id;
  const bank = await account("示例银行", "bank", "50000");
  const broker = await account("示例券商", "broker", "0");
  const card = await account("示例信用卡", "credit_card", "-200");
  const record = (entry: Entry, operationId = randomUUID()) => submit({ action: "record", operationId, entry });
  const correct = (eventId: string, revision: number, entry: Entry) => submit({
    action: "correct", operationId: randomUUID(), eventId, revision, entry,
  });
  await record({ kind: "income", accountId: bank, date: "2024-05-02", amount: "3000", category: "工资", memo: "" });
  await record({ kind: "expense", accountId: card, date: "2024-05-02", amount: "75", category: "餐饮", memo: "" });
  await record({ kind: "transfer", fromId: bank, toId: card, date: "2024-05-02", amount: "100", memo: "" });

  const transfer = { kind: "transfer", fromId: bank, toId: broker, date: "2024-05-03", amount: "20000", memo: "" } as const;
  const operationId = randomUUID();
  const [first, repeat] = await Promise.all([record(transfer, operationId), record(transfer, operationId)]);
  assert.deepEqual(first, repeat);
  await assert.rejects(record({ ...transfer, amount: "999" }, operationId), /提交编号/);

  const buy = { kind: "buy", accountId: broker, date: "2024-05-06", settlement: "2024-05-07", market: "SSE",
    symbol: "600519", quantity: "100", price: "100", fee: "5", tax: "0", memo: "" } as const;
  const purchase = await record(buy);
  const may6 = await getOverview(db, owner, "2024-05-06");
  const balance = (id: string) => may6.accounts.find((item) => item.id === id);
  assert.equal(balance(bank)?.balance, "32900.00");
  assert.equal(balance(card)?.balance, "-175.00");
  assert.equal(balance(broker)?.balance, "9995.00");
  assert.equal(balance(broker)?.settled, "20000.00");
  assert.equal(balance(broker)?.pending, 1);
  assert.equal(may6.positions[0].quantity, "100");
  assert.deepEqual(may6.monthlyFlow, [{ currency: "CNY", income: "3000.00", expense: "75.00" }]);
  const month = analyzeMonth(may6, "CNY");
  assert.equal(month.totals.net.toFixed(2), "2925.00");
  assert.equal(month.days[1].income.toFixed(2), "3000.00");
  assert.equal(month.days[1].entries.length, 2);
  assert.deepEqual(month.expense.map(({ name, percent }) => ({ name, percent })), [{ name: "餐饮", percent: 100 }]);
  assert.deepEqual(may6.monthlyBookValues.at(-1), {
    date: "2024-05-06", currency: "CNY", assets: "42895.00", liabilities: "175.00", net: "42720.00",
  });
  const june = await getOverview(db, owner, "2024-06-01");
  assert.equal(analyzeMonth(june, "CNY").totals.net.toFixed(2), "0.00");
  assert.deepEqual(june.monthlyBookValues, [{ ...may6.monthlyBookValues[5], date: "2024-06-01" }]);
  const [cash] = summarizeCash(may6.accounts);
  assert.equal(cash.total, "42720.00");
  assert.equal(cash.daily, "32725.00");
  assert.equal(cash.groups.find((group) => group.label === "券商账面现金")?.subtotal, "9995.00");

  const sell = { ...buy, kind: "sell", date: "2024-05-08", settlement: "2024-05-09", quantity: "25",
    price: "103", fee: "2", tax: "1" } as const;
  await record(sell);
  await assert.rejects(record({ ...sell, quantity: "76" }), /日终持仓会变为负数/);
  await assert.rejects(correct(purchase.id, 1, { ...buy, quantity: "24" }), /日终持仓会变为负数/);
  await correct(purchase.id, 1, { ...buy, date: "2024-05-03" });
  await assert.rejects(correct(purchase.id, 1, buy), /已在其他设备上更改/);
  const may3 = await getOverview(db, owner, "2024-05-03");
  const may9 = await getOverview(db, owner, "2024-05-09");
  assert.equal(may3.positions[0].quantity, "100");
  assert.equal(may9.positions[0].quantity, "75");
  assert.equal(may9.accounts.find((item) => item.id === broker)?.settled, "12567.00");
  assert.deepEqual((await getHistory(db, owner, purchase.id)).map((revision) => revision.entry.date), ["2024-05-03", "2024-05-06"]);
  assert.deepEqual((await getOverview(db, randomUUID(), "2024-05-09")).entries, []);
});

test("期初持仓允许成本未知，币种和期初日期必须匹配", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const submit = (input: unknown) => writeLedger(db, owner, commandSchema.parse(input));
  const { id } = await submit({ action: "account", operationId: randomUUID(), name: "示例港股账户", kind: "broker", currency: "HKD", date: "2024-05-01", opening: "10.01" });
  const position = { kind: "opening_security", accountId: id, date: "2024-05-01", market: "HKEX", symbol: "00700", quantity: "3.125", memo: "" };
  const record = (entry: object) => submit({ action: "record", operationId: randomUUID(), entry });
  await assert.rejects(record({ ...position, market: "SSE" }), /币种不匹配/);
  await assert.rejects(record({ ...position, date: "2024-05-02" }), /期初持仓日期/);
  await record(position);
  await assert.rejects(record(position), /已有期初持仓/);
  const view = await getOverview(db, owner, "2024-05-01");
  assert.equal(view.positions[0].quantity, "3.125");
  assert.equal(view.accounts[0].balance, "10.01");

  await db.transaction(async (session) => {
    await session.query("CREATE ROLE test_finance_runtime NOLOGIN");
    await session.query("GRANT USAGE ON SCHEMA finance TO test_finance_runtime");
    await session.query("GRANT SELECT ON finance.accounts TO test_finance_runtime");
    await session.query("SET LOCAL ROLE test_finance_runtime");
    assert.deepEqual(await session.query("SELECT id FROM finance.accounts"), []);
    await session.query("SELECT set_config('finance.owner_id', $1, true)", [owner]);
    assert.deepEqual(await session.query("SELECT id FROM finance.accounts"), [{ id }]);
  });
});

test("理财账户可以先建档，估值按日期选取且独立于转账和收支", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const submit = (input: unknown) => writeLedger(db, owner, commandSchema.parse(input));
  const account = (name: string, kind: string, date?: string, opening?: string) => submit({
    action: "account", operationId: randomUUID(), name, kind, currency: "CNY", date, opening,
  });
  const { id: fund } = await account("定投纳指", "fund");
  const { id: bank } = await account("样例银行卡", "bank", "2024-05-01", "500");
  const { id: housing } = await account("样例公积金", "housing_fund", "2024-05-01", "200");
  const before = await getOverview(db, owner, "2024-05-01");
  assert.equal(before.accounts.find((item) => item.id === fund)?.valuation, null);
  assert.equal(before.accounts.find((item) => item.id === housing)?.balance, "200.00");
  assert.equal(countsAsNetCash("housing_fund"), false);
  assert.equal(countsAsNetCash("fund"), false);
  assert.equal(accountGroups.find((group) => group.kinds.includes("fund"))?.label, "理财账户");

  const record = (entry: Entry) => submit({ action: "record", operationId: randomUUID(), entry });
  await record({ kind: "transfer", date: "2024-05-02", fromId: bank, toId: fund, amount: "100", memo: "" });
  const snapshot = { kind: "valuation", accountId: fund, date: "2024-05-03", amount: "108.25", memo: "" } as const;
  const first = await record(snapshot);
  await assert.rejects(record(snapshot), /当天已有估值/);
  await assert.rejects(record({ ...snapshot, accountId: bank }), /基金理财或代管理财/);
  await record({ ...snapshot, date: "2024-05-04", amount: "110.00" });
  await submit({ action: "correct", operationId: randomUUID(), eventId: first.id, revision: 1, entry: { ...snapshot, amount: "109.25" } });
  const may3 = await getOverview(db, owner, "2024-05-03");
  const may4 = await getOverview(db, owner, "2024-05-04");
  assert.deepEqual(may3.accounts.find((item) => item.id === fund)?.valuation, { date: "2024-05-03", amount: "109.25" });
  assert.deepEqual(may4.accounts.find((item) => item.id === fund)?.valuation, { date: "2024-05-04", amount: "110.00" });
  assert.equal(may4.accounts.find((item) => item.id === fund)?.balance, "100.00");
  assert.equal(may4.accounts.find((item) => item.id === bank)?.balance, "400.00");
  assert.deepEqual(may4.monthlyFlow, []);
  assert.equal(summarizeCash(may4.accounts)[0].total, "400.00");
  assert.equal((await getHistory(db, owner, first.id)).length, 2);
});

test("花呗、白条和信用卡分别记账，还款只改变账户余额", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const date = "2024-05-01";
  const submit = (input: unknown) => writeLedger(db, owner, commandSchema.parse(input));
  const account = (name: string, kind: string, opening: string) => submit({
    action: "account", operationId: randomUUID(), name, kind, currency: "CNY", date, opening,
  });
  const { id: bank } = await account("样例银行卡", "bank", "1000");
  for (const [name, kind] of [["花呗", "huabei"], ["京东白条", "jd_baitiao"], ["信用卡", "credit_card"]] as const) {
    const { id } = await account(name, kind, "-80");
    assert.equal(accountGroups.find((group) => group.kinds.includes(kind))?.label, "信用账户");
    await submit({ action: "record", operationId: randomUUID(), entry: {
      kind: "expense", date, accountId: id, amount: "20", category: "日用", memo: "",
    } });
    await submit({ action: "record", operationId: randomUUID(), entry: {
      kind: "transfer", date, fromId: bank, toId: id, amount: "50", memo: "",
    } });
  }
  const overview = await getOverview(db, owner, date);
  assert.equal(overview.accounts.find((item) => item.id === bank)?.balance, "850.00");
  assert.deepEqual(overview.accounts.filter((item) => item.id !== bank).map(({ balance }) => balance), ["-50.00", "-50.00", "-50.00"]);
  assert.deepEqual(overview.monthlyFlow, [{ currency: "CNY", income: "0", expense: "60.00" }]);
});

test("专项资金保留用途，划拨和支出按不同规则记账", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const submit = (input: unknown) => writeLedger(db, owner, commandSchema.parse(input));
  const account = (name: string, kind: string, opening: string, purpose?: string) => submit({
    action: "account", operationId: randomUUID(), name, kind, currency: "CNY", date: "2024-05-01", opening, purpose,
  });
  const { id: bank } = await account("样例银行卡", "bank", "10000");
  const { id: reserved } = await account("家庭保险基金", "earmarked", "0", "父母保费和社保缴费");
  assert.equal(accountGroups.find((group) => group.kinds.includes("earmarked"))?.label, "专项账户");
  assert.equal(countsAsNetCash("earmarked"), true);
  await submit({ action: "record", operationId: randomUUID(), entry: {
    kind: "transfer", date: "2024-05-02", fromId: bank, toId: reserved, amount: "3000", memo: "",
  } });
  const afterAllocation = await getOverview(db, owner, "2024-05-02");
  assert.equal(afterAllocation.accounts.find((item) => item.id === bank)?.balance, "7000.00");
  assert.equal(afterAllocation.accounts.find((item) => item.id === reserved)?.balance, "3000.00");
  assert.deepEqual(afterAllocation.monthlyFlow, []);

  await submit({ action: "record", operationId: randomUUID(), entry: {
    kind: "expense", date: "2024-05-03", accountId: reserved, amount: "550", category: "保险", memo: "",
  } });
  const afterExpense = await getOverview(db, owner, "2024-05-03");
  const earmarked = afterExpense.accounts.find((item) => item.id === reserved);
  assert.equal(earmarked?.balance, "2450.00");
  assert.equal(earmarked?.purpose, "父母保费和社保缴费");
  assert.deepEqual(afterExpense.monthlyFlow, [{ currency: "CNY", income: "0", expense: "550.00" }]);
});

test("同名用途可对应不同银行，编辑银行卡会保留关联流水", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const date = "2024-05-01";
  const submit = (input: unknown) => writeLedger(db, owner, commandSchema.parse(input));
  const account = (name: string, bankName?: string) => submit({
    action: "account", operationId: randomUUID(), name, bankName, kind: "bank", currency: "CNY", date, opening: "1000",
  });
  const oldName = "生活开支（交通银行）";
  const { id: bank } = await account(oldName);
  const { id: otherBank } = await account("生活开支", "招商银行");
  await submit({ action: "record", operationId: randomUUID(), entry: {
    kind: "expense", date, accountId: bank, amount: "23.50", category: "餐饮", memo: "",
  } });
  const update = {
    action: "update_bank", operationId: randomUUID(), accountId: bank, name: "生活开支", bankName: "交通银行",
    expected: { name: oldName, bankName: null },
  };
  const result = await submit(update);
  assert.equal(result.id, bank);
  assert.deepEqual(await submit(update), result);
  await assert.rejects(submit({ ...update, operationId: randomUUID(), bankName: null }), /账户已在其他设备上更改/);
  await assert.rejects(account("生活开支", "交通银行"), /已有同名账户/);
  await assert.rejects(submit({
    ...update, operationId: randomUUID(), accountId: otherBank, expected: { name: "生活开支", bankName: "招商银行" },
  }), /已有同名账户/);
  const overview = await getOverview(db, owner, date);
  const edited = overview.accounts.find((item) => item.id === bank);
  assert.equal(edited?.name, "生活开支");
  assert.equal(edited?.bankName, "交通银行");
  assert.equal(edited?.balance, "976.50");
  assert.equal(overview.accounts.find((item) => item.id === otherBank)?.bankName, "招商银行");
  assert.equal(overview.entries.filter(({ entry }) => entry.kind !== "transfer" && entry.accountId === bank).length, 2);
});

test("编辑账户期初余额及日期会重算历史，并校验已入账流水", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const submit = (input: unknown) => writeLedger(db, owner, commandSchema.parse(input));
  const base = { name: "样例交通银行卡", kind: "bank", currency: "CNY", bankName: "交通银行", date: "2024-05-02", opening: "1000" };
  const { id } = await submit({ action: "account", operationId: randomUUID(), ...base });
  await submit({ action: "record", operationId: randomUUID(), entry: {
    kind: "expense", date: "2024-05-04", accountId: id, amount: "20", category: "餐饮", memo: "",
  } });
  const edit = { action: "update_account", accountId: id, version: 1, ...base };
  await assert.rejects(submit({ ...edit, operationId: randomUUID(), currency: "USD" }), /类型和币种/);
  await assert.rejects(submit({ ...edit, operationId: randomUUID(), date: "2024-05-05" }), /第一笔关联流水/);
  const result = await submit({ ...edit, operationId: randomUUID(), name: "生活开支", date: "2024-05-01", opening: "1100" });
  assert.equal(result.revision, 2);
  await assert.rejects(submit({ ...edit, operationId: randomUUID() }), /账户已被更新/);
  const firstDay = await getOverview(db, owner, "2024-05-01");
  assert.equal(firstDay.accounts[0].balance, "1100.00");
  const fourthDay = await getOverview(db, owner, "2024-05-04");
  assert.equal(fourthDay.accounts[0].balance, "1080.00");
  assert.equal(fourthDay.accounts[0].opening, "1100");
  assert.equal(fourthDay.accounts[0].activityCount, 1);
  assert.deepEqual((await getHistory(db, owner, id)).map(({ entry }) => entry.date), ["2024-05-01", "2024-05-02"]);
});

test("回收站排除持仓和转账的两端，恢复后重新计入", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const submit = (input: unknown) => writeLedger(db, owner, commandSchema.parse(input));
  const date = "2024-05-01";
  const account = (name: string, kind: string, opening: string) => submit({
    action: "account", operationId: randomUUID(), name, kind, currency: "CNY", date, opening,
  });
  const { id: bank } = await account("样例银行卡", "bank", "1000");
  const { id: broker } = await account("样例券商", "broker", "0");
  const record = (entry: Entry) => submit({ action: "record", operationId: randomUUID(), entry });
  const transfer = await record({ kind: "transfer", date, fromId: bank, toId: broker, amount: "500", memo: "" });
  await record({ kind: "buy", accountId: broker, date, market: "SSE", symbol: "600519", quantity: "5", price: "20",
    fee: "0", tax: "0", settlement: date, memo: "" });
  const move = (action: "delete_account" | "restore_account", accountId: string, version: number) =>
    submit({ action, operationId: randomUUID(), accountId, version });
  await move("delete_account", broker, 1);
  const removed = await getOverview(db, owner, date);
  assert.deepEqual(removed.trash.map((item) => item.id), [broker]);
  assert.deepEqual(removed.accounts.map(({ id, balance }) => [id, balance]), [[bank, "1000.00"]]);
  assert.equal(removed.positions.length, 0);
  assert.equal(removed.entries.length, 1);
  assert.deepEqual(await getHistory(db, owner, transfer.id), []);
  await assert.rejects(record({ kind: "transfer", date, fromId: bank, toId: broker, amount: "100", memo: "" }), /账户不存在或已删除/);

  const replacement = await account("样例券商", "broker", "0");
  await assert.rejects(move("restore_account", broker, 2), /已有同名账户/);
  await move("delete_account", replacement.id, 1);
  await move("delete_account", bank, 1);
  await move("restore_account", broker, 2);
  const oneRestored = await getOverview(db, owner, date);
  assert.equal(oneRestored.accounts[0].balance, "-100.00");
  assert.equal(oneRestored.positions[0].quantity, "5");
  assert.deepEqual(await getHistory(db, owner, transfer.id), []);

  await move("restore_account", bank, 2);
  const restored = await getOverview(db, owner, date);
  assert.equal(restored.accounts.find((item) => item.id === bank)?.balance, "500.00");
  assert.equal(restored.accounts.find((item) => item.id === broker)?.balance, "400.00");
  assert.equal((await getHistory(db, owner, transfer.id)).length, 1);
});

test("零钱理财的同名用途可区分产品，补填产品会保留原余额", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const submit = (input: unknown) => writeLedger(db, owner, commandSchema.parse(input));
  const date = "2024-05-01";
  const fields = { name: "奖励基金", kind: "money_market", currency: "CNY", date, opening: "100" };
  const { id } = await submit({ action: "account", operationId: randomUUID(), ...fields });
  await submit({ action: "update_account", operationId: randomUUID(), accountId: id, version: 1, ...fields, moneyMarketProduct: "余额宝" });
  await submit({ action: "account", operationId: randomUUID(), ...fields, moneyMarketProduct: "零钱通" });
  await assert.rejects(submit({ action: "account", operationId: randomUUID(), ...fields, moneyMarketProduct: "零钱通" }), /该产品和币种已有同名账户/);
  await assert.rejects(submit({ action: "account", operationId: randomUUID(), ...fields, kind: "bank", moneyMarketProduct: "零钱通" }), /产品名称适用于零钱理财/);

  const current = await getOverview(db, owner, date);
  assert.deepEqual(current.accounts.map(({ moneyMarketProduct }) => moneyMarketProduct).sort(), ["余额宝", "零钱通"].sort());
  assert.equal(current.accounts.find((item) => item.id === id)?.balance, "100.00");
  assert.equal((await getHistory(db, owner, id)).length, 1);
  await submit({ action: "update_account", operationId: randomUUID(), accountId: id, version: 2, ...fields, moneyMarketProduct: "自定义产品" });
  const custom = await getOverview(db, owner, date);
  assert.equal(custom.accounts.find((item) => item.id === id)?.moneyMarketProduct, "自定义产品");
});

test("代管估值计入可配置汇总，分红计划仅在登记实收后增加现金", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const submit = (input: unknown) => writeLedger(db, owner, commandSchema.parse(input));
  const create = (fields: object) => submit({
    action: "account", operationId: randomUUID(), currency: "CNY", date: "2024-05-01", ...fields,
  });
  const { id: investment } = await create({
    name: "样例代管", kind: "managed", opening: "1000", summaryMode: "include", monthlyDividendFrom: "2024-06",
  });
  const { id: bank } = await create({ name: "样例收款", kind: "bank", opening: "300" });
  await create({ name: "不纳入汇总的现金", kind: "bank", opening: "900", summaryMode: "exclude" });
  const initial = await getOverview(db, owner, "2024-06-01");
  const [before] = summarizeCash(initial.accounts);
  assert.equal(initial.accounts.find((account) => account.id === investment)?.monthlyDividendFrom, "2024-06");
  assert.equal(before.total, "1300.00");
  assert.equal(summarizeAccountAssets(initial.accounts)[0].net, "2200.00");
  assert.deepEqual(initial.monthlyBookValues, [{ date: "2024-06-01", currency: "CNY", assets: "1300.00", liabilities: "0", net: "1300.00" }]);
  assert.equal(before.netCash, "300.00");
  assert.equal(before.includesAssets, true);

  const entry = { kind: "investment_distribution", investmentAccountId: investment, accountId: bank,
    date: "2024-07-01", month: "2024-06", amount: "50", memo: "" };
  const command = { action: "record", operationId: randomUUID(), entry };
  assert.deepEqual(await submit(command), await submit(command));
  const after = await getOverview(db, owner, "2024-07-01");
  const [summary] = summarizeCash(after.accounts);
  assert.equal(summary.total, "1350.00");
  assert.equal(summary.netCash, "350.00");
  assert.equal(after.entries.filter(({ entry }) => entry.kind === "investment_distribution").length, 1);
  await submit({ action: "delete_account", accountId: investment, version: 1, operationId: randomUUID() });
  const deleted = await getOverview(db, owner, "2024-07-01");
  assert.equal(summarizeCash(deleted.accounts)[0].total, "300.00");
});

test("收支日历正确跨闰年与年末，并以今天为查询上限", () => {
  assert.equal(monthDates("2024-02-29").dates.at(-1), "2024-02-29");
  assert.equal(monthDates("2024-02-14").firstWeekday, 4);
  assert.equal(adjacentMonth("2026-01-01", -1, "2026-11-28"), "2025-12-31");
  assert.equal(adjacentMonth("2026-10-31", 1, "2026-11-28"), "2026-11-28");
});

test("资产摘要按币种汇总余额、欠款与估值，保留待估值账户", () => {
  const summary = summarizeAccountAssets([
    { kind: "bank", balance: "100.29", valuation: null, currency: "CNY" },
    { kind: "broker", balance: "200.01", valuation: null, currency: "CNY" },
    { kind: "managed", balance: "5.00", valuation: { amount: "60.41", date: "2026-11-29" }, currency: "CNY" },
    { kind: "credit_card", balance: "-100.13", valuation: null, currency: "CNY" },
    { kind: "jd_baitiao", balance: "8.40", valuation: null, currency: "CNY" },
    { kind: "fund", balance: "50.00", valuation: null, currency: "CNY" },
    { kind: "cash", balance: "50.05", valuation: null, currency: "USD" },
  ]);
  assert.deepEqual(summary, [
    { currency: "CNY", valued: 5, pending: 1, assets: "369.11", liabilities: "100.13", net: "268.98" },
    { currency: "USD", valued: 1, pending: 0, assets: "50.05", liabilities: "0.00", net: "50.05" },
  ]);
});

test("统计期间覆盖跨年周、闰月及未结束的期间", () => {
  const custom = { start: "2024-02-28", end: "2024-03-01" };
  const current = "2024-03-06";
  const week = statisticsRange("week", "2024-01-01", current, "2023-02-01", custom);
  assert.deepEqual(week, { start: "2024-01-01", end: "2024-01-07" });
  assert.deepEqual(previousStatisticsRange("week", week, "2024-01-01"), { start: "2023-12-25", end: "2023-12-31" });
  const month = statisticsRange("month", current, current, "2023-02-01", custom);
  assert.deepEqual(month, { start: "2024-03-01", end: current });
  assert.deepEqual(previousStatisticsRange("month", month, current), { start: "2024-02-01", end: "2024-02-06" });
  assert.deepEqual(statisticsBuckets("custom", custom).buckets.map(({ end }) => end), ["2024-02-28", "2024-02-29", "2024-03-01"]);
  assert.deepEqual(statisticsBuckets("year", { start: "2024-01-01", end: current }).buckets.map(({ end }) => end),
    ["2024-01-31", "2024-02-29", current]);
});

test("统计按账户及币种归集收支、还款、子分类和账面估值", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const submit = (input: unknown) => writeLedger(db, owner, commandSchema.parse(input));
  const account = async (name: string, kind: string, opening: string, currency = "CNY") => (await submit({
    action: "account", operationId: randomUUID(), name, kind, currency, date: "2024-01-01", opening,
  })).id;
  const bank = await account("日常银行", "bank", "100");
  const card = await account("信用卡", "credit_card", "-90");
  const fund = await account("代管理财", "managed", "45");
  const foreign = await account("外币钱包", "wallet", "500", "USD");
  const record = (entry: Entry) => submit({ action: "record", operationId: randomUUID(), entry });
  const expense = (date: string, accountId: string, category: string, amount: string) =>
    record({ kind: "expense", date, accountId, category, amount, memo: "" });
  await expense("2024-01-03", bank, "餐饮-三餐", "10");
  await expense("2024-02-02", bank, "餐饮-三餐", "12.42");
  await expense("2024-02-03", card, "餐饮", "38");
  await expense("2024-02-02", foreign, "餐饮-三餐", "500");
  await record({ kind: "income", date: "2024-02-02", accountId: bank, category: "工资", amount: "200", memo: "" });
  await record({ kind: "transfer", date: "2024-02-03", fromId: bank, toId: card, amount: "25", memo: "" });
  await record({ kind: "valuation", date: "2024-02-04", accountId: fund, amount: "123", memo: "" });

  const end = "2024-02-04";
  const view = await getOverview(db, owner, end);
  const range = { start: "2024-02-01", end };
  const { buckets } = statisticsBuckets("month", range);
  const previous = previousStatisticsRange("month", range, end);
  const viewStats = analyzeStatistics(view, range, buckets, "CNY", "", previous);
  assert.equal(viewStats.totals.values.net.toFixed(2), "149.58");
  assert.equal(viewStats.periods[1].values.expense.toFixed(2), "12.42");
  assert.equal(viewStats.transfers.repayment.amount.toFixed(2), "25.00");
  assert.equal(viewStats.transfers.transfer.entries.length, 0);
  assert.equal(viewStats.expense[0].difference.toFixed(2), "40.42");
  assert.deepEqual(viewStats.expense[0].children.map(({ name, amount }) => [name, amount.toFixed(2)]),
    [["", "38.00"], ["三餐", "12.42"]]);
  const cardStats = analyzeStatistics(view, range, buckets, "CNY", card);
  assert.equal(cardStats.totals.values.net.toFixed(2), "-38.00");
  assert.equal(cardStats.transfers.repayment.entries.length, 1);

  const points = await getAssetTrend(db, owner, ["2023-12-31", "2024-01-31", end], "CNY");
  assert.deepEqual(points.map(({ date, net }) => [date, net]), [["2024-01-31", "45.00"], [end, "272.58"]]);
  const [{ assets, liabilities, net }] = summarizeAccountAssets(view.accounts);
  assert.deepEqual(points.at(-1), { date: end, currency: "CNY", assets, liabilities, net });
  assert.equal((await getAssetTrend(db, owner, [end], "CNY", fund))[0]?.net, "123");
  assert.deepEqual(await getAssetTrend(db, randomUUID(), [end], "CNY"), []);
});

test("多账本保留原数据，独立处理账户、流水、走势及可恢复删除", async (context) => {
  const db = await localDatabase("memory://");
  context.after(() => db.close());
  const owner = randomUUID();
  const day = "2024-05-06";
  const accountCommand = (opening: string) => commandSchema.parse({
    action: "account", name: "日常资金", kind: "bank", currency: "CNY", date: day, opening, operationId: randomUUID(),
  });
  const original = await writeLedger(db, owner, accountCommand("100"));
  const [initial] = (await listBooks(db, owner)).books;
  assert.equal(initial.id, owner);
  const previous = await getOverview(db, { owner, book: initial.id }, day);
  assert.equal(previous.accounts[0].id, original.id);

  const create = { action: "create", name: "旅行", operationId: randomUUID() } as const;
  const second = await changeBook(db, owner, create);
  assert.equal(await changeBook(db, owner, create).then(({ id }) => id), second.id);
  await assert.rejects(changeBook(db, owner, { ...create, operationId: randomUUID() }), /同名账本/);
  const scope = { owner, book: second.id };
  assert.deepEqual((await getOverview(db, scope, day)).accounts, []);
  const created = await writeLedger(db, scope, accountCommand("250"));
  assert.deepEqual(await getHistory(db, scope, original.id), []);
  assert.equal((await getHistory(db, scope, created.id)).length, 1);
  assert.equal((await getAssetTrend(db, scope, [day], "CNY"))[0].net, "250.00");
  assert.equal((await getAssetTrend(db, { owner, book: initial.id }, [day], "CNY"))[0].net, "100.00");
  const foreign = randomUUID();
  assert.equal((await listBooks(db, foreign)).books.length, 1);
  await assert.rejects(getOverview(db, { owner: foreign, book: second.id }, day), /账本不存在/);
  await assert.rejects(writeLedger(db, { owner: foreign, book: second.id }, accountCommand("1")), /账本不存在/);

  const updated = await changeBook(db, owner, { action: "rename", id: second.id, version: second.version, name: "旅行基金" });
  await assert.rejects(changeBook(db, owner, { action: "delete", id: second.id, version: second.version }), /已在其他设备上更改/);
  const removed = await changeBook(db, owner, { action: "delete", id: updated.id, version: updated.version });
  assert.equal((await listBooks(db, owner)).trash[0].name, "旅行基金");
  await assert.rejects(getOverview(db, scope, day), /回收站/);
  await assert.rejects(writeLedger(db, scope, accountCommand("0")), /回收站/);
  await assert.rejects(changeBook(db, owner, { action: "delete", id: initial.id, version: initial.version }), /至少保留/);
  const restored = await changeBook(db, owner, { action: "restore", id: removed.id, version: removed.version });
  assert.equal(restored.deleted, false);
  assert.equal((await getOverview(db, scope, day)).accounts[0].balance, "250.00");

  const deletions = await Promise.allSettled([
    changeBook(db, owner, { action: "delete", id: restored.id, version: restored.version }),
    changeBook(db, owner, { action: "delete", id: initial.id, version: initial.version }),
  ]);
  assert.equal(deletions.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal((await listBooks(db, owner)).books.length, 1);
});
