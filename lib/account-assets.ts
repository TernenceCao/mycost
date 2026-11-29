import Decimal from "decimal.js";
import { currencyNames, usesValuation, type Account, type Currency } from "./model";

const Amount = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
type BookValueAccount = Pick<Account, "kind" | "balance" | "valuation">;

export function accountBookValue(account: BookValueAccount) {
  return usesValuation(account.kind) ? account.valuation?.amount ?? null : account.balance;
}

export function summarizeAccountAssets(accounts: readonly (BookValueAccount & Pick<Account, "currency">)[]) {
  const currencies = (Object.keys(currencyNames) as Currency[])
    .filter((currency) => accounts.some((account) => account.currency === currency));
  return currencies.map((currency) => {
    let assets = new Amount(0);
    let liabilities = new Amount(0);
    let valued = 0;
    let pending = 0;
    for (const account of accounts) {
      if (account.currency !== currency) continue;
      const value = accountBookValue(account);
      if (value === null) {
        pending++;
        continue;
      }
      const amount = new Amount(value);
      valued++;
      if (amount.lt(0)) liabilities = liabilities.minus(amount);
      else assets = assets.plus(amount);
    }
    return { currency, valued, pending, assets: assets.toFixed(2), liabilities: liabilities.toFixed(2), net: assets.minus(liabilities).toFixed(2) };
  });
}
