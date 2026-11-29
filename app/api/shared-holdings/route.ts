import { requireActiveBook, scopeFromRequest } from "../../../lib/books";
import { getDatabase } from "../../../lib/database";
import { createHoldingsReader } from "../../../lib/shared-holdings";
import { apiError, apiJson, getOwner, verifyRequest } from "../../../lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const csv = process.env.LEDGER_HOLDINGS_CSV?.trim();
const readHoldings = csv ? createHoldingsReader(csv) : undefined;

export async function GET(request: Request) {
  try {
    verifyRequest(request);
    const owner = await getOwner();
    const database = await getDatabase();
    const scope = await scopeFromRequest(database, owner, request);
    await database.transaction((session) => requireActiveBook(session, scope));
    return apiJson(readHoldings && scope.book === owner.toLowerCase() ? await readHoldings() : { status: "disabled" });
  } catch (error) {
    return apiError(error);
  }
}
