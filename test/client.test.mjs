// Unit tests for the JSON helpers in the built client module. No network, no Azure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf } from "../dist/client.js";

test("textOf keeps scalars and drops objects, arrays and null", () => {
  assert.equal(textOf("PowerState/running"), "PowerState/running");
  assert.equal(textOf(20260101), "20260101");
  assert.equal(textOf(false), "false");
  assert.equal(textOf(""), "");
  assert.equal(textOf(null), "");
  assert.equal(textOf(undefined), "");
  assert.equal(textOf({ code: "x" }), "");
  assert.equal(textOf(["a", "b"]), "");
});

import { isEdgeBlock, shouldRetry, retryDelayMs } from "../dist/client.js";

const EDGE_HTML = "<!DOCTYPE html><html><head><title>Microsoft</title></head><body><h2>The request is blocked.</h2><span>Ref A: 8BCC486D688A4804A9F65031AB427B8B</span></body></html>";

test("isEdgeBlock spots Azure's HTML block page and nothing else", () => {
  assert.equal(isEdgeBlock(403, EDGE_HTML), true);
  assert.equal(isEdgeBlock(403, '{"error":{"code":"AuthorizationFailed"}}'), false);
  assert.equal(isEdgeBlock(200, EDGE_HTML), false);
});

test("shouldRetry retries edge blocks and 429 for any method, gateway errors only when idempotent", () => {
  assert.equal(shouldRetry("POST", 403, EDGE_HTML), true);
  assert.equal(shouldRetry("DELETE", 429, ""), true);
  assert.equal(shouldRetry("GET", 503, ""), true);
  assert.equal(shouldRetry("POST", 503, ""), false);
  assert.equal(shouldRetry("GET", 403, '{"error":{"code":"AuthorizationFailed"}}'), false);
  assert.equal(shouldRetry("GET", 404, ""), false);
  assert.equal(shouldRetry("GET", undefined, ""), true);
  assert.equal(shouldRetry("POST", undefined, ""), false);
  // A caller can mark a PUT as not idempotent (Key Vault secret versions): lost answers are not repeated.
  assert.equal(shouldRetry("PUT", undefined, "", false), false);
  assert.equal(shouldRetry("PUT", 503, "", false), false);
  assert.equal(shouldRetry("PUT", 429, "", false), true);
  assert.equal(shouldRetry("PUT", 403, EDGE_HTML, false), true);
});

test("retryDelayMs honours Retry-After, caps it, and backs off with jitter", () => {
  assert.equal(retryDelayMs(1, "3"), 3000);
  assert.equal(retryDelayMs(1, "999"), 20000);
  assert.equal(retryDelayMs(1, null, () => 0), 500);
  assert.equal(retryDelayMs(3, null, () => 1), 4000);
  assert.ok(retryDelayMs(10, null, () => 1) <= 16000);
});
