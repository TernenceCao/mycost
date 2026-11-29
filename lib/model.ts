import { z } from "zod";

export const currencyNames = { CNY: "人民币", HKD: "港币", USD: "美元" } as const;
export const currencySigns = { CNY: "¥", HKD: "HK$", USD: "US$" } as const;
export const accountNames = {
  bank: "银行卡", cash: "现金", wallet: "支付钱包", money_market: "零钱理财",
  earmarked: "专项资金",
  huabei: "花呗", jd_baitiao: "京东白条", credit_card: "信用卡", consumer_credit: "其他消费信用",
  broker: "券商账户", fund: "基金理财", managed: "代管理财",
  housing_fund: "公积金", medical: "医保个人账户",
} as const;
export type AccountKind = keyof typeof accountNames;
const fundingAccountKinds: readonly AccountKind[] = ["bank", "cash", "wallet", "money_market"];
const earmarkedAccountKinds: readonly AccountKind[] = ["earmarked"];
const creditAccountKinds: readonly AccountKind[] = ["huabei", "jd_baitiao", "credit_card", "consumer_credit"];
type AccountGroup = "funding" | "earmarked" | "investment" | "credit" | "restricted";
export const accountGroups: { id: AccountGroup; label: string; kinds: readonly AccountKind[] }[] = [
  { id: "funding", label: "资金账户", kinds: fundingAccountKinds },
  { id: "earmarked", label: "专项账户", kinds: earmarkedAccountKinds },
  { id: "investment", label: "理财账户", kinds: ["broker", "fund", "managed"] },
  { id: "credit", label: "信用账户", kinds: creditAccountKinds },
  { id: "restricted", label: "受限资金账户", kinds: ["housing_fund", "medical"] },
];

export const cashBalanceGroups: { label: string; kinds: readonly AccountKind[]; daily: boolean }[] = [
  { label: "资金账户", kinds: fundingAccountKinds, daily: true },
  { label: "专项资金", kinds: earmarkedAccountKinds, daily: false },
  { label: "券商账面现金", kinds: ["broker"], daily: false },
  { label: "信用账户余额", kinds: creditAccountKinds, daily: true },
];

export function isCreditAccount(kind: AccountKind) {
  return creditAccountKinds.includes(kind);
}

export function usesValuation(kind: AccountKind) {
  return kind === "fund" || kind === "managed";
}

export function countsAsNetCash(kind: AccountKind) {
  return cashBalanceGroups.some((group) => group.kinds.includes(kind));
}

export function acceptsInvestmentDistribution(kind: AccountKind) {
  return countsAsNetCash(kind) && !isCreditAccount(kind);
}
export const marketInfo = {
  SSE: { label: "上海证券交易所", currency: "CNY" },
  SZSE: { label: "深圳证券交易所", currency: "CNY" },
  BSE: { label: "北京证券交易所", currency: "CNY" },
  HKEX: { label: "香港交易所", currency: "HKD" },
  NYSE: { label: "纽约证券交易所", currency: "USD" },
  NASDAQ: { label: "纳斯达克", currency: "USD" },
  AMEX: { label: "NYSE American", currency: "USD" },
} as const;
export const eventNames = {
  opening_cash: "期初余额", opening_security: "期初持仓", income: "收入", expense: "支出",
  transfer: "转账", buy: "买入", sell: "卖出", dividend: "现金分红", valuation: "估值快照",
  investment_distribution: "投资分红",
} as const;

const id = z.uuid();
export const date = z.iso.date({ error: "请输入有效日期" }).refine(
  (value) => value >= "1900-01-01" && value <= "2199-12-31", "日期超出支持范围",
);
const money = z.string().regex(/^-?\d{1,16}(\.\d{1,2})?$/, "金额最多保留两位小数");
const unsignedMoney = money.refine((value) => !value.startsWith("-"), "金额必须为非负数");
const positive = (value: string) => /[1-9]/.test(value);
const amount = unsignedMoney.refine(positive, "金额必须大于零");
const quantity = z.string().regex(/^\d{1,12}(\.\d{1,8})?$/, "数量或价格最多保留八位小数")
  .refine(positive, "数量或价格必须大于零");
