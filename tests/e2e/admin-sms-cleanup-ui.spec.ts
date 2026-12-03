import { test, expect, Page, APIRequestContext } from "@playwright/test";

const adminEmail = process.env.ADMIN_USER_EMAIL!;
const adminPassword = process.env.ADMIN_USER_PASSWORD!;
const testEmail = process.env.TEST_USER_EMAIL!;
const testPassword = process.env.TEST_USER_PASSWORD!;
const captureRef = process.env.GITHUB_RUN_ID!;
const smsDate = process.env.SMS_DATE!;
const captureUrl = process.env.CAPTURE_URL!;
const captureToken = process.env.CAPTURE_TOKEN!;
const supabaseUrl = process.env.SUPABASE_URL!;
const anonKey = process.env.SUPABASE_ANON_KEY!;
const protectedRef = "ISSUE62-PROTECTED-20261203";
const exampleRef = "633570711877";

test.use({ serviceWorkers: "block", screenshot: "off", video: "off", trace: "off" });

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/");
  await expect(page.locator("#loginForm")).toBeVisible();
  await page.locator("#loginEmail").fill(email);
  await page.locator("#loginPassword").fill(password);
  await page.locator("#loginForm button[type=submit]").click();
  await expect(page.locator("#welcomeMessage")).toContainText(/.+/, { timeout: 30000 });
}

async function loginToken(request: APIRequestContext, email: string, password: string) {
  const response = await request.post(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    headers: { apikey: anonKey, "Content-Type": "application/json" },
    data: { email, password }
  });
  expect(response.ok(), "Supabase password login should succeed").toBeTruthy();
  const data = await response.json();
  expect(data.access_token).toBeTruthy();
  return data.access_token as string;
}

async function rpc(request: APIRequestContext, token: string, name: string, body: object) {
  return request.post(`${supabaseUrl}/rest/v1/rpc/${name}`, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    data: body
  });
}

async function search(page: Page, query: string) {
  await page.locator("#query").fill(query);
  await page.locator("#search").click();
  await expect(page.locator("#status")).toContainText(/matching capture record/i);
}

function smsMessage() {
  return `Dear UPI user A/C X7319 debited by 19.00 on ${smsDate} trf to E2E SMS Capture Verification UPI Ref No ${captureRef}.`;
}

