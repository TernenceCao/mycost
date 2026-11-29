import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { LedgerError } from "./ledger";

const localOwner = "00000000-0000-4000-8000-000000000001";
const loopbackHost = /^(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$/i;
const loopbackAddress = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/i;

export function isCloud() {
  return process.env.LEDGER_MODE === "cloud";
}

function cloudSettings() {
  const { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: key, APP_ORIGIN: origin, LEDGER_OWNER_EMAIL: email } = process.env;
  if (!url || !key || !origin || !email) throw new Error("云端模式缺少认证配置");
  const parsed = new URL(origin);
  if (parsed.protocol !== "https:" || parsed.origin !== origin) throw new Error("APP_ORIGIN 必须为 HTTPS origin");
  return { url, key, origin, email: email.trim().toLowerCase() };
}

export function verifyRequest(request: Request, write = false) {
  const origin = request.headers.get("origin");
  if (isCloud()) {
    if (write && origin !== cloudSettings().origin) {
      throw new LedgerError("请从账本的正式地址提交", 403);
    }
    return "cloud";
  }
  const host = request.headers.get("host")?.toLowerCase() ?? "";
  const forwardedHost = request.headers.get("x-forwarded-host")?.toLowerCase();
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (request.headers.has("tailscale-funnel-request")) throw new LedgerError("账本仅接受私有访问", 403);
  if (loopbackHost.test(host) && (!forwardedHost || loopbackHost.test(forwardedHost)) &&
      (!forwardedProto || forwardedProto === "http") && (!forwardedFor || loopbackAddress.test(forwardedFor)) &&
      !request.headers.has("tailscale-user-login") && !request.headers.has("tailscale-headers-info")) {
    if (write && origin !== `http://${host}`) throw new LedgerError("请从本机账本页面提交", 403);
    return "local";
  }

  const configuredOrigin = process.env.LEDGER_TAILSCALE_ORIGIN?.trim();
  const ownerLogin = process.env.LEDGER_TAILSCALE_LOGIN?.trim().toLowerCase();
  const remote = configuredOrigin && URL.canParse(configuredOrigin) ? new URL(configuredOrigin) : null;
  if (!ownerLogin || !remote || remote.origin !== configuredOrigin || remote.protocol !== "https:" ||
      !remote.hostname.endsWith(".ts.net") || host !== remote.host || forwardedHost !== remote.host ||
      forwardedProto !== "https") {
    throw new LedgerError("请从本机或已配置的 Tailscale 地址打开账本", 403);
  }
  // The ledger listens on loopback. Tailscale Serve strips client-supplied identity headers before setting its own.
  const login = request.headers.get("tailscale-user-login")?.trim().toLowerCase();
  if (login !== ownerLogin) throw new LedgerError("请使用账本所有者的 Tailscale 账号连接", 403);
  if (write && origin !== remote.origin) throw new LedgerError("请从账本的私有地址提交", 403);
  return "tailscale";
}

export async function cloudAuth() {
  const { url, key } = cloudSettings();
  const jar = await cookies();
  return createServerClient(url, key, {
    cookieOptions: { httpOnly: true, secure: true, sameSite: "lax", path: "/" },
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (updates) => {
        for (const { name, value, options } of updates) {
          jar.set(name, value, { ...options, httpOnly: true, secure: true, sameSite: "lax" });
        }
      },
    },
  });
}

export function isAllowed(email: string | undefined) {
  return email?.trim().toLowerCase() === cloudSettings().email;
}

export async function getOwner() {
  if (!isCloud()) return localOwner;
  const auth = await cloudAuth();
  const { data, error } = await auth.auth.getClaims();
  if (error || !data?.claims.sub || !isAllowed(data.claims.email)) {
    throw new LedgerError("请登录账本", 401);
  }
  return data.claims.sub;
}

export function apiJson(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store, private" } });
}

export function apiError(error: unknown) {
  if (error instanceof LedgerError) return apiJson({ error: error.message }, error.status);
  // SQL and authentication errors may contain sensitive metadata.
  console.error("Ledger request failed", error instanceof Error ? error.name : "unknown");
  return apiJson({ error: "请求未完成，请稍后重试" }, 500);
}
