import Decimal from "decimal.js";
import { cashBalanceGroups, countsAsNetCash, currencyNames, usesValuation, type Account, type Currency } from "./model";

const Amount = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

function summarizeGroup(label: string, accounts: Account[], valuation = false) {
  const rows = accounts.map((account) => ({
    account,
    amount: valuation ? account.valuation?.amount ?? null : account.balance,
    date: valuation ? account.valuation?.date : undefined,
  }));
  const subtotal = rows.reduce((sum, row) => sum.plus(row.amount ?? 0), new Amount(0));
  return { label, rows, subtotal: subtotal.toFixed(2) };
}

export function summarizeCash(accounts: readonly Account[]) {
  const currencies = (Object.keys(currencyNames) as Currency[])
    .filter((currency) => accounts.some((account) => account.currency === currency));
  if (!currencies.length) currencies.push("CNY");

  return currencies.map((currency) => {
    const localAccounts = accounts.filter((account) => account.currency === currency && account.summaryMode !== "exclude");
    let netCash = new Amount(0);
    let daily = new Amount(0);
    const groups = cashBalanceGroups.map((group) => {
      const breakdown = summarizeGroup(group.label, localAccounts.filter((account) => group.kinds.includes(account.kind)));
      netCash = netCash.plus(breakdown.subtotal);
      if (group.daily) daily = daily.plus(breakdown.subtotal);
      return breakdown;
    });
    const selected = localAccounts.filter((account) => account.summaryMode === "include" && !countsAsNetCash(account.kind));
    const assets = [
      summarizeGroup("纳入的投资估值", selected.filter((account) => usesValuation(account.kind)), true),
      summarizeGroup("纳入的受限资金", selected.filter((account) => !usesValuation(account.kind))),
    ];
    const total = assets.reduce((sum, group) => sum.plus(group.subtotal), netCash);
    return {
      currency, total: total.toFixed(2), netCash: netCash.toFixed(2), daily: daily.toFixed(2),
      includesAssets: selected.length > 0, groups: [...groups, ...assets],
    };
  });
}
