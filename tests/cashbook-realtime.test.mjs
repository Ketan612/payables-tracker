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
  assert.ok(cashbook.includes('status==="SUBSCRIBED")scheduleCashbookRefresh()'));
  assert.ok(cashbook.includes('setInterval(()=>{if(document.visibilityState==="visible")entries()'));
  assert.ok(cashbook.includes('document.addEventListener("visibilitychange",handleCashbookVisibility)'));
  assert.ok(cashbook.includes('sb.removeChannel(channel)'));
  assert.ok(cashbook.includes('if(request!==entriesRequest)return'));
});
test("Cash Book realtime deployment invalidates browser and service-worker shell caches", () => {
  assert.ok(cashbookHtml.includes("cashbook.js?v=cashbook-realtime-20261203"));
  assert.ok(serviceWorker.includes("payables-shell-v16-token-button-match-links"));
  assert.ok(serviceWorker.includes("cashbook.js?v=cashbook-realtime-20261203"));
});
