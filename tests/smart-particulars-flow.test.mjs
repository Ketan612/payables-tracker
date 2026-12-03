import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const [edge, cashbook, cashbookHtml, captureHtml, captureJs, reviewHtml, reviewJs, dailyGuide, migration, atomicMigration, particularsMigration] = await Promise.all([
  read("../supabase/functions/sms-capture/index.ts"),
  read("../cashbook.js"),
  read("../cashbook.html"),
  read("../sms-capture.html"),
  read("../sms-capture.js"),
  read("../sms-review.html"),
  read("../sms-review.js"),
  read("../docs/iphone-daily-particulars-setup.md"),
  read("../supabase/migrations/20261127075144_cashbook_smart_particulars.sql"),
  read("../supabase/migrations/20261129000100_particulars_provenance.sql"),
  read("../supabase/migrations/20261128000100_particulars_learning_controls.sql"),
]);

test("capture response returns merchant suggestions and a stable inbox id", () => {
  assert.match(edge, /suggested_particulars:suggestedParticulars/);
  assert.match(edge, /inbox_id:inbox\.id/);
  assert.match(edge, /buildParticularSuggestions\(savedParticulars\)/);
});

test("manual particulars save is token-scoped, owner-scoped and protected against overwrites", () => {
  assert.match(edge, /\.eq\("token_hash",await sha\(bearer\)\)\.eq\("is_active",true\)/);
  assert.match(edge, /\.select\("id,user_id,description,particulars"\)\.eq\("id",movementId\)\.eq\("user_id",userId\)/);
  assert.match(edge, /Particulars are already saved\. Existing value was preserved\./);
  assert.match(edge, /db\.rpc\("save_cashbook_particulars"/);
  assert.match(edge, /p_user_id:userId,p_movement_id:movementId,p_particulars:particulars/);
});

test("manual review approval carries selected particulars into the ledger", () => {
  assert.match(captureJs, /particulars:String\(r\.user_particulars\|\|""\)\.trim\(\)\|\|null/);
});

test("Cash Book displays and edits particulars separately from the raw description", () => {
  assert.match(cashbook, /x\.particulars\|\|cleanParticular\(x\.description/);
  assert.match(cashbook, /particulars-merchant/);
  assert.match(cashbook, /editTxnParticulars/);
  assert.match(cashbook, /particulars:\$\("editTxnParticulars"\)\.value\.trim\(\)\|\|null/);
  assert.match(cashbookHtml, /id="editTxnParticulars"/);
  assert.match(cashbookHtml, /id="particulars"/);
});

test("iPhone guide uses a separate daily, immediate per-item review flow", () => {
  assert.match(dailyGuide, /Time of Day/);
  assert.match(dailyGuide, /pending-particulars/);
  assert.match(dailyGuide, /suggested_particulars/);
  assert.match(dailyGuide, /Skip for now/);
  assert.match(dailyGuide, /particulars-batch/);
  assert.match(dailyGuide, /No records to review/);
  assert.match(dailyGuide, /Each successful item is saved before the next item is processed/);
  assert.doesNotMatch(dailyGuide, /BatchItems/);
});

test("merchant memory has RLS and authenticated Data API grants", () => {
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /using \(\(select auth\.uid\(\)\) = user_id\)/i);
  assert.match(migration, /grant select, insert, update, delete on public\.cashbook_merchant_particulars to authenticated/i);
  assert.match(migration, /grant all on public\.cashbook_merchant_particulars to service_role/i);
});

test("daily pending queue reads only the user's Cash Book rows with blank particulars", () => {
  assert.match(edge, /if\(path==="pending-particulars"\)/);
  assert.match(edge, /from\("cash_movements"\)/);
  assert.match(edge, /\.eq\("user_id",userId\)\.or\("particulars\.is\.null,particulars\.eq\."\)/);
  assert.match(edge, /suggested_particulars:buildParticularSuggestions/);
  assert.match(edge, /auto_assigned:autoAssigned,confidence/);
  assert.doesNotMatch(edge, /\.is\("user_particulars",null\)/);
});

test("batch endpoint validates bounded input and retains inbox IDs while saving by movement ID", () => {
  assert.match(edge, /if\(path==="particulars-batch"\)/);
  assert.ok(edge.includes("items.length>100"));
  assert.ok(edge.includes("saveParticulars(String(item?.movement_id||\"\").trim()"));
  assert.ok(edge.includes("results.push({inbox_id:inboxId,...saved})"));
  assert.ok(edge.includes("succeeded,failed:results.length-succeeded,results"));
});

test("Cash Book and linked posted SMS particulars are updated atomically without overwrite", () => {
  assert.match(edge, /db\.rpc\("save_cashbook_particulars"/);
  assert.match(atomicMigration, /for update/i);
  assert.match(atomicMigration, /nullif\(btrim\(v_current\), ''\) is not null/i);
  assert.match(atomicMigration, /update public\.cash_movements/i);
  assert.match(atomicMigration, /update public\.sms_capture_inbox/i);
  assert.match(atomicMigration, /status = 'posted'/i);
  assert.match(atomicMigration, /nullif\(btrim\(user_particulars\), ''\) is null/i);
});

test("SMS Admin is setup-only and Cash Book links to both SMS destinations", () => {
  assert.doesNotMatch(captureHtml, /iphone-sms-capture-setup|iphone-daily-particulars-setup/);
  assert.doesNotMatch(captureHtml, /id="inbox"|id="clearReviewInbox"/);
  assert.match(captureHtml, /id="generateToken"/);
  assert.match(captureHtml, /id="generateToken" class="setup-link token-action-button"/);
  assert.match(captureHtml, /id="copyToken" class="setup-link token-action-button"/);
  assert.doesNotMatch(captureHtml, /class="step-token-panel"/);
  assert.match(captureHtml, /id="accountCreateForm"/);
  assert.match(captureHtml, /id="newAccountIdentifier"/);
  assert.match(captureHtml, /Create account \+ mapping/);
  assert.match(captureHtml, /id="accountManagerList"/);
  const setupStepsAt = captureHtml.indexOf('id="firstTimeSetup"');
  const manageTokensAt = captureHtml.indexOf('>Manage tokens<');
  const generateTokenAt = captureHtml.indexOf('id="generateToken"');
  const saveFileStepAt = captureHtml.indexOf('Add Save File Shortcut');
  assert.ok(generateTokenAt > setupStepsAt && generateTokenAt < saveFileStepAt, "token generation must be in setup Step 1 before the Save File shortcut");
  assert.ok(manageTokensAt > setupStepsAt && manageTokensAt > saveFileStepAt, "token management must remain after the numbered setup steps");
  assert.match(captureJs, /data-edit-map/);
  assert.match(captureJs, /data-save-map/);
  assert.match(captureJs, /archive-icon-button/);
  assert.match(captureJs, /mapping-account-name/);
  assert.match(captureHtml, /id="generateToken"/);
  assert.match(cashbookHtml, /href="sms-capture\.html"/);
  assert.match(cashbookHtml, /href="sms-review\.html"/);
});

test("SMS account manager creates account and mapping atomically and archives reversibly", async () => {
  const accountManagerMigration = await read("../supabase/migrations/20261203193000_create_bank_account_with_sms_mapping.sql");
  assert.match(accountManagerMigration, /security invoker/i);
  assert.match(accountManagerMigration, /insert into public\.bank_accounts/i);
  assert.match(accountManagerMigration, /insert into public\.sms_capture_account_rules/i);
  assert.match(captureJs, /create_bank_account_with_sms_mapping/);
  assert.match(captureJs, /data-archive-account/);
  assert.match(captureJs, /data-unarchive-account/);
  assert.match(captureJs, /is_active:!arch/);
  assert.match(edge, /accountMappingAmbiguous=true;matchedBy="archived_account"/);
  assert.match(edge, /eq\("is_active",true\)/);
});

test("SMS Review owns the pending-message workflow and keeps posting safeguards", () => {
  assert.match(reviewHtml, /id="inbox"/);
  assert.match(reviewHtml, /id="clearReviewInbox"/);
  assert.match(reviewJs, /async function approve/);
  assert.match(reviewJs, /async function reject/);
  assert.match(reviewJs, /^async function loadInbox\(/m);
  assert.doesNotMatch(reviewJs, /if\s*\([^)]*clearReviewInbox[^)]*\)\s*async function/);
  assert.match(reviewJs, /Posting outcome is uncertain/);
  assert.match(reviewJs, /Do not retry/);
});

const [particularsManager, particularsManagerJs, cashbookManagerHtml] = await Promise.all([
  read("../particulars-manager.html"),
  read("../particulars-manager.js"),
  read("../cashbook.html"),
]);

test("particulars manager supports editing, disabling and deleting merchant defaults", () => {
  assert.match(cashbookManagerHtml, /href="particulars-manager\.html"/);
  assert.match(particularsManager, /Merchant defaults/);
  assert.match(particularsManagerJs, /async function toggle/);
  assert.match(particularsManagerJs, /async function remove/);
  assert.match(particularsManagerJs, /function edit/);
});

test("reviewed transactions remain editable and explicit edits can be learned", () => {
  assert.match(cashbookManagerHtml, /id="editTxnParticulars"/);
  assert.match(cashbookManagerHtml, /id="learnTxnParticulars"/);
  assert.match(cashbook, /particulars_source:"manual"/);
  assert.match(cashbook, /particulars_reviewed_at:new Date\(\)\.toISOString\(\)/);
});

test("automatic assignment uses confirmed history, repeated high confidence and automatic provenance", () => {
  assert.match(edge, /confirmed_count/);
  assert.match(edge, /Number\(best\.confirmed_count\)>=2/);
  assert.match(edge, /confidence>=0\.8/);
  assert.match(edge, /p_source:"automatic",p_confidence:confidence/);
  assert.match(edge, /\.or\("particulars\.is\.null,particulars\.eq\."\)/);
  assert.doesNotMatch(edge, /p_source:"manual"/);
});

test("particulars provenance and merchant-manager controls are protected by constraints", () => {
  assert.match(particularsMigration, /particulars_source/);
  assert.match(particularsMigration, /particulars_confidence/);
  assert.match(particularsMigration, /is_active/);
  assert.match(particularsMigration, /confirmed_count/);
  assert.match(atomicMigration, /p_source text default 'manual'/);
  assert.match(atomicMigration, /p_confidence numeric default null/);
  assert.match(atomicMigration, /particulars_source = p_source/);
  assert.match(atomicMigration, /particulars_confidence = p_confidence/);
});


test("Cash Book subscribes to owner-scoped ledger changes and revalidates on reconnect/visibility", () => {
  assert.match(cashbook, /table:"cash_movements",filter/);
  assert.match(cashbook, /table:"cashbook_opening_balances",filter/);
  assert.ok(cashbook.includes('const filter="user_id=eq."+u.id'));
  assert.match(cashbook, /\.subscribe\(status=>\{if\(status==="SUBSCRIBED"\)scheduleCashbookRefresh\(\)/);
  assert.match(cashbook, /setInterval\(\(\)=>\{if\(document\.visibilityState==="visible"\)entries\(\)/);
  assert.match(cashbook, /document\.addEventListener\("visibilitychange",handleCashbookVisibility\)/);
  assert.match(cashbook, /sb\.removeChannel\(channel\)/);
  assert.match(cashbook, /if\(request!==entriesRequest\)return/);
});
