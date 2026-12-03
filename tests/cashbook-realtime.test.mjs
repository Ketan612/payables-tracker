import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const [cashbook, cashbookHtml, serviceWorker] = await Promise.all([
  readFile(new URL("../cashbook.js", import.meta.url), "utf8"),
  readFile(new URL("../cashbook.html", import.meta.url), "utf8"),
  readFile(new URL("../sw.js", import.meta.url), "utf8")
]);
test("Cash Book live updates are user-scoped, reconnect-safe, and cleaned up", () => {
  assert.match(cashbook, /table:"cash_movements",filter/);
  assert.match(cashbook, /table:"cashbook_opening_balances",filter/);
  assert.ok(cashbook.includes('const filter="user_id=eq."+u.id'));
  assert.match(cashbook, /status==="SUBSCRIBED"\\)scheduleCashbookRefresh\\(\\)/);
  assert.match(cashbook, /setInterval\\(\\(\\)=>\\{if\\(document\\.visibilityState==="visible"\\)entries\\(\\)/);
  assert.match(cashbook, /document\\.addEventListener\\("visibilitychange",handleCashbookVisibility\\)/);
  assert.match(cashbook, /sb\\.removeChannel\\(channel\\)/);
  assert.match(cashbook, /if\\(request!==entriesRequest\\)return/);
});
test("Cash Book realtime deployment invalidates browser and service-worker shell caches", () => {
  assert.match(cashbookHtml, /cashbook\\.js\\?v=cashbook-realtime-20261203/);
  assert.match(serviceWorker, /payables-shell-v11-cashbook-realtime/);
  assert.match(serviceWorker, /cashbook\\.js\\?v=cashbook-realtime-20261203/);
});
