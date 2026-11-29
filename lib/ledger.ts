import { createHash } from "node:crypto";
import Decimal from "decimal.js";
import type { Database, DatabaseSession } from "./database";
import { acceptsInvestmentDistribution, countsAsNetCash, marketInfo, today, usesValuation, type Account, type BookValueDay, type Command, type Currency, type Entry, type Overview, type Position, type RecordedEntry, type TrashedAccount } from "./model";
import { monthDates } from "./monthly-analysis";

import { lockLedger, requireActiveBook, type LedgerScope } from "./books";
import { LedgerError } from "./ledger-error";

export { LedgerError } from "./ledger-error";

type AccountRow = Omit<Account, "balance" | "settled" | "pending" | "valuation" | "opening" | "activityCount"> & { deleted: boolean };
type AccountDetails = Extract<Command, { action: "account" | "update_account" }>;
type AccountChange = Extract<Command, { action: "update_account" | "delete_account" | "restore_account" }>;
type CashMovement = { accountId: string; amount: string; settlesOn: string | null };
type SecurityMovement = Omit<Position, "quantity"> & { quantity: string };

const Amount = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

async function useLedgerScope(session: DatabaseSession, scope: string | LedgerScope, writing = false) {
  const owner = typeof scope === "string" ? scope : scope.book;
  if (writing) await lockLedger(session, owner);
  if (typeof scope !== "string") await requireActiveBook(session, scope);
  await session.query("SELECT set_config('finance.owner_id', $1, true)", [owner]);
  return owner;
}

const accountColumns = `id, name, kind, currency, opened_on::text AS "openedOn", purpose,
  bank_name AS "bankName", money_market_product AS "moneyMarketProduct", summary_mode AS "summaryMode",
  to_char(monthly_dividend_from, 'YYYY-MM') AS "monthlyDividendFrom", account_version AS version, deleted_at IS NOT NULL AS deleted`;
const revisionColumns = `r.event_id AS id, r.revision, r.payload AS entry,
  to_char(r.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "recordedAt"`;

async function findAccount(session: DatabaseSession, owner: string, id: string, includeDeleted = false) {
  const [account] = await session.query<AccountRow>(
    `SELECT ${accountColumns} FROM finance.accounts WHERE owner_id = $1 AND id = $2`, [owner, id],
  );
  if (!account || (account.deleted && !includeDeleted)) throw new LedgerError("账户不存在或已删除", 404);
  return account;
}

