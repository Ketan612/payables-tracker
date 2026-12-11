import test from "node:test";
import assert from "node:assert/strict";
import { parseSms, normalizeMerchantKey, isMerchantCandidate, buildParticularSuggestions, combineMerchantPurpose, hasCompleteDeterministicTransaction, accountIdentifiersMatch } from "../supabase/functions/sms-capture/sms-parser.js";

test("ICICI account debit stays a debit when the beneficiary is described as credited", () => {
  const parsed = parseSms("ICICI Bank Acct XX157 debited for Rs 9140.00 on 21-Nov-26; CHETAN RAVINDRA credited. UPI:750372998883. Call 18002662 for dispute. SMS BLOCK 157 to 9215676766");
  assert.equal(parsed.amount, 9140);
  assert.equal(parsed.direction, "out");
  assert.equal(parsed.date, "2026-11-21");
  assert.equal(parsed.account_identifier, "157");
  assert.equal(parsed.reference_number, "750372998883");
  assert.equal(parsed.description, "CHETAN RAVINDRA");
  assert.equal(parsed.reason, null);
});

test("account credit stays a credit when the counterparty is described as debited", () => {
  const parsed = parseSms("ICICI Bank Acct XX157 credited for Rs 1250.00 on 21-Nov-26; RAHUL SHARMA debited. UPI:750372998884.");
  assert.equal(parsed.direction, "in");
  assert.equal(parsed.amount, 1250);
  assert.equal(parsed.date, "2026-11-21");
  assert.equal(parsed.description, "RAHUL SHARMA");
});

test("ordinary debit and credit alerts retain their existing direction", () => {
  assert.equal(parseSms("A/c XX3142 debited by Rs.78 on 17 Nov 2026 to Raj Market Ref 632163009448").direction, "out");
  assert.equal(parseSms("Your A/c XX3142 credited with INR 500 on 17 Nov 2026").direction, "in");
});

test("messages containing both debit and credit words without account context remain in review", () => {
  const parsed = parseSms("Transfer debited from one account and credited to another for Rs 500 on 21-Nov-26");
  assert.equal(parsed.direction, null);
  assert.equal(parsed.reason, "Could not determine debit/credit");
});

test("missing transaction date is never guessed", () => {
  const parsed = parseSms("ICICI Bank Acct XX157 debited for Rs 9140.00; CHETAN RAVINDRA credited. UPI:750372998883");
  assert.equal(parsed.direction, "out");
  assert.equal(parsed.date, null);
  assert.equal(parsed.reason, "Transaction date not found; manual review required");
});

test("invalid calendar dates are rejected instead of rolled into another month", () => {
  for (const message of [
    "A/c XX3142 debited Rs 50 on 31-Feb-2026",
    "A/c XX3142 debited Rs 50 on 31/04/2026",
    "A/c XX3142 debited Rs 50 on 29-Feb-2025"
  ]) {
    const parsed = parseSms(message);
    assert.equal(parsed.date, null, message);
    assert.equal(parsed.reason, "Transaction date not found; manual review required", message);
  }
});

test("valid leap-day dates are retained", () => {
  const parsed = parseSms("A/c XX3142 debited Rs 50 on 29-Feb-2024");
  assert.equal(parsed.date, "2024-02-29");
  assert.equal(parsed.reason, null);
});


test("merchant keys normalize case and punctuation for repeat visits", () => {
  assert.equal(normalizeMerchantKey("Raj Market"), "raj market");
  assert.equal(normalizeMerchantKey(" RAJ-MARKET "), "raj market");
  assert.equal(normalizeMerchantKey("Lalit Medical"), "lalit medical");
});

test("merchant candidate detection rejects full bank alerts but accepts names", () => {
  assert.equal(isMerchantCandidate("Raj Market"), true);
  assert.equal(isMerchantCandidate("CHETAN RAVINDRA"), true);
  assert.equal(isMerchantCandidate("A/c XX157 debited for Rs 450 UPI 123456789"), false);
});

