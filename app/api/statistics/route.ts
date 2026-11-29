import { z } from "zod";
import { scopeFromRequest } from "../../../lib/books";
import { getDatabase } from "../../../lib/database";
import { getAssetTrend, LedgerError } from "../../../lib/ledger";
import { date, today } from "../../../lib/model";
import { apiError, apiJson, getOwner, verifyRequest } from "../../../lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query = z.object({
  dates: z.array(date).min(1).max(300),
  currency: z.enum(["CNY", "HKD", "USD"]),
  accountId: z.uuid().optional(),
});

export async function GET(request: Request) {
  try {
    verifyRequest(request);
    const owner = await getOwner();
    const params = new URL(request.url).searchParams;
    const parsed = query.safeParse({
      dates: (params.get("dates") ?? "").split(","),
      currency: params.get("currency"),
      accountId: params.get("account") ?? undefined,
    });
    if (!parsed.success || parsed.data.dates.some((day) => day > today())) {
      throw new LedgerError("统计范围、币种或账户无效");
    }
    const { dates, currency, accountId } = parsed.data;
    const database = await getDatabase();
    const scope = await scopeFromRequest(database, owner, request);
    const points = await getAssetTrend(database, scope, [...new Set(dates)].sort(), currency, accountId);
    return apiJson({ points });
  } catch (error) {
    return apiError(error);
  }
}
