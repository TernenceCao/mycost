import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyRequest } from "./session";

const remoteHost = "mac.example-tailnet.ts.net";
const remoteOrigin = `https://${remoteHost}`;
const ownerLogin = "owner@example.com";
const localHost = "127.0.0.1:3000";

function request(host: string, forwarded: Record<string, string> = {}) {
  return new Request(`http://${localHost}/api/ledger`, { headers: { host, ...forwarded } });
}

function denied(run: () => unknown) {
  assert.throws(run, { status: 403 });
}

const remoteHeaders = {
  "x-forwarded-host": remoteHost,
  "x-forwarded-proto": "https",
  "x-forwarded-for": "100.100.100.20",
  "tailscale-user-login": ownerLogin,
};

test("私有地址启用前仅接受本机访问，启用后校验 HTTPS、设备身份和写入来源", () => {
  process.env.LEDGER_MODE = "local";
  delete process.env.LEDGER_TAILSCALE_ORIGIN;
  delete process.env.LEDGER_TAILSCALE_LOGIN;

  assert.equal(verifyRequest(request(localHost, { origin: `http://${localHost}` }), true), "local");
  denied(() => verifyRequest(request(localHost, { origin: "https://other.example.com" }), true));
  denied(() => verifyRequest(request(remoteHost, remoteHeaders)));

  process.env.LEDGER_TAILSCALE_ORIGIN = remoteOrigin;
  process.env.LEDGER_TAILSCALE_LOGIN = ownerLogin;
  assert.equal(verifyRequest(request(remoteHost, remoteHeaders)), "tailscale");
  assert.equal(verifyRequest(request(remoteHost, { ...remoteHeaders, origin: remoteOrigin }), true), "tailscale");
  assert.equal(verifyRequest(request(localHost)), "local");

  denied(() => verifyRequest(request(remoteHost, { ...remoteHeaders, "tailscale-user-login": "" })));
  denied(() => verifyRequest(request(remoteHost, { ...remoteHeaders, "tailscale-user-login": "other@example.com" })));
  denied(() => verifyRequest(request(remoteHost, { ...remoteHeaders, "x-forwarded-proto": "http" })));
  denied(() => verifyRequest(request(remoteHost, { ...remoteHeaders, "x-forwarded-host": "other.ts.net" })));
  denied(() => verifyRequest(request(remoteHost, { ...remoteHeaders, "tailscale-funnel-request": "?1" })));
  denied(() => verifyRequest(request(remoteHost, { ...remoteHeaders, origin: "https://other.example.com" }), true));
  denied(() => verifyRequest(request(remoteHost, remoteHeaders), true));
  denied(() => verifyRequest(request(localHost, { "x-forwarded-host": localHost, "x-forwarded-proto": "https" })));
  denied(() => verifyRequest(request(localHost, { "x-forwarded-host": localHost, "x-forwarded-for": "100.100.100.20" })));
});