test("merchant suggestions retain multiple purchase types and include a safe fallback", () => {
  const suggestions = buildParticularSuggestions(["Groceries", "Dairy Products"]);
  assert.ok(suggestions.indexOf("Groceries") < suggestions.indexOf("Dairy Products"));
  assert.ok(suggestions.includes("Vegetables"));
  assert.equal(suggestions.filter(x => x === "Groceries").length, 1);
  assert.equal(suggestions.at(-2), "Other");
  assert.equal(suggestions.at(-1), "Skip for now");
});

test("new merchants receive common purchase descriptions", () => {
  const suggestions = buildParticularSuggestions([]);
  assert.ok(suggestions.includes("Groceries"));
  assert.ok(suggestions.includes("Dairy Products"));
  assert.ok(suggestions.includes("Medical Supplies"));
});

test("unrecognized SMS never falls back to exposing the complete message as merchant", () => {
  const parsed = parseSms("Your account has been debited Rs 25.00. Call 18002662 for help. SMS BLOCK 157 to 9215676766");
  assert.equal(parsed.description, "Unknown merchant");
  assert.equal(isMerchantCandidate(parsed.description), false);
});


test("transfer narration preserves counterparty and purpose instead of truncating to the name", () => {
  const parsed = parseSms("A/c XX3142 debited by Rs 780 on 03-Dec-2026 trf to Ketan - Monthly Expense Ref 633584495527");
  assert.equal(parsed.description, "Ketan - Monthly Expense");
  assert.equal(combineMerchantPurpose("Ketan", null, parsed.description), "Ketan - Monthly Expense");
  assert.equal(combineMerchantPurpose("Ketan", "Monthly Expense", "Ketan"), "Ketan - Monthly Expense");
  assert.equal(combineMerchantPurpose("Ketan", "Monthly Expense", "Ketan - Monthly Expense"), "Ketan - Monthly Expense");
});

test("merchant-purpose merge rejects bank boilerplate and does not invent a purpose", () => {
  assert.equal(combineMerchantPurpose("Ketan", "UPI reference 123456789", "Ketan"), "Ketan");
  assert.equal(combineMerchantPurpose("Unknown merchant", "Monthly Expense", "Unknown merchant"), "Unknown merchant");
});


test("numeric dates use Indian day-first order", () => {
  assert.equal(parseSms("A/c X0000 debited by Rs 4083.80 on 03-12-2026 trf to Amazon Pay Refno 837261940582").date, "2026-12-03");
  assert.equal(parseSms("A/c X0000 debited by Rs 4083.80 on 03/12/2026 trf to Amazon Pay Refno 837261940583").date, "2026-12-03");
  assert.equal(parseSms("A/c X0000 debited by Rs 4083.80 on 17-11-2026 trf to Amazon Pay Refno 837261940584").date, "2026-11-17");
});

test("deterministic parser extracts posting-critical SBI test fields without AI", () => {
  const parsed = parseSms("Dear Customer, A/C X0000 debited by Rs. 4,083.80 on 03-12-2026 trf to Amazon Pay Refno 837261940582.");
  assert.equal(parsed.amount, 4083.80);
  assert.equal(parsed.direction, "out");
  assert.equal(parsed.date, "2026-12-03");
  assert.equal(parsed.account_identifier, "0000");
  assert.equal(parsed.reference_number, "837261940582");
  assert.equal(parsed.description, "Amazon Pay");
  assert.equal(parsed.reason, null);
  assert.equal(hasCompleteDeterministicTransaction(parsed), true);
});

test("incomplete deterministic data is not eligible for AI-outage fallback", () => {
  const parsed = parseSms("A/c X0000 debited Rs 50");
  assert.equal(hasCompleteDeterministicTransaction(parsed), false);
});


