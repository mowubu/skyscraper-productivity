import assert from "node:assert/strict";
import test from "node:test";
import worker from "../index.mjs";

const APP_ORIGIN = "https://mowubu.github.io";
const ACCESS_CODE = "test-access-code-that-is-long-enough";

function createEnvironment({ quotaAllowed = true, rateAllowed = true } = {}) {
  const state = { quotaCalls: 0 };
  const env = {
    SKYSCRAPER_ACCESS_CODE: ACCESS_CODE,
    GEMINI_API_KEY: "test-only-key",
    IP_LIMITER: { limit: async () => ({ success: rateAllowed }) },
    DAILY_QUOTA: {
      idFromName: () => "test-quota",
      get: () => ({
        fetch: async () => {
          state.quotaCalls += 1;
          return Response.json({ allowed: quotaAllowed });
        }
      })
    }
  };
  return { env, state };
}

function makeRequest(path, { method = "POST", accessCode = ACCESS_CODE, body, origin = APP_ORIGIN, json = true } = {}) {
  const headers = { Origin: origin };
  if (accessCode) headers.Authorization = `Bearer ${accessCode}`;
  if (json) headers["Content-Type"] = "application/json";
  return new Request(`https://worker.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

test("rejects untrusted origins and incorrect access codes before using Gemini", async (context) => {
  const { env } = createEnvironment();
  let providerCalls = 0;
  context.mock.method(globalThis, "fetch", async () => {
    providerCalls += 1;
    return Response.json({});
  });

  const wrongCode = await worker.fetch(makeRequest("/api/summarize", {
    accessCode: "incorrect",
    body: { text: "Source", style: "brief" }
  }), env);
  const wrongOrigin = await worker.fetch(makeRequest("/api/summarize", {
    origin: "https://example.invalid",
    body: { text: "Source", style: "brief" }
  }), env);

  assert.equal(wrongCode.status, 401);
  assert.equal(wrongOrigin.status, 403);
  assert.equal(providerCalls, 0);
});

test("validates the request and applies per-IP rate limits before quota use", async (context) => {
  const { env, state } = createEnvironment();
  context.mock.method(globalThis, "fetch", async () => Response.json({}));

  const badStyle = await worker.fetch(makeRequest("/api/summarize", {
    body: { text: "Source", style: "unsupported" }
  }), env);
  assert.equal(badStyle.status, 400);
  assert.equal(state.quotaCalls, 0);

  const { env: limitedEnv } = createEnvironment({ rateAllowed: false });
  const rateLimited = await worker.fetch(makeRequest("/api/summarize", {
    body: { text: "Source", style: "brief" }
  }), limitedEnv);
  assert.equal(rateLimited.status, 429);
});

test("forwards valid text to Gemini and returns only the summary", async (context) => {
  const { env } = createEnvironment();
  let providerRequest;
  context.mock.method(globalThis, "fetch", async (url, options) => {
    providerRequest = { url: String(url), options };
    return Response.json({
      candidates: [{ content: { parts: [{ text: "Synthetic summary." }] } }]
    });
  });

  const response = await worker.fetch(makeRequest("/api/summarize", {
    body: { text: "Synthetic source only.", style: "study" }
  }), env);
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(result, { summary: "Synthetic summary." });
  assert.match(providerRequest.url, /gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(new Headers(providerRequest.options.headers).get("x-goog-api-key"), "test-only-key");
  assert.match(providerRequest.options.body, /Synthetic source only/);
  assert.doesNotMatch(JSON.stringify(result), /test-only-key/);
});

test("fails closed when the global daily allowance is exhausted", async (context) => {
  const { env } = createEnvironment({ quotaAllowed: false });
  let providerCalls = 0;
  context.mock.method(globalThis, "fetch", async () => {
    providerCalls += 1;
    return Response.json({});
  });

  const response = await worker.fetch(makeRequest("/api/summarize", {
    body: { text: "Synthetic source only.", style: "brief" }
  }), env);

  assert.equal(response.status, 429);
  assert.equal(providerCalls, 0);
});
