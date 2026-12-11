const months = {jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};

const narrationEnd = /(?=\s+(?:ref(?:erence)?\s*(?:no\.?|number)?|refno|utr|upi\s*(?:ref|no)?|imps\s*(?:ref|no)?|neft\s*(?:ref|no)?|rtgs\s*(?:ref|no)?|on\s+date|dated|value\s+date|available\s+balance|avl\.?\s+bal|bal(?:ance)?\s+is|if\s+not|call\s+|sms\s+block|for\s+dispute|txn\s+id|transaction\s+id)\b|[.;]|$)/i;

/** Extract a counterparty from common bank narration styles without swallowing bank boilerplate. */
function extractCounterparty(text, direction) {
  // DBT / government benefit credits commonly have no named sender.
  if (direction === "in" && /\\bDBT\\s*\\/\\s*(?:GOVT|GOVERNMENT)\\.?\\s*PAYMENT\\b|\\b(?:GOVT|GOVERNMENT)\\.?\\s*(?:DBT\\s*)?PAYMENT\\b/i.test(text)) {
    return "DBT Government Payment";
  }
  // Bank narration sometimes appends the beneficiary as "; NAME credited/debited".
  // This explicit counterparty marker takes precedence over later security phone numbers.
  const bankCounterpartyPattern = /(?:^|[;,])\s*([A-Z][A-Z0-9 ._'&-]{1,55}?)\s+(?:credited|debited)\b/gi;
  for (const bankCounterparty of text.matchAll(bankCounterpartyPattern)) {
    const candidate = bankCounterparty[1].trim().replace(/[. ]+$/, "");
    if (isMerchantCandidate(candidate)) return candidate;
  }

  const patterns = direction === "in" ? [
    /\b(?:trf|transfer|transferred)\s+from\s+([A-Z0-9][A-Z0-9 ._'&()/+-]{1,70}?)(?=\s+(?:ref(?:erence)?\s*(?:no\.?|number)?|refno|utr|upi|imps|neft|rtgs|on\s+date|dated|value\s+date|available\s+balance|call\s+|sms\s+block)\b|[.;]|$)/i,
    /\b(?:received|credited|deposited)\s+(?:from|by)\s+(?!INR\b|Rs\.?\b|₹|[0-9])([A-Z][A-Z0-9 ._'&()/+-]{1,70}?)(?=\s+(?:ref(?:erence)?\s*(?:no\.?|number)?|refno|utr|upi|imps|neft|rtgs|on\s+date|dated|value\s+date|available\s+balance|call\s+|sms\s+block)\b|[.;]|$)/i,
    /\b(?:UPI|IMPS|NEFT|RTGS|NACH|ACH)(?:[-/: ]+(?:CR|CREDIT|P2P|P2A))?\s+(?:from|by)\s+([A-Z0-9][A-Z0-9 ._'&()/+-]{1,70}?)(?=\s+(?:ref(?:erence)?\s*(?:no\.?|number)?|refno|utr|upi|imps|neft|rtgs|on\s+date|dated|value\s+date|available\s+balance)\b|[.;]|$)/i,
    /(?:^|[;,])\s*([A-Z][A-Z0-9 ._'&-]{1,55}?)\s+(?:credited|debited)\b/i,
    /\b(?:from|by)\s+([A-Z][A-Z0-9 ._'&()/+-]{1,70}?)(?=\s+(?:ref(?:erence)?\s*(?:no\.?|number)?|refno|utr|upi|imps|neft|rtgs|on\s+date|dated|value\s+date|available\s+balance|call\s+|sms\s+block)\b|[.;]|$)/i
  ] : [
    /\b(?:trf|transfer|transferred)\s+to\s+([A-Z0-9][A-Z0-9 ._'&()/+-]{1,70}?)(?=\s+(?:ref(?:erence)?\s*(?:no\.?|number)?|refno|utr|upi|imps|neft|rtgs|on\s+date|dated|value\s+date|available\s+balance|call\s+|sms\s+block)\b|[.;]|$)/i,
    /\b(?:paid|sent|transferred)\s+to\s+([A-Z0-9][A-Z0-9 ._'&()/+-]{1,70}?)(?=\s+(?:ref(?:erence)?\s*(?:no\.?|number)?|refno|utr|upi|imps|neft|rtgs|on\s+date|dated|value\s+date|available\s+balance|call\s+|sms\s+block)\b|[.;]|$)/i,
    /\b(?:UPI|IMPS|NEFT|RTGS|NACH|ACH)(?:[-/: ]+(?:DR|DEBIT|P2P|P2A))?\s+to\s+([A-Z0-9][A-Z0-9 ._'&()/+-]{1,70}?)(?=\s+(?:ref(?:erence)?\s*(?:no\.?|number)?|refno|utr|upi|imps|neft|rtgs|on\s+date|dated|value\s+date|available\s+balance)\b|[.;]|$)/i,
    /(?:^|[;,])\s*([A-Z][A-Z0-9 ._'&-]{1,55}?)\s+(?:credited|debited)\b/i,
    /\b(?:to|at|merchant)\s+([A-Z0-9][A-Z0-9 ._'&()/+-]{1,70}?)(?=\s+(?:ref(?:erence)?\s*(?:no\.?|number)?|refno|utr|upi|imps|neft|rtgs|on\s+date|dated|value\s+date|available\s+balance|call\s+|sms\s+block)\b|[.;]|$)/i
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const candidate = match[1].trim().replace(/^[\s:;,-]+|[\s:;,-]+$/g, "").replace(/[. ]+$/, "");
    if (isMerchantCandidate(candidate)) return candidate.slice(0, 100);
  }
  return "Unknown merchant";
}

export function parseSms(raw) {
  const text = String(raw || "").replace(/\s+/g, " ").trim();
  const amountPatterns = [
    /(?:debited|credited)\s+(?:by|with|for)?\s*(?:INR|Rs\.?|₹)?\s*([0-9,]+(?:\.\d{1,2})?)/i,
    /(?:INR|Rs\.?|₹)\s*([0-9,]+(?:\.\d{1,2})?)/i,
    /\b([0-9,]+(?:\.\d{1,2})?)\s*(?:INR|rupees?)\b/i
  ];
  let rawAmount = null;
  for (const pattern of amountPatterns) {
    const match = text.match(pattern);
    if (match) { rawAmount = match[1]; break; }
  }
  const amount = rawAmount ? Number(rawAmount.replace(/,/g, "")) : null;

  const accountAction = text.match(/\b(?:a\/?c|account|acct|acc)\b(?:\s*(?:no\.?|number))?(?:\s*[:#-]?\s*[x*•-]*\d{2,})?(?:\s+(?:has\s+been|is))?\s+(debited|credited)\b/i);
  const debit = /\b(debited|debit|spent|paid|purchase|withdrawn|sent|trf\s+to|transfer\s+to|transferred\s+to)\b/i.test(text);
  const credit = /\b(credited|credit|received|refund|cashback|deposited|trf\s+from|transfer\s+from|transferred\s+from)\b/i.test(text);
  const direction = accountAction
    ? (accountAction[1].toLowerCase() === "debited" ? "out" : "in")
    : debit && !credit ? "out" : credit && !debit ? "in" : null;

  const acct = text.match(/(?:A\/?C|account|acct|acc)\s*(?:no\.?|number)?\s*[:#-]?\s*([Xx*•-]*\d{2,})/i);
  const visibleAccountDigits = acct ? (acct[1].match(/\d+/g) || []).join("") : "";
  // Preserve every visible account digit; matching compares from the right-hand suffix.
  const accountIdentifier = visibleAccountDigits || null;

  const ref = text.match(/\b(?:ref(?:erence)?\s*(?:no\.?|number)?|refno|utr|upi\s*(?:ref(?:erence)?\s*)?(?:no\.?|number)?)\s*[:#-]?\s*(\d{6,})\b/i);
  const referenceNumber = ref?.[1] || null;

  let date = null;
  const namedDate = text.match(/\b(\d{1,2})[\s/-]*([A-Za-z]{3})[\s,-]*(\d{2,4})\b/);
  const numericDate = text.match(/\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/);
  if (namedDate) {
    const d = +namedDate[1], m = months[namedDate[2].toLowerCase()];
    let y = +namedDate[3]; if (y < 100) y += 2000;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (m && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) date = dt.toISOString().slice(0, 10);
  } else if (numericDate) {
    const parts = numericDate[1].split(/[/-]/).map(Number);
    const d = parts[0], m = parts[1]; let y = parts[2];
    if (y < 100) y += 2000;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) date = dt.toISOString().slice(0, 10);
  }

  const description = direction ? extractCounterparty(text, direction) : "Unknown merchant";
  return {
    amount, direction, date, description,
    account_identifier: accountIdentifier,
    reference_number: referenceNumber,
    reason: !Number.isFinite(amount) || amount <= 0
      ? "Amount not confidently parsed"
      : !direction
        ? "Could not determine debit/credit"
        : !date
          ? "Transaction date not found; manual review required"
          : null
  };
}


// Merchant labels are kept separate from the bank-provided transaction description.
export const DEFAULT_PARTICULARS = Object.freeze(["Groceries","Dairy Products","Vegetables","Medical Supplies","Household Items","Food & Dining","Fuel","Personal Transfer"]);

export function normalizeMerchantKey(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function isMerchantCandidate(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (text.length < 2 || text.length > 100 || /^unknown merchant$/i.test(text) || !/[a-z]/i.test(text)) return false;
  return !/\b(?:debited|credited|account|a\/c|acct|upi|utr|reference|refno|transaction|inr|rupees?|available balance|avl bal|call customer care|sms block)\b/i.test(text);
}

export function buildParticularSuggestions(saved = [], limit = 8) {
  const labels = [];
  const seen = new Set();
  for (const item of [...(Array.isArray(saved) ? saved : []), ...DEFAULT_PARTICULARS]) {
    const label = String(typeof item === "string" ? item : item?.particulars || "").replace(/\s+/g, " ").trim().slice(0, 80);
    const key = label.toLowerCase();
    if (!label || key === "other" || key === "skip for now" || seen.has(key)) continue;
    seen.add(key);
    labels.push(label);
    if (labels.length >= limit) break;
  }
  return [...labels, "Other", "Skip for now"];
}

export function combineMerchantPurpose(merchant, purpose, existingDescription = "") {
  const name = String(merchant || "").replace(/\s+/g, " ").trim().slice(0, 50);
  const detail = String(purpose || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const existing = String(existingDescription || "").replace(/\s+/g, " ").trim();
  if (!isMerchantCandidate(name)) return existing || "Unknown merchant";
  if (isMerchantCandidate(detail) && normalizeMerchantKey(detail) !== normalizeMerchantKey(name)) return name + " - " + detail;
  const prefix = existing.slice(0, name.length).toLowerCase() === name.toLowerCase();
  const separator = existing.slice(name.length).match(/^\s+(?:-|–|—|:)\s+/);
  if (prefix && separator) return existing;
  return name;
}

export function accountIdentifiersMatch(observed, configured) {
  const observedDigits = String(observed || "").replace(/\D/g, "");
  const configuredDigits = String(configured || "").replace(/\D/g, "");
  if (!observedDigits || !configuredDigits) return false;
  return observedDigits.endsWith(configuredDigits) || configuredDigits.endsWith(observedDigits);
}

export function hasCompleteDeterministicTransaction(parsed) {
  return Boolean(parsed)
    && Number.isFinite(Number(parsed.amount))
    && Number(parsed.amount) > 0
    && (parsed.direction === "in" || parsed.direction === "out")
    && /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date || ""))
    && Boolean(String(parsed.account_identifier || "").trim())
    && isMerchantCandidate(parsed.description);
}

export function canPostSmsTransaction(parsed, { accountId, possibleDuplicate = false, aiResult = null } = {}) {
  return hasCompleteDeterministicTransaction(parsed)
    && Boolean(accountId)
    && !parsed.reason
    && !possibleDuplicate
    && (!aiResult || aiResult.direction_confirmed === true);
}