test("incoming transfer from counterparty is parsed deterministically during AI fallback", () => {
  const parsed = parseSms("A/C X3142 credited by 5.00 on date 03Dec26 trf from Arihant Vinod Bokadiya Refno 670326413492");
  assert.equal(parsed.amount, 5);
  assert.equal(parsed.direction, "in");
  assert.equal(parsed.date, "2026-12-03");
  assert.equal(parsed.account_identifier, "3142");
  assert.equal(parsed.reference_number, "670326413492");
  assert.equal(parsed.description, "Arihant Vinod Bokadiya");
  assert.equal(parsed.reason, null);
  assert.equal(hasCompleteDeterministicTransaction(parsed), true);
});

test("incoming transfer supports transfer from and received from narration", () => {
  const transfer = parseSms("A/c XX3142 credited with INR 1250 on 03-Dec-2026 transfer from Arihant Vinod Bokadiya UTR 123456789012");
  assert.equal(transfer.description, "Arihant Vinod Bokadiya");
  assert.equal(transfer.direction, "in");
  const received = parseSms("Your A/c XX3142 credited with Rs 250 on 03-Dec-2026 received from RAHUL SHARMA Ref 123456789013");
  assert.equal(received.description, "RAHUL SHARMA");
  assert.equal(received.direction, "in");
});

test("incoming UPI and IMPS narrations retain the sender name", () => {
  const upi = parseSms("A/c XX3142 credited with Rs 500 on 03-Dec-2026 UPI from Priya Sharma UPI Ref 123456789014");
  assert.equal(upi.description, "Priya Sharma");
  const imps = parseSms("A/c XX3142 credited with Rs 700 on 03-Dec-2026 IMPS from ACME SERVICES Refno 123456789015");
  assert.equal(imps.description, "ACME SERVICES");
});

test("outgoing transfer and payment narration still retains the payee", () => {
  const transfer = parseSms("A/c XX3142 debited by Rs 900 on 03-Dec-2026 transferred to Arihant Vinod Bokadiya Refno 123456789016");
  assert.equal(transfer.description, "Arihant Vinod Bokadiya");
  assert.equal(transfer.direction, "out");
  const payment = parseSms("A/c XX3142 debited by Rs 125 on 03-Dec-2026 paid to Raj Medical Store UTR 123456789017");
  assert.equal(payment.description, "Raj Medical Store");
});

test("counterparty extraction stops before bank reference and security boilerplate", () => {
  const parsed = parseSms("A/c XX3142 credited with Rs 50 on 03-Dec-2026 trf from Arihant Vinod Bokadiya Refno 123456789018. If not you call customer care.");
  assert.equal(parsed.description, "Arihant Vinod Bokadiya");
  assert.equal(isMerchantCandidate(parsed.description), true);
});

test("incoming amount phrase credited by numeric amount is not mistaken for a counterparty", () => {
  const parsed = parseSms("A/C X3142 credited by 5.00 on date 03Dec26 Refno 670326413493");
  assert.equal(parsed.amount, 5);
  assert.equal(parsed.direction, "in");
  assert.equal(parsed.description, "Unknown merchant");
  assert.equal(hasCompleteDeterministicTransaction(parsed), false);
});


test("SBI DBT government credit preserves all visible account digits for suffix matching", () => {
  const parsed = parseSms("Dear Customer, DBT/Govt. payment of Rs. 1,500.00 credited to your Acc No. XXXXX663142 on 10/12/26-SBI");
  assert.equal(parsed.amount, 1500);
  assert.equal(parsed.direction, "in");
  assert.equal(parsed.date, "2026-12-10");
  assert.equal(parsed.account_identifier, "663142");
  assert.equal(parsed.description, "DBT Government Payment");
  assert.equal(parsed.reason, null);
  assert.equal(hasCompleteDeterministicTransaction(parsed), true);
});