async function movements(session: DatabaseSession, owner: string, entry: Entry, existingId: string) {
  const ids = entry.kind === "transfer" ? [entry.fromId, entry.toId] :
    entry.kind === "investment_distribution" ? [entry.accountId, entry.investmentAccountId] : [entry.accountId];
  const accounts: AccountRow[] = [];
  for (const id of ids) accounts.push(await findAccount(session, owner, id));
  const [account, other] = accounts;
  if (accounts.some((item) => item.openedOn && entry.date < item.openedOn)) throw new LedgerError("记录日期早于相关账户的期初日期");

  const cash: CashMovement[] = [];
  const securities: SecurityMovement[] = [];
  const postCash = (amount: Decimal.Value, accountId = account.id, settlesOn: string | null = entry.date) => {
    cash.push({ amount: new Amount(amount).toFixed(2), accountId, settlesOn });
  };

  if (entry.kind === "transfer") {
    if (account.id === other.id) throw new LedgerError("转出和转入账户必须不同");
    if (account.currency !== other.currency) throw new LedgerError("目前支持同币种转账");
    postCash(new Amount(entry.amount).negated());
    postCash(entry.amount, other.id);
  } else if (entry.kind === "investment_distribution") {
    if (!usesValuation(other.kind)) throw new LedgerError("请选择基金理财或代管理财账户作为分红来源");
    if (account.currency !== other.currency || !acceptsInvestmentDistribution(account.kind)) {
      throw new LedgerError("请选择同币种的资金、专项或券商账户接收分红");
    }
    postCash(entry.amount);
  } else if (entry.kind === "opening_cash" || entry.kind === "income" || entry.kind === "expense") {
    postCash(entry.kind === "expense" ? new Amount(entry.amount).negated() : entry.amount);
  } else if (entry.kind === "valuation") {
    if (!usesValuation(account.kind)) throw new LedgerError("请选择基金理财或代管理财账户");
    const [prior] = await session.query(
      `SELECT 1 FROM finance.event_revisions r
       JOIN finance.events e ON (e.owner_id, e.id, e.revision) = (r.owner_id, r.event_id, r.revision)
       WHERE r.owner_id = $1 AND r.kind = 'valuation' AND r.payload ->> 'accountId' = $2
         AND r.occurred_on = $3 AND e.id <> $4 LIMIT 1`,
      [owner, account.id, entry.date, existingId],
    );
    if (prior) throw new LedgerError("该账户当天已有估值，请更正原记录", 409);
  }

  if ("market" in entry) {
    if (account.kind !== "broker") throw new LedgerError("请选择券商账户");
    if (account.currency !== marketInfo[entry.market].currency) throw new LedgerError("证券市场与账户币种不匹配");
    if (entry.kind === "opening_security") {
      if (entry.date !== account.openedOn) throw new LedgerError("期初持仓日期须与券商账户的期初日期一致");
      const [prior] = await session.query(
        `SELECT 1 FROM finance.security_movements s
         JOIN finance.events e ON (e.owner_id, e.id, e.revision) = (s.owner_id, s.event_id, s.revision)
         JOIN finance.event_revisions r ON (r.owner_id, r.event_id, r.revision) = (s.owner_id, s.event_id, s.revision)
         WHERE s.owner_id = $1 AND s.account_id = $2 AND s.market = $3 AND s.symbol = $4
           AND e.id <> $5 AND r.kind = 'opening_security' LIMIT 1`,
        [owner, account.id, entry.market, entry.symbol, existingId],
      );
      if (prior) throw new LedgerError("该证券已有期初持仓，请更正原记录", 409);
    }
    if (entry.kind === "dividend") {
      postCash(entry.amount);
    } else {
      const quantity = new Amount(entry.quantity);
      securities.push({
        accountId: account.id, market: entry.market, symbol: entry.symbol,
        quantity: (entry.kind === "sell" ? quantity.negated() : quantity).toFixed(8),
      });
      if (entry.kind === "buy" || entry.kind === "sell") {
        if (entry.settlement && entry.settlement < entry.date) throw new LedgerError("交割日不能早于成交日");
        const gross = quantity.mul(entry.price).toDecimalPlaces(2);
        const proceeds = (entry.kind === "buy" ? gross.negated() : gross).minus(entry.fee).minus(entry.tax);
        if (proceeds.abs().gte("10000000000000000000000")) throw new LedgerError("成交金额超出支持范围");
        postCash(proceeds, account.id, entry.settlement ?? null);
      }
    }
  }

  return { cash, securities };
}

async function validateHoldings(session: DatabaseSession, owner: string) {
  const [invalid] = await session.query<{ symbol: string; day: string }>(
    `WITH daily AS (
       SELECT s.account_id, s.market, s.symbol, r.occurred_on, sum(s.quantity) AS change
       FROM finance.security_movements s
       JOIN finance.events e ON (e.owner_id, e.id, e.revision) = (s.owner_id, s.event_id, s.revision)
       JOIN finance.event_revisions r ON (r.owner_id, r.event_id, r.revision) = (s.owner_id, s.event_id, s.revision)
       WHERE s.owner_id = $1
       GROUP BY s.account_id, s.market, s.symbol, r.occurred_on
     ), balances AS (
       SELECT symbol, occurred_on, sum(change) OVER (PARTITION BY account_id, market, symbol ORDER BY occurred_on) AS balance
       FROM daily
     )
     SELECT symbol, occurred_on::text AS day FROM balances WHERE balance < 0 ORDER BY occurred_on, symbol LIMIT 1`,
    [owner],
  );
  if (invalid) throw new LedgerError(`${invalid.symbol} 在 ${invalid.day} 的日终持仓会变为负数，请核对期初持仓和成交日期`, 409);
}

type WriteResult = { id: string; revision: number };

