import { z } from "zod";
import { LedgerError } from "../../../lib/ledger";
import { apiError, apiJson, cloudAuth, getOwner, isAllowed, isCloud, verifyRequest } from "../../../lib/session";

export const dynamic = "force-dynamic";

const login = z.object({ email: z.email(), password: z.string().min(1).max(256) });

export async function GET(request: Request) {
  try {
    const access = verifyRequest(request);
    await getOwner();
    return apiJson({ authenticated: true, cloud: access === "cloud", privateAccess: access === "tailscale" });
  } catch (error) {
    if (error instanceof LedgerError && error.status === 401) return apiJson({ authenticated: false, cloud: true });
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    verifyRequest(request, true);
    if (!isCloud()) throw new LedgerError("本地模式无需登录");
    const data = await request.json();
    const auth = await cloudAuth();
    if (data?.action === "logout") {
      const { error } = await auth.auth.signOut({ scope: "local" });
      if (error) throw error;
      return apiJson({ authenticated: false, cloud: true });
    }
    const input = login.safeParse(data);
    if (!input.success || !isAllowed(input.data.email)) throw new LedgerError("邮箱或密码有误", 401);
    const { error } = await auth.auth.signInWithPassword(input.data);
    if (error) throw new LedgerError("邮箱或密码有误", 401);
    return apiJson({ authenticated: true, cloud: true });
  } catch (error) {
    return error instanceof SyntaxError ? apiJson({ error: "请求格式错误" }, 400) : apiError(error);
  }
}