test("account identifiers match from the right using full or partial configured values", () => {
  assert.equal(parseSms("A/c 33697663142 credited with Rs 250 on 10/12/26").account_identifier, "33697663142");
  assert.equal(parseSms("A/c XXXXX663142 credited with Rs 250 on 10/12/26").account_identifier, "663142");
  assert.equal(accountIdentifiersMatch("33697663142", "33697663142"), true);
  assert.equal(accountIdentifiersMatch("663142", "33697663142"), true);
  assert.equal(accountIdentifiersMatch("33697663142", "663142"), true);
  assert.equal(accountIdentifiersMatch("663142", "3142"), true);
  assert.equal(accountIdentifiersMatch("663142", "763124"), false);
  assert.equal(accountIdentifiersMatch("157", "157"), true);
});ort test from "node:test";
import assert from "node:assert/strict";
import { parseSms, normalizeMerchantKey, isMerchantCandidate, buildParticularSuggestions, combineMerchantPurpose, hasCompleteDeterministicTransaction, accountIdentifiersMatch } from "../supabase/functions/sms-capture/sms-parser.js";

test("ICICI account debit stays a debit when the beneficiary is described as credited", () => {
  const parsed = parseSms("ICICI Bank Acct XX157 debited for Rs 9140.00 on 21-Nov-26; CHETAN RAVINDRA credited. UPI:750372998883. Call 18002662 for dispute. SMS BLOCK 157 to 9215676766");
  assert.equal(parsed.amount, 9140);
  assert.equal(parsed.direction, "out");
  assert.equal(parsed.date, "2026-11-21");
  assert.equal(parsed.account_identifier, "157");
  assert.equal(parsed.reference_number, "750372998883");
  assert.equal(parsed.description, "CHETAN RAVINDRA");
  assert.equal(parsed.reason, null);
});

test("account credit stays a credit when the counterparty is described as debited", () => {
  const parsed = parseSms("ICICI Bank Acct XX157 credited for Rs 1250.00 on 21-Nov-26; RAHUL SHARMA debited. UPI:750372998884.");
  assert.equal(parsed.direction, "in");
  assert.equal(parsed.amount, 1250);
  assert.equal(parsed.date, "2026-11-21");
  assert.equal(parsed.description, "RAHUL SHARMA");
});

test("ordinary debit and credit alerts retain their existing direction", () => {
  assert.equal(parseSms("A/c XX3142 debited by Rs.78 on 17 Nov 2026 to Raj Market Ref 632163009448").direction, "out");
  assert.equal(parseSms("Your A/c XX3142 credited with INR 500 on 17 Nov 2026").direction, "in");
});

test("messages containing both debit and credit words without account context remain in review", () => {
  const parsed = parseSms("Transfer debited from one account and credited to another for Rs 500 on 21-Nov-26");
  assert.equal(parsed.direction, null);
  assert.equal(parsed.reason, "Could not determine debit/credit");
});

test("missing transaction date is never guessed", () => {
  const parsed = parseSms("ICICI Bank Acct XX157 debited for Rs 9140.00; CHETAN RAVINDRA credited. UPI:750372998883");
  assert.equal(parsed.direction, "out");
  assert.equal(parsed.date, null);
  assert.equal(parsed.reason, "Transaction date not found; manual review required");
});

test("invalid calendar dates are rejected instead of rolled into another month", () => {
  for (const message of [
    "A/c XX3142 debited Rs 50 on 31-Feb-2026",
    "A/c XX3142 debited Rs 50 on 31/04/2026",
    "A/c XX3142 debited Rs 50 on 29-Feb-2025"
  ]) {
    const parsed = parseSms(message);
    assert.equal(parsed.date, null, message);
    assert.equal(parsed.reason, "Transaction date not found; manual review required", message);
  }
});

test("valid leap-day dates are retained", () => {
  const parsed = parseSms("A/c XX3142 debited Rs 50 on 29-Feb-2024");
  assert.equal(parsed.date, "2024-02-29");
  assert.equal(parsed.reason, null);
});


test("merchant keys normalize case and punctuation for repeat visits", () => {
  assert.equal(normalizeMerchantKey("Raj Market"), "raj market");
  assert.equal(normalizeMerchantKey(" RAJ-MARKET "), "raj market");
  assert.equal(normalizeMerchantKey("Lalit Medical"), "lalit medical");
});

test("merchant candidate detection rejects full bank alerts but accepts names", () => {
  assert.equal(isMerchantCandidate("Raj Market"), true);
  assert.equal(isMerchantCandidate("CHETAN RAVINDRA"), true);
  assert.equal(isMerchantCandidate("A/c XX157 debited for Rs 450 UPI 123456789"), false);
});