async function insertRevision(session: DatabaseSession, owner: string, id: string, revision: number, entry: Entry) {
  const { cash, securities } = await movements(session, owner, entry, id);
  await session.query(
    "INSERT INTO finance.event_revisions (owner_id, event_id, revision, kind, occurred_on, payload) VALUES ($1, $2, $3, $4, $5, $6)",
    [owner, id, revision, entry.kind, entry.date, JSON.stringify(entry)],
  );
  for (const item of cash) {
    await session.query(
      "INSERT INTO finance.cash_movements (owner_id, event_id, revision, account_id, amount, settles_on) VALUES ($1, $2, $3, $4, $5, $6)",
      [owner, id, revision, item.accountId, item.amount, item.settlesOn],
    );
  }
  for (const item of securities) {
    await session.query(
      "INSERT INTO finance.security_movements (owner_id, event_id, revision, account_id, market, symbol, quantity) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [owner, id, revision, item.accountId, item.market, item.symbol, item.quantity],
    );
  }
}

async function storeRevision(session: DatabaseSession, owner: string, id: string, revision: number, entry: Entry) {
  if (revision === 1) {
    await session.query("INSERT INTO finance.events (owner_id, id, revision) VALUES ($1, $2, 1)", [owner, id]);
  }
  await insertRevision(session, owner, id, revision, entry);
  if (revision > 1) {
    await session.query("UPDATE finance.events SET revision = $3 WHERE owner_id = $1 AND id = $2", [owner, id, revision]);
  }
}

function accountOpening(details: AccountDetails, id: string): Extract<Entry, { kind: "opening_cash" | "valuation" }> | undefined {
  const manual = usesValuation(details.kind);
  if (details.date && details.date > today()) throw new LedgerError("期初日期不能晚于今天");
  if (!manual && (!details.date || details.opening === undefined)) throw new LedgerError("请填写期初日期和期初余额");
  if (manual && details.opening !== undefined && (!details.date || details.opening.startsWith("-"))) {
    throw new LedgerError("请输入有效的期初日期和非负市值");
  }
  if (details.purpose && details.kind !== "earmarked") throw new LedgerError("用途备注适用于专项账户");
  if (details.bankName && details.kind !== "bank") throw new LedgerError("开户银行适用于银行卡账户");
  if (details.moneyMarketProduct && details.kind !== "money_market") throw new LedgerError("产品名称适用于零钱理财账户");
  if (details.monthlyDividendFrom && !manual) throw new LedgerError("月度分红计划适用于基金理财或代管理财账户");
  if (!details.date || details.opening === undefined) return undefined;
  return { kind: manual ? "valuation" : "opening_cash", accountId: id, date: details.date, amount: details.opening, memo: "" };
}

async function updateAccountRow(session: DatabaseSession, sql: string, params: unknown[], conflict: string) {
  try {
    await session.query(sql, params);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "23505") throw new LedgerError(conflict, 409);
    throw error;
  }
}