test("Issue 62 full acceptance: authorization, search, protected rows, audited delete and exact repost", async ({ page, request }) => {
  for (const [name, value] of Object.entries({
    adminEmail, adminPassword, testEmail, testPassword, captureRef, smsDate, captureUrl, captureToken, supabaseUrl, anonKey
  })) {
    if (!value) throw new Error(`Required E2E setting missing: ${name}`);
  }
  expect(testEmail.trim().toLowerCase()).not.toBe(adminEmail.trim().toLowerCase());

  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));

  // Obtain a normal user's JWT and prove both admin RPCs reject it server-side.
  const userToken = await loginToken(request, testEmail, testPassword);
  const deniedSearch = await rpc(request, userToken, "admin_search_sms_captures", { p_query: captureRef });
  expect(deniedSearch.ok()).toBeFalsy();
  expect(await deniedSearch.text()).toMatch(/42501|Administrator access required/i);
  const deniedDelete = await rpc(request, userToken, "admin_delete_sms_capture", {
    p_inbox_id: "00000000-0000-4000-8000-000000000062",
    p_reason: "Non-admin authorization rejection test"
  });
  expect(deniedDelete.ok()).toBeFalsy();
  expect(await deniedDelete.text()).toMatch(/42501|Administrator access required/i);

  // Authenticate as the configured administrator in the actual browser.
  await signIn(page, adminEmail, adminPassword);
  await page.goto("/sms-admin-cleanup.html");
  await expect(page.locator("#email")).toHaveText(adminEmail.trim().toLowerCase(), { timeout: 30000 });
  const adminToken = await loginToken(request, adminEmail, adminPassword);

  // Acceptance: example UPI reference returns the posted matching movement and metadata.
  await search(page, exampleRef);
  const exampleResult = page.locator(".result")
    .filter({ hasText: "3142" })
    .filter({ hasText: "₹30,000.00" });
  await expect(exampleResult).toHaveCount(1);
  await exampleResult.locator("button[data-id]").click();
  await expect(page.locator("#detailBody")).toContainText("f96ddcd8-981e-4b86-8e1b-174e514bafef");
  await expect(page.locator("#detailBody")).toContainText("738cd3d6-f042-4101-9bca-2631e942d7bb");
  await expect(page.locator("#detailBody")).toContainText("posted");
  await expect(page.locator("#detailBody")).toContainText("Monthly Expense Transfer");

  // Acceptance: linked/settlement movement is visible but protected in the UI and by the RPC.
  await search(page, protectedRef);
  const protectedResult = page.locator(".result").filter({ hasText: protectedRef });
  await expect(protectedResult).toHaveCount(1);
  await protectedResult.locator("button[data-id]").click();
  await expect(page.locator("#detailBody")).toContainText("b63ef6d6-b3c7-4a4c-9f3d-de78589a8c48");
  await expect(page.locator("#delete")).toBeDisabled();
  const blockedDelete = await rpc(request, adminToken, "admin_delete_sms_capture", {
    p_inbox_id: "9b9a9d35-e457-460a-b4b5-a9a85a1ff9f7",
    p_reason: "Issue 62 protected settlement movement test"
  });
  expect(blockedDelete.ok()).toBeFalsy();
  expect(await blockedDelete.text()).toMatch(/23514|Deletion blocked/i);

  // Locate the fresh capture created by the preceding SMS capture job.
  await search(page, captureRef);
  const target = page.locator(".result").filter({ hasText: captureRef });
  await expect(target).toHaveCount(1);
  await target.locator("button[data-id]").click();
  await expect(page.locator("#detailBody")).toContainText(captureRef);
  await expect(page.locator("#detailBody")).toContainText("posted");
  await expect(page.locator("#delete")).toBeEnabled();

  // Invalid reason and a dismissed confirmation must leave the exact row intact.
  await page.locator("#reason").fill("short");
  await page.locator("#delete").click();
  await expect(page.locator("#deleteStatus")).toContainText("between 10 and 500");
  await page.locator("#reason").fill("Issue 62 browser-confirmed exact E2E deletion and repost");
  page.once("dialog", dialog => dialog.dismiss());
  await page.locator("#delete").click();
  await expect(page.locator("#detail")).toBeVisible();
  await expect(page.locator("#delete")).toBeEnabled();

  // Accept the confirmation: only the current run's unique E2E capture is selected.
  page.once("dialog", dialog => {
    expect(dialog.message()).toContain(captureRef);
    dialog.accept();
  });
  await page.locator("#delete").click();
  await expect(page.locator("#deleteStatus")).toContainText("Deleted 1 inbox row(s), 1 linked event row(s), and 1 cash movement(s).", { timeout: 30000 });
  await expect(page.locator("#deleteStatus")).toContainText("Audit ID:");
  await search(page, captureRef);
  await expect(page.locator("#status")).toContainText("0 matching capture record(s).");

  // Re-submit the identical SMS through the live deployed capture Edge Function.
  const payload = { sender: "SBI", message: smsMessage() };
  const repostResponse = await request.post(captureUrl, {
    headers: { Authorization: `Bearer ${captureToken}` },
    data: payload
  });
  expect(repostResponse.ok()).toBeTruthy();
  const repost = await repostResponse.json();
  expect(repost.ok).toBe(true);
  expect(repost.status).toBe("posted");
  expect(repost.duplicate).not.toBe(true);
  expect(repost.inbox_id).toBeTruthy();
  expect(repost.movement_id).toBeTruthy();

  // Send the same SMS once more: idempotency must prevent a second Cash Book movement.
  const duplicateResponse = await request.post(captureUrl, {
    headers: { Authorization: `Bearer ${captureToken}` },
    data: payload
  });
  expect(duplicateResponse.ok()).toBeTruthy();
  const duplicate = await duplicateResponse.json();
  expect(duplicate.ok).toBe(true);
  expect(duplicate.duplicate === true || duplicate.status === "duplicate").toBeTruthy();

  // Admin RPC confirms one posted inbox row, exactly one movement, and duplicate classification.
  const verifyResponse = await rpc(request, adminToken, "admin_search_sms_captures", { p_query: captureRef });
  expect(verifyResponse.ok()).toBeTruthy();
  const verify = await verifyResponse.json();
  const items = verify.items as Array<{status: string; movement_id: string | null; inbox_id: string}>;
  const posted = items.filter(x => x.status === "posted" && x.movement_id);
  expect(posted).toHaveLength(1);
  expect(posted[0].movement_id).toBe(repost.movement_id);
  expect(items.some(x => x.status === "duplicate")).toBeTruthy();

  expect(errors).toEqual([]);
});