test("merchant suggestions retain multiple purchase types and include a safe fallback", () => {
  const suggestions = buildParticularSuggestions(["Groceries", "Dairy Products"]);
  assert.ok(suggestions.indexOf("Groceries") < suggestions.indexOf("Dairy Products"));
  assert.ok(suggestions.includes("Vegetables"));
  assert.equal(suggestions.filter(x => x === "Groceries").length, 1);
  assert.equal(suggestions.at(-2), "Other");
  assert.equal(suggestions.at(-1), "Skip for now");
});

test("new merchants receive common purchase descriptions", () => {
  const suggestions = buildParticularSuggestions([]);
  assert.ok(suggestions.includes("Groceries"));
  assert.ok(suggestions.includes("Dairy Products"));
  assert.ok(suggestions.includes("Medical Supplies"));
});

test("unrecognized SMS never falls back to exposing the complete message as merchant", () => {
  const parsed = parseSms("Your account has been debited Rs 25.00. Call 18002662 for help. SMS BLOCK 157 to 9215676766");
  assert.equal(parsed.description, "Unknown merchant");
  assert.equal(isMerchantCandidate(parsed.description), false);
});


test("transfer narration preserves counterparty and purpose instead of truncating to the name", () => {
  const parsed = parseSms("A/c XX3142 debited by Rs 780 on 03-Dec-2026 trf to Ketan - Monthly Expense Ref 633584495527");
  assert.equal(parsed.description, "Ketan - Monthly Expense");
  assert.equal(combineMerchantPurpose("Ketan", null, parsed.description), "Ketan - Monthly Expense");
  assert.equal(combineMerchantPurpose("Ketan", "Monthly Expense", "Ketan"), "Ketan - Monthly Expense");
  assert.equal(combineMerchantPurpose("Ketan", "Monthly Expense", "Ketan - Monthly Expense"), "Ketan - Monthly Expense");
});

test("merchant-purpose merge rejects bank boilerplate and does not invent a purpose", () => {
  assert.equal(combineMerchantPurpose("Ketan", "UPI reference 123456789", "Ketan"), "Ketan");
  assert.equal(combineMerchantPurpose("Unknown merchant", "Monthly Expense", "Unknown merchant"), "Unknown merchant");
});


test("numeric dates use Indian day-first order", () => {
  assert.equal(parseSms("A/c X0000 debited by Rs 4083.80 on 03-12-2026 trf to Amazon Pay Refno 837261940582").date, "2026-12-03");
  assert.equal(parseSms("A/c X0000 debited by Rs 4083.80 on 03/12/2026 trf to Amazon Pay Refno 837261940583").date, "2026-12-03");
  assert.equal(parseSms("A/c X0000 debited by Rs 4083.80 on 17-11-2026 trf to Amazon Pay Refno 837261940584").date, "2026-11-17");
});

test("deterministic parser extracts posting-critical SBI test fields without AI", () => {
  const parsed = parseSms("Dear Customer, A/C X0000 debited by Rs. 4,083.80 on 03-12-2026 trf to Amazon Pay Refno 837261940582.");
  assert.equal(parsed.amount, 4083.80);
  assert.equal(parsed.direction, "out");
  assert.equal(parsed.date, "2026-12-03");
  assert.equal(parsed.account_identifier, "0000");
  assert.equal(parsed.reference_number, "837261940582");
  assert.equal(parsed.description, "Amazon Pay");
  assert.equal(parsed.reason, null);
  assert.equal(hasCompleteDeterministicTransaction(parsed), true);
});

test("incomplete deterministic data is not eligible for AI-outage fallback", () => {
  const parsed = parseSms("A/c X0000 debited Rs 50");
  assert.equal(hasCompleteDeterministicTransaction(parsed), false);
});