async function changeAccount(session: DatabaseSession, owner: string, account: AccountRow, command: AccountChange) {
  if (account.version !== command.version) throw new LedgerError("账户已被更新，请刷新后重试", 409);
  if (account.deleted !== (command.action === "restore_account")) {
    throw new LedgerError(account.deleted ? "该账户已在回收站" : "该账户已恢复", 409);
  }

  if (command.action !== "update_account") {
    await updateAccountRow(session,
      `UPDATE finance.accounts SET deleted_at = CASE WHEN $3::boolean THEN statement_timestamp() ELSE NULL END,
         account_version = account_version + 1
       WHERE owner_id = $1 AND id = $2`,
      [owner, account.id, command.action === "delete_account"],
      "已有同名账户，请先修改现有账户的名称再恢复",
    );
    return;
  }

  const opening = accountOpening(command, account.id);
  const [activity] = await session.query<{ firstDate: string | null; openingSecurity: boolean }>(
    `SELECT min(r.occurred_on)::text AS "firstDate", coalesce(bool_or(r.kind = 'opening_security'), false) AS "openingSecurity"
     FROM finance.events e JOIN finance.event_revisions r
       ON (e.owner_id, e.id, e.revision) = (r.owner_id, r.event_id, r.revision)
     WHERE e.owner_id = $1 AND e.id <> $2
       AND $2::text IN (r.payload ->> 'accountId', r.payload ->> 'fromId', r.payload ->> 'toId', r.payload ->> 'investmentAccountId')`,
    [owner, account.id],
  );
  if (activity.firstDate && (account.kind !== command.kind || account.currency !== command.currency)) {
    throw new LedgerError("账户已有流水，类型和币种需与原流水一致", 409);
  }
  if (activity.firstDate && command.date && command.date > activity.firstDate) {
    throw new LedgerError(`期初日期不能晚于第一笔关联流水（${activity.firstDate}）`, 409);
  }
  if (activity.openingSecurity && (command.date ?? null) !== account.openedOn) {
    throw new LedgerError("该账户已有期初持仓，期初日期需与持仓日期一致", 409);
  }

  const [prior] = await session.query<RecordedEntry>(
    `SELECT ${revisionColumns} FROM finance.events e JOIN finance.event_revisions r
       ON (e.owner_id, e.id, e.revision) = (r.owner_id, r.event_id, r.revision)
     WHERE e.owner_id = $1 AND e.id = $2`, [owner, account.id],
  );
  const priorEntry = prior?.entry;
  const oldOpening = priorEntry && (priorEntry.kind === "opening_cash" || priorEntry.kind === "valuation") &&
    priorEntry.accountId === account.id ? priorEntry : undefined;
  if (prior && !oldOpening && opening) throw new LedgerError("原期初估值已转到其他账户，请另录一笔估值", 409);
  if (oldOpening && !opening) throw new LedgerError("请填写期初金额及日期");

  const product = command.kind === "money_market" && command.moneyMarketProduct === undefined
    ? account.moneyMarketProduct : command.moneyMarketProduct ?? null;
  const plan = usesValuation(command.kind)
    ? command.monthlyDividendFrom === undefined ? account.monthlyDividendFrom : command.monthlyDividendFrom
    : null;
  await updateAccountRow(session,
    `UPDATE finance.accounts SET name = $3, kind = $4, currency = $5, opened_on = $6,
       purpose = $7, bank_name = $8, money_market_product = $9, summary_mode = $10, monthly_dividend_from = $11,
       account_version = account_version + 1
     WHERE owner_id = $1 AND id = $2`,
    [owner, account.id, command.name, command.kind, command.currency, command.date ?? null, command.purpose ?? null,
      command.bankName ?? null, product, command.summaryMode ?? account.summaryMode, plan ? `${plan}-01` : null],
    "已有同名账户，请调整账户名称",
  );
  if (opening) {
    const date = oldOpening?.kind === opening.kind && opening.date === account.openedOn ? oldOpening.date : opening.date;
    if (!oldOpening || oldOpening.kind !== opening.kind || date !== oldOpening.date || !new Amount(oldOpening.amount).equals(opening.amount)) {
      await storeRevision(session, owner, account.id, (prior?.revision ?? 0) + 1, { ...opening, date, memo: oldOpening?.memo ?? "" });
    }
  }
}