const text = z.string().trim().max(200, "备注最多 200 字");
const category = z.string().trim().min(1, "请输入分类").max(40, "分类最多 40 字");
const currency = z.enum(Object.keys(currencyNames) as (keyof typeof currencyNames)[]);
const accountName = z.string().trim().min(1, "请输入账户名称").max(60);
const bankName = z.string().trim().min(1, "请输入银行名称").max(40, "银行名称最多 40 字");
const version = z.number().int().positive();
const month = z.string().regex(/^(19\d{2}|20\d{2}|21\d{2})-(0[1-9]|1[0-2])$/, "月份格式为 YYYY-MM");
const summaryMode = z.enum(["auto", "include", "exclude"]);
const accountFields = {
  name: accountName, kind: z.enum(Object.keys(accountNames) as AccountKind[]), currency,
  date: date.optional(), opening: money.optional(),
  purpose: z.string().trim().min(1).max(120, "用途备注最多 120 字").optional(),
  bankName: bankName.optional(),
  moneyMarketProduct: z.string().trim().min(1, "请输入产品名称").max(40, "产品名称最多 40 字").nullable().optional(),
  summaryMode: summaryMode.optional(),
  monthlyDividendFrom: month.nullable().optional(),
};
const market = z.enum(["SSE", "SZSE", "BSE", "HKEX", "NYSE", "NASDAQ", "AMEX"]);
const base = { date, memo: text.default("") };
const security = {
  market,
  symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9.\-]{0,11}$/, "请输入有效证券代码"),
};

const cashOpening = z.object({ ...base, kind: z.literal("opening_cash"), accountId: id, amount: money });
const securityOpening = z.object({
  ...base, ...security, kind: z.literal("opening_security"), accountId: id, quantity, cost: unsignedMoney.optional(),
});
const trade = { ...base, ...security, accountId: id, quantity, price: quantity, fee: unsignedMoney, tax: unsignedMoney, settlement: date.optional() };
export const entrySchema = z.discriminatedUnion("kind", [
  cashOpening,
  securityOpening,
  z.object({ ...base, kind: z.literal("income"), accountId: id, category, amount }),
  z.object({ ...base, kind: z.literal("expense"), accountId: id, category, amount }),
  z.object({ ...base, kind: z.literal("transfer"), fromId: id, toId: id, amount }),
  z.object({ ...trade, kind: z.literal("buy") }),
  z.object({ ...trade, kind: z.literal("sell") }),
  z.object({ ...base, ...security, kind: z.literal("dividend"), accountId: id, amount }),
  z.object({ ...base, kind: z.literal("valuation"), accountId: id, amount: unsignedMoney }),
  z.object({ ...base, kind: z.literal("investment_distribution"), accountId: id, investmentAccountId: id, month, amount }),
]);

export const commandSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("account"), operationId: id, ...accountFields,
  }),
  z.object({
    action: z.literal("update_account"), operationId: id, accountId: id, version, ...accountFields,
  }),
  z.object({
    action: z.literal("delete_account"), operationId: id, accountId: id, version,
  }),
  z.object({
    action: z.literal("restore_account"), operationId: id, accountId: id, version,
  }),
  z.object({
    action: z.literal("update_bank"), operationId: id, accountId: id, name: accountName, bankName: bankName.nullable(),
    expected: z.object({ name: accountName, bankName: bankName.nullable() }),
  }),
  z.object({ action: z.literal("record"), operationId: id, entry: entrySchema }),
  z.object({
    action: z.literal("correct"), operationId: id, eventId: id,
    revision: z.number().int().positive(), entry: entrySchema,
  }),
]);

export type Currency = z.infer<typeof currency>;
export type SummaryMode = z.infer<typeof summaryMode>;
export type Market = z.infer<typeof market>;
export type Entry = z.infer<typeof entrySchema>;
export type EntryKind = Entry["kind"];
export type Command = z.infer<typeof commandSchema>;

export interface Account {
  id: string;
  name: string;
  kind: AccountKind;
  currency: Currency;
  openedOn: string | null;
  purpose: string | null;
  bankName: string | null;
  moneyMarketProduct: string | null;
  summaryMode: SummaryMode;
  monthlyDividendFrom: string | null;
  version: number;
  opening: string | null;
  activityCount: number;
  balance: string;
  settled: string;
  pending: number;
  valuation: { date: string; amount: string } | null;
}

export type TrashedAccount = Pick<Account, "id" | "name" | "kind" | "currency" | "bankName" | "moneyMarketProduct" | "version">;

export interface RecordedEntry {
  id: string;
  revision: number;
  recordedAt: string;
  entry: Entry;
}

export interface Position {
  accountId: string;
  market: Market;
  symbol: string;
  quantity: string;
}

export interface BookValueDay {
  date: string;
  currency: Currency;
  assets: string;
  liabilities: string;
  net: string;
}

export interface Overview {
  asOf: string;
  accounts: Account[];
  trash: TrashedAccount[];
  entries: RecordedEntry[];
  positions: Position[];
  monthlyFlow: { currency: Currency; income: string; expense: string }[];
  monthlyBookValues: BookValueDay[];
}

export function today() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
}
