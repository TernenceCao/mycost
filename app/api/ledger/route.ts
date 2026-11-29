import { z } from "zod";
import { scopeFromRequest } from "../../../lib/books";
import { getDatabase } from "../../../lib/database";
import { getHistory, getOverview, LedgerError, writeLedger } from "../../../lib/ledger";
import { commandSchema, date, today } from "../../../lib/model";
import { apiError, apiJson, getOwner, verifyRequest } from "../../../lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    verifyRequest(request);
    const owner = await getOwner();
    const params = new URL(request.url).searchParams;
    const eventId = params.get("eventId");
    const database = await getDatabase();
    const scope = await scopeFromRequest(database, owner, request);
    if (eventId !== null) {
      if (!z.uuid().safeParse(eventId).success) throw new LedgerError("记录编号无效");
      const history = await getHistory(database, scope, eventId);
      if (!history.length) throw new LedgerError("记录不存在", 404);
      return apiJson({ history });
    }
    const asOf = date.safeParse(params.get("asOf") ?? today());
    if (!asOf.success || asOf.data > today()) throw new LedgerError("请选择今天或之前的日期");
    return apiJson(await getOverview(database, scope, asOf.data));
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    verifyRequest(request, true);
    const owner = await getOwner();
    const raw = await request.text();
    if (raw.length > 16_000) throw new LedgerError("记录过大", 413);
    const command = commandSchema.safeParse(JSON.parse(raw));
    if (!command.success) {
      const issue = command.error.issues[0];
      throw new LedgerError(issue.code === "invalid_type" || issue.code === "invalid_value" ? "请填写所有必填字段" : issue.message);
    }
    const database = await getDatabase();
    return apiJson(await writeLedger(database, await scopeFromRequest(database, owner, request), command.data));
  } catch (error) {
    return error instanceof SyntaxError ? apiJson({ error: "请求格式错误" }, 400) : apiError(error);
  }
}
