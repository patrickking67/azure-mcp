// httpJson's retry loop against a stubbed fetch. The token comes from the same stub through the
// service-principal flow, so nothing reaches Azure or Entra.
import { test } from "node:test";
import assert from "node:assert/strict";

for (const k of Object.keys(process.env)) if (/^AZURE_|^AZ_PATH$|^IDENTITY_|^MSI_/.test(k)) delete process.env[k];
Object.assign(process.env, {
  AZURE_TENANT_ID: "00000000-0000-0000-0000-000000000000",
  AZURE_CLIENT_ID: "00000000-0000-0000-0000-000000000001",
  AZURE_CLIENT_SECRET: "test-secret-not-real",
  AZURE_HTTP_MAX_ATTEMPTS: "3",
});

const calls = [];
let script = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.includes("login.microsoftonline.com")) return new Response(JSON.stringify({ access_token: "t", expires_in: 3600, token_type: "Bearer" }), { status: 200 });
  calls.push({ url: u, method: init.method });
  const step = script.shift();
  if (step === "network") throw new TypeError("fetch failed");
  if (step === "body-reset") return { ok: true, status: 200, statusText: "OK", headers: new Headers(), text: () => Promise.reject(new TypeError("terminated")) };
  if (step === "503") return new Response("", { status: 503 });
  return new Response(JSON.stringify({ ok: 1 }), { status: 200 });
};

const { httpJson } = await import("../dist/client.js");
const url = new URL("https://management.azure.com/subscriptions?api-version=2022-12-01");

test("a connection reset while reading the body is retried like a network error", async () => {
  calls.length = 0;
  script = ["body-reset", "ok"];
  const r = await httpJson(url, "https://management.azure.com", "GET");
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 2);
});

test("a non-idempotent PUT is not repeated after an ambiguous failure", async () => {
  calls.length = 0;
  script = ["network", "ok"];
  await assert.rejects(httpJson(url, "https://vault.azure.net", "PUT", { value: "x" }, undefined, { idempotent: false }), /fetch failed/);
  assert.equal(calls.length, 1);
  calls.length = 0;
  script = ["503", "ok"];
  const r = await httpJson(url, "https://vault.azure.net", "PUT", { value: "x" }, undefined, { idempotent: false });
  assert.equal(r.status, 503);
  assert.equal(calls.length, 1);
});

test("an ordinary PUT is still retried after a gateway error", async () => {
  calls.length = 0;
  script = ["503", "ok"];
  const r = await httpJson(url, "https://management.azure.com", "PUT", {});
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
});
