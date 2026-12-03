import test from "node:test";
import assert from "node:assert/strict";
import { extractSmsWithAI } from "../supabase/functions/sms-capture/ai-extractor.js";
import { parseSms, canPostSmsTransaction } from "../supabase/functions/sms-capture/sms-parser.js";

const env = { get: (key) => key === "GEMINI_API_KEY" ? "test-key" : key === "GEMINI_SMS_MODEL" ? "gemini-3.5-flash-lite" : undefined };
const payload = (data) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }] });
const sample = {
  transaction_type: "debit", amount: 9140, currency: "INR", transaction_date: "2026-11-21",
  counterparty: "CHETAN RAVINDRA", merchant: "CHETAN RAVINDRA", purpose: null, account_identifier: "157",
  payment_method: "UPI", reference_number: "750372998883", confidence: 0.99,
  direction_evidence: "Acct XX157 debited"
};
const deterministic = { amount: 9140, direction: "out", date: "2026-11-21", account_identifier: "157", reference_number: "750372998883", description: "CHETAN RAVINDRA" };

test("Gemini extraction normalizes counterparty and confirms account-level debit", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /generativelanguage\.googleapis\.com/);
    assert.equal(new Headers(init.headers).get("x-goog-api-key"), "test-key");
    const request = JSON.parse(init.body);
    assert.equal(request.generationConfig.responseMimeType, "application/json");
    return new Response(JSON.stringify(payload(sample)), { status: 200 });
  };
  try {
    const result = await extractSmsWithAI("masked SMS", deterministic, env);
    assert.equal(result.error, null, result.error || "Gemini extraction failed");
    assert.equal(result.result.direction, "out");
    assert.equal(result.result.direction_confirmed, true);
    assert.equal(result.result.merchant, "CHETAN RAVINDRA");
    assert.equal(result.result.direction_conflict, false);
  } finally { globalThis.fetch = originalFetch; }
});

test("Gemini direction disagreement is flagged and cannot confirm the transaction", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(payload({ ...sample, transaction_type: "credit" })), { status: 200 });
  try {
    const result = await extractSmsWithAI("masked SMS", deterministic, env);
    assert.equal(result.result.direction_conflict, true);
    assert.equal(result.result.direction_confirmed, false);
  } finally { globalThis.fetch = originalFetch; }
});

test("Gemini quota errors preserve provider detail and retry-after", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "Quota exceeded" } }), { status: 429, headers: { "Retry-After": "30" } });
  try {
    const result = await extractSmsWithAI("masked SMS", deterministic, env);
    assert.equal(result.result, null);
    assert.match(result.error, /HTTP 429: Quota exceeded/);
    assert.match(result.error, /Retry-After: 30/);
  } finally { globalThis.fetch = originalFetch; }
});

test("Gemini timeout/provider failure returns a safe failure result", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("unavailable", { status: 503 });
  try {
    const result = await extractSmsWithAI("masked SMS", deterministic, env);
    assert.equal(result.result, null);
    assert.match(result.error, /HTTP 503/);
  } finally { globalThis.fetch = originalFetch; }
});

test("Gemini key is required and no provider call is made when absent", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Should not call provider"); };
  try {
    const result = await extractSmsWithAI("masked SMS", deterministic, { get: () => undefined });
    assert.equal(result.enabled, false);
    assert.match(result.error, /not configured/);
  } finally { globalThis.fetch = originalFetch; }
});


test("Gemini extracts transfer purpose separately from counterparty", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    assert.match(request.contents[0].parts[0].text, /purpose/);
    return new Response(JSON.stringify(payload({ ...sample, counterparty: "Ketan", merchant: "Ketan", purpose: "Monthly Expense" })), { status: 200 });
  };
  try {
    const result = await extractSmsWithAI("A/c XX3142 debited Rs 780 trf to Ketan - Monthly Expense", deterministic, env);
    assert.equal(result.result.counterparty, "Ketan");
    assert.equal(result.result.merchant, "Ketan");
    assert.equal(result.result.purpose, "Monthly Expense");
  } finally { globalThis.fetch = originalFetch; }
});


test("Gemini outage uses complete deterministic SBI extraction and keeps incomplete SMS in review", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("temporarily unavailable", { status: 503 });
  const message = "Dear Customer, A/C X0000 debited by Rs. 1,275.50 on 03-Dec-2026 trf to Flipkart Online Shopping Refno 638291745036. If not done by you, call SBI customer care.";
  try {
    const parsed = parseSms(message);
    const aiRun = await extractSmsWithAI(message, parsed, env);
    assert.equal(aiRun.enabled, true);
    assert.equal(aiRun.result, null);
    assert.match(aiRun.error, /HTTP 503/);
    assert.equal(parsed.amount, 1275.5);
    assert.equal(parsed.direction, "out");
    assert.equal(parsed.date, "2026-12-03");
    assert.equal(parsed.account_identifier, "0000");
    assert.equal(parsed.reference_number, "638291745036");
    assert.equal(parsed.description, "Flipkart Online Shopping");
    assert.equal(canPostSmsTransaction(parsed, { accountId: "mapped-account", aiResult: aiRun.result }), true);

    const incomplete = parseSms("Dear Customer, A/C X0000 debited by Rs. 1,275.50 trf to Flipkart Online Shopping Refno 638291745037.");
    assert.equal(canPostSmsTransaction(incomplete, { accountId: "mapped-account", aiResult: aiRun.result }), false);
    assert.equal(canPostSmsTransaction(parsed, { accountId: null, aiResult: aiRun.result }), false);
    assert.equal(canPostSmsTransaction(parsed, { accountId: "mapped-account", possibleDuplicate: true, aiResult: aiRun.result }), false);
  } finally { globalThis.fetch = originalFetch; }
});

test("AI direction disagreement still blocks posting even when deterministic fields are complete", () => {
  const parsed = parseSms("A/C X0000 debited by Rs. 1,275.50 on 03-Dec-2026 trf to Flipkart Online Shopping Refno 638291745038.");
  assert.equal(canPostSmsTransaction(parsed, {
    accountId: "mapped-account",
    aiResult: { direction_confirmed: false }
  }), false);
});