export function writeLedger(database: Database, scope: string | LedgerScope, command: Command): Promise<WriteResult> {
  return database.transaction(async (session) => {
    const owner = await useLedgerScope(session, scope, true);
    const fingerprint = createHash("sha256").update(JSON.stringify(command)).digest("hex");
    const [prior] = await session.query<{ fingerprint: string; result: WriteResult }>(
      "SELECT fingerprint, result FROM finance.operations WHERE owner_id = $1 AND id = $2", [owner, command.operationId],
    );
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new LedgerError("该提交编号已经用于另一笔记录", 409);
      return prior.result;
    }

    let entry: Entry | undefined;
    let id = command.operationId;
    let revision = 1;
    if (command.action === "account") {
      entry = accountOpening(command, id);
      const created = await session.query(
        `INSERT INTO finance.accounts
           (owner_id, id, name, kind, currency, opened_on, purpose, bank_name, money_market_product, summary_mode, monthly_dividend_from)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (owner_id, name, currency, (coalesce(bank_name, '')), (coalesce(money_market_product, '')))
           WHERE deleted_at IS NULL DO NOTHING RETURNING id`,
        [owner, id, command.name, command.kind, command.currency, command.date ?? null, command.purpose ?? null, command.bankName ?? null,
          command.moneyMarketProduct ?? null, command.summaryMode ?? "auto", command.monthlyDividendFrom ? `${command.monthlyDividendFrom}-01` : null],
      );
      if (created.length === 0) {
        const scope = command.bankName ? "该银行和币种" : command.moneyMarketProduct ? "该产品和币种" : "该币种";
        throw new LedgerError(`${scope}已有同名账户`, 409);
      }
    } else if (command.action === "update_account" || command.action === "delete_account" || command.action === "restore_account") {
      const account = await findAccount(session, owner, command.accountId, true);
      await changeAccount(session, owner, account, command);
      id = account.id;
      revision = account.version + 1;
    } else if (command.action === "update_bank") {
      const account = await findAccount(session, owner, command.accountId);
      if (account.kind !== "bank") throw new LedgerError("请选择银行卡账户");
      if (account.name !== command.expected.name || account.bankName !== command.expected.bankName) {
        throw new LedgerError("账户已在其他设备上更改，请刷新后重试", 409);
      }
      id = account.id;
      await updateAccountRow(session,
        "UPDATE finance.accounts SET name = $3, bank_name = $4, account_version = account_version + 1 WHERE owner_id = $1 AND id = $2",
        [owner, id, command.name, command.bankName], "该银行和币种已有同名账户");
    } else {
      entry = command.entry;
      if (command.action === "correct") {
        id = command.eventId;
        const [current] = await session.query<RecordedEntry>(
          `SELECT ${revisionColumns} FROM finance.visible_events e JOIN finance.event_revisions r
           ON (e.owner_id, e.id, e.revision) = (r.owner_id, r.event_id, r.revision)
           WHERE e.owner_id = $1 AND e.id = $2`,
          [owner, id],
        );
        if (!current) throw new LedgerError("记录不存在", 404);
        if (current.revision !== command.revision) throw new LedgerError("记录已在其他设备上更改，请刷新后重新操作", 409);
        if (current.entry.kind !== entry.kind) throw new LedgerError("更正时须保留原记录类型");
        if ((current.entry.kind === "opening_cash" || (current.entry.kind === "valuation" && current.entry.accountId === id)) &&
            (!("accountId" in entry) || current.entry.accountId !== entry.accountId || current.entry.date !== entry.date)) {
          throw new LedgerError("调整期初日期请打开账户的编辑窗口");
        }
        revision = current.revision + 1;
      } else if (entry.kind === "opening_cash") {
        throw new LedgerError("期初余额随账户建立，请更正已存在的记录");
      }
    }
    if (entry) {
      if (entry.date > today()) throw new LedgerError("记录日期不能晚于今天");
      await storeRevision(session, owner, id, revision, entry);
      if (revision > 1 && (entry.kind === "opening_cash" || (entry.kind === "valuation" && entry.accountId === id))) {
        await session.query("UPDATE finance.accounts SET account_version = account_version + 1 WHERE owner_id = $1 AND id = $2", [owner, entry.accountId]);
      }
      if (entry.kind === "buy" || entry.kind === "sell" || entry.kind === "opening_security") await validateHoldings(session, owner);
    }

    const result = { id, revision };
    await session.query("INSERT INTO finance.operations VALUES ($1, $2, $3, $4)", [owner, command.operationId, fingerprint, JSON.stringify(result)]);
    return result;
  });
}

async function bookValues(session: DatabaseSession, owner: string, dates: string[], eligible: Pick<Account, "id" | "kind">[]) {
  if (!eligible.length) return [];
  return session.query<BookValueDay>(
    `WITH days AS (
       SELECT day, lag(day, 1, '-infinity'::date) OVER (ORDER BY day) AS previous_day FROM unnest($2::date[]) d(day)
     ), cash_by_day AS (
       SELECT m.account_id, d.day, sum(m.amount) AS change
       FROM finance.cash_movements m
       JOIN finance.visible_events e ON (e.owner_id, e.id, e.revision) = (m.owner_id, m.event_id, m.revision)
       JOIN finance.event_revisions r ON (r.owner_id, r.event_id, r.revision) = (m.owner_id, m.event_id, m.revision)
       JOIN days d ON r.occurred_on > d.previous_day AND r.occurred_on <= d.day
       WHERE m.owner_id = $1 AND m.account_id = ANY($3::uuid[])
       GROUP BY m.account_id, d.day
     ), account_days AS (
       SELECT d.day, a.currency,
         CASE WHEN a.id = ANY($4::uuid[]) THEN latest.amount
         ELSE coalesce(sum(c.change) OVER (PARTITION BY a.id ORDER BY d.day), 0) END AS amount
       FROM days d JOIN finance.accounts a ON a.owner_id = $1 AND a.id = ANY($3::uuid[])
       LEFT JOIN cash_by_day c ON (c.account_id, c.day) = (a.id, d.day)
       LEFT JOIN LATERAL (
         SELECT (r.payload ->> 'amount')::numeric AS amount
         FROM finance.event_revisions r
         JOIN finance.visible_events e ON (e.owner_id, e.id, e.revision) = (r.owner_id, r.event_id, r.revision)
         WHERE a.id = ANY($4::uuid[]) AND r.owner_id = $1 AND r.kind = 'valuation'
           AND r.payload ->> 'accountId' = a.id::text AND r.occurred_on <= d.day
         ORDER BY r.occurred_on DESC LIMIT 1
       ) latest ON true
       WHERE a.opened_on IS NULL OR a.opened_on <= d.day
     )
     SELECT day::text AS date, currency, coalesce(sum(amount) FILTER (WHERE amount > 0), 0)::text AS assets,
       coalesce(-sum(amount) FILTER (WHERE amount < 0), 0)::text AS liabilities, coalesce(sum(amount), 0)::text AS net
     FROM account_days GROUP BY day, currency HAVING count(amount) > 0 ORDER BY day, currency`,
    [owner, dates, eligible.map(({ id }) => id), eligible.filter(({ kind }) => usesValuation(kind)).map(({ id }) => id)],
  );
}