test("incoming transfer from counterparty is parsed deterministically during AI fallback", () => {
  const parsed = parseSms("A/C X3142 credited by 5.00 on date 03Dec26 trf from Arihant Vinod Bokadiya Refno 670326413492");
  assert.equal(parsed.amount, 5);
  assert.equal(parsed.direction, "in");
  assert.equal(parsed.date, "2026-12-03");
  assert.equal(parsed.account_identifier, "663142");
  assert.equal(parsed.reference_number, "670326413492");
  assert.equal(parsed.description, "Arihant Vinod Bokadiya");
  assert.equal(parsed.reason, null);
  assert.equal(hasCompleteDeterministicTransaction(parsed), true);
});

test("incoming transfer supports transfer from and received from narration", () => {
  const transfer = parseSms("A/c XX3142 credited with INR 1250 on 03-Dec-2026 transfer from Arihant Vinod Bokadiya UTR 123456789012");
  assert.equal(transfer.description, "Arihant Vinod Bokadiya");
  assert.equal(transfer.direction, "in");
  const received = parseSms("Your A/c XX3142 credited with Rs 250 on 03-Dec-2026 received from RAHUL SHARMA Ref 123456789013");
  assert.equal(received.description, "RAHUL SHARMA");
  assert.equal(received.direction, "in");
});

test("incoming UPI and IMPS narrations retain the sender name", () => {
  const upi = parseSms("A/c XX3142 credited with Rs 500 on 03-Dec-2026 UPI from Priya Sharma UPI Ref 123456789014");
  assert.equal(upi.description, "Priya Sharma");
  const imps = parseSms("A/c XX3142 credited with Rs 700 on 03-Dec-2026 IMPS from ACME SERVICES Refno 123456789015");
  assert.equal(imps.description, "ACME SERVICES");
});

test("outgoing transfer and payment narration still retains the payee", () => {
  const transfer = parseSms("A/c XX3142 debited by Rs 900 on 03-Dec-2026 transferred to Arihant Vinod Bokadiya Refno 123456789016");
  assert.equal(transfer.description, "Arihant Vinod Bokadiya");
  assert.equal(transfer.direction, "out");
  const payment = parseSms("A/c XX3142 debited by Rs 125 on 03-Dec-2026 paid to Raj Medical Store UTR 123456789017");
  assert.equal(payment.description, "Raj Medical Store");
});

test("counterparty extraction stops before bank reference and security boilerplate", () => {
  const parsed = parseSms("A/c XX3142 credited with Rs 50 on 03-Dec-2026 trf from Arihant Vinod Bokadiya Refno 123456789018. If not you call customer care.");
  assert.equal(parsed.description, "Arihant Vinod Bokadiya");
  assert.equal(isMerchantCandidate(parsed.description), true);
});

test("incoming amount phrase credited by numeric amount is not mistaken for a counterparty", () => {
  const parsed = parseSms("A/C X3142 credited by 5.00 on date 03Dec26 Refno 670326413493");
  assert.equal(parsed.amount, 5);
  assert.equal(parsed.direction, "in");
  assert.equal(parsed.description, "Unknown merchant");
  assert.equal(hasCompleteDeterministicTransaction(parsed), false);
});


test("SBI DBT government credit preserves all visible account digits for suffix matching", () => {
  const parsed = parseSms("Dear Customer, DBT/Govt. payment of Rs. 1,500.00 credited to your Acc No. XXXXX663142 on 10/12/26-SBI");
  assert.equal(parsed.amount, 1500);
  assert.equal(parsed.direction, "in");
  assert.equal(parsed.date, "2026-12-10");
  assert.equal(parsed.account_identifier, "3142");
  assert.equal(parsed.description, "DBT Government Payment");
  assert.equal(parsed.reason, null);
  assert.equal(hasCompleteDeterministicTransaction(parsed), true);
});

test("Acc No and masked account identifiers normalize to the final four digits", () => {
  assert.equal(parseSms("A/c XXXXX663142 credited with Rs 250 on 10/12/26").account_identifier, "3142");
  assert.equal(parseSms("Acc No. XX157 credited with Rs 250 on 10/12/26").account_identifier, "157");
});
