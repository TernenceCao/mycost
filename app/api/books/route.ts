import { bookCommandSchema, changeBook, listBooks } from "../../../lib/books";
import { getDatabase } from "../../../lib/database";
import { LedgerError } from "../../../lib/ledger-error";
import { apiError, apiJson, getOwner, verifyRequest } from "../../../lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    verifyRequest(request);
    const owner = await getOwner();
    return apiJson(await listBooks(await getDatabase(), owner));
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    verifyRequest(request, true);
    const owner = await getOwner();
    const raw = await request.text();
    if (raw.length > 4_000) throw new LedgerError("请求过大", 413);
    const parsed = bookCommandSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new LedgerError(issue.path[0] === "name" ? "请输入 1 至 40 字的账本名称" : "账本操作无效");
    }
    return apiJson(await changeBook(await getDatabase(), owner, parsed.data));
  } catch (error) {
    return error instanceof SyntaxError ? apiJson({ error: "请求格式错误" }, 400) : apiError(error);
  }
}