export function getAssetTrend(database: Database, scope: string | LedgerScope, dates: string[], currency: Currency, accountId?: string) {
  return database.transaction(async (session) => {
    await session.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const owner = await useLedgerScope(session, scope);
    const accounts = await session.query<Pick<Account, "id" | "kind">>(
      `SELECT id, kind FROM finance.accounts
       WHERE owner_id = $1 AND deleted_at IS NULL AND currency = $2 AND ($3::uuid IS NULL OR id = $3)`,
      [owner, currency, accountId ?? null],
    );
    return bookValues(session, owner, dates, accounts);
  });
}

export function getOverview(database: Database, scope: string | LedgerScope, asOf: string): Promise<Overview> {
  return database.transaction(async (session) => {
    await session.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const owner = await useLedgerScope(session, scope);
    const accounts = await session.query<Account>(
      `WITH totals AS (
         SELECT m.account_id, sum(m.amount) AS balance,
           sum(m.amount) FILTER (WHERE m.settles_on <= $2::date) AS settled,
           count(*) FILTER (WHERE m.settles_on IS NULL OR m.settles_on > $2::date)::int AS pending
         FROM finance.cash_movements m
         JOIN finance.visible_events e ON (e.owner_id, e.id, e.revision) = (m.owner_id, m.event_id, m.revision)
         JOIN finance.event_revisions r ON (r.owner_id, r.event_id, r.revision) = (m.owner_id, m.event_id, m.revision)
         WHERE m.owner_id = $1 AND r.occurred_on <= $2::date GROUP BY m.account_id
       ), activity AS (
         SELECT ref.id, count(*)::int AS count
         FROM finance.events e JOIN finance.event_revisions r
           ON (e.owner_id, e.id, e.revision) = (r.owner_id, r.event_id, r.revision)
         CROSS JOIN LATERAL (
           VALUES (r.payload ->> 'accountId'), (r.payload ->> 'fromId'), (r.payload ->> 'toId'), (r.payload ->> 'investmentAccountId')
         ) ref(id)
         WHERE r.owner_id = $1 AND ref.id <> e.id::text
         GROUP BY ref.id
       )
       SELECT a.id, a.name, a.kind, a.currency, a.opened_on::text AS "openedOn", a.purpose, a.bank_name AS "bankName",
         a.money_market_product AS "moneyMarketProduct",
         a.summary_mode AS "summaryMode", to_char(a.monthly_dividend_from, 'YYYY-MM') AS "monthlyDividendFrom",
         a.account_version AS version, initial.payload ->> 'amount' AS opening, coalesce(activity.count, 0) AS "activityCount",
         coalesce(t.balance, 0)::text AS balance, coalesce(t.settled, 0)::text AS settled,
         coalesce(t.pending, 0) AS pending, v.valuation
       FROM finance.accounts a LEFT JOIN totals t ON a.id = t.account_id
       LEFT JOIN activity ON activity.id = a.id::text
       LEFT JOIN finance.events initial_event ON (initial_event.owner_id, initial_event.id) = (a.owner_id, a.id)
       LEFT JOIN finance.event_revisions initial
         ON (initial.owner_id, initial.event_id, initial.revision) = (initial_event.owner_id, initial_event.id, initial_event.revision)
         AND initial.kind IN ('opening_cash', 'valuation') AND initial.payload ->> 'accountId' = a.id::text
       LEFT JOIN LATERAL (
         SELECT jsonb_build_object('date', r.occurred_on::text, 'amount', r.payload ->> 'amount') AS valuation
         FROM finance.event_revisions r
         JOIN finance.visible_events e ON (e.owner_id, e.id, e.revision) = (r.owner_id, r.event_id, r.revision)
         WHERE r.owner_id = a.owner_id AND r.kind = 'valuation' AND r.payload ->> 'accountId' = a.id::text
           AND r.occurred_on <= $2::date
         ORDER BY r.occurred_on DESC LIMIT 1
       ) v ON true
       WHERE a.owner_id = $1 AND a.deleted_at IS NULL AND (a.opened_on IS NULL OR a.opened_on <= $2::date)
       ORDER BY a.opened_on, a.name, a.bank_name, a.money_market_product`, [owner, asOf],
    );
    const entries = await session.query<RecordedEntry>(
      `SELECT ${revisionColumns} FROM finance.visible_events e JOIN finance.event_revisions r
       ON (e.owner_id, e.id, e.revision) = (r.owner_id, r.event_id, r.revision)
       WHERE e.owner_id = $1 AND r.occurred_on <= $2::date
       ORDER BY r.occurred_on DESC, r.recorded_at DESC, r.event_id`, [owner, asOf],
    );
    const positions = await session.query<Position>(
      `SELECT s.account_id AS "accountId", s.market, s.symbol, trim_scale(sum(s.quantity))::text AS quantity
       FROM finance.security_movements s
       JOIN finance.visible_events e ON (e.owner_id, e.id, e.revision) = (s.owner_id, s.event_id, s.revision)
       JOIN finance.event_revisions r ON (r.owner_id, r.event_id, r.revision) = (s.owner_id, s.event_id, s.revision)
       WHERE s.owner_id = $1 AND r.occurred_on <= $2::date
       GROUP BY s.account_id, s.market, s.symbol HAVING sum(s.quantity) <> 0
       ORDER BY s.market, s.symbol, s.account_id`, [owner, asOf],
    );
    const monthlyFlow = await session.query<Overview["monthlyFlow"][number]>(
      `SELECT a.currency, coalesce(sum(m.amount) FILTER (WHERE r.kind = 'income'), 0)::text AS income,
         coalesce(-sum(m.amount) FILTER (WHERE r.kind = 'expense'), 0)::text AS expense
       FROM finance.cash_movements m
       JOIN finance.accounts a ON (a.owner_id, a.id) = (m.owner_id, m.account_id)
       JOIN finance.visible_events e ON (e.owner_id, e.id, e.revision) = (m.owner_id, m.event_id, m.revision)
       JOIN finance.event_revisions r ON (r.owner_id, r.event_id, r.revision) = (m.owner_id, m.event_id, m.revision)
       WHERE m.owner_id = $1 AND r.kind IN ('income', 'expense')
         AND r.occurred_on BETWEEN date_trunc('month', $2::date::timestamp)::date AND $2::date
       GROUP BY a.currency ORDER BY a.currency`, [owner, asOf],
    );
    const trash = await session.query<TrashedAccount>(
      `SELECT id, name, kind, currency, bank_name AS "bankName", money_market_product AS "moneyMarketProduct", account_version AS version
       FROM finance.accounts WHERE owner_id = $1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC`, [owner],
    );
    const cashAccounts = accounts.filter(({ kind, summaryMode }) => summaryMode === "include" ||
      (summaryMode === "auto" && countsAsNetCash(kind)));
    return { asOf, accounts, trash, entries, positions, monthlyFlow,
      monthlyBookValues: await bookValues(session, owner, monthDates(asOf).dates.slice(0, Number(asOf.slice(8))), cashAccounts) };
  });
}

export function getHistory(database: Database, scope: string | LedgerScope, id: string): Promise<RecordedEntry[]> {
  return database.transaction(async (session) => {
    const owner = await useLedgerScope(session, scope);
    return session.query<RecordedEntry>(
      `SELECT ${revisionColumns} FROM finance.event_revisions r
       JOIN finance.visible_events e ON (e.owner_id, e.id) = (r.owner_id, r.event_id)
       WHERE r.owner_id = $1 AND r.event_id = $2 ORDER BY r.revision DESC`, [owner, id],
    );
  });
}
