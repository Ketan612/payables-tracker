import { test, expect, Page, APIRequestContext } from "@playwright/test";

const expectedEmail = "ketansoni1206@gmail.com";
const expectedUserId = "4c4d16c8-9e68-43fe-981e-d3237bcbc820";
const expectedProjectUrl = "https://magxbczgrxeypryjborr.supabase.co";
const baseUrl = (process.env.BASE_URL || "").replace(/\/+$/, "");
const supabaseUrl = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const publishableKey = process.env.SUPABASE_ANON_KEY || "";
const email = (process.env.TEST_USER_EMAIL || "").trim().toLowerCase();
const password = process.env.TEST_USER_PASSWORD || "";

let marker = "";
let fixtureIds = new Set<string>();
let createResponseTasks: Promise<void>[] = [];
let cashbookPage: Page | null = null;

function authHeaders(token: string) {
  return {
    apikey: publishableKey,
    Authorization: "Bearer " + token,
    "Content-Type": "application/json",
    Prefer: "return=representation"
  };
}

async function readRows(request: APIRequestContext, token: string, table: string, query: string) {
  const response = await request.get(supabaseUrl + "/rest/v1/" + table + "?" + query, {
    headers: authHeaders(token),
    timeout: 15000
  });
  const body = await response.text();
  if (!response.ok()) throw new Error(table + " read/cleanup failed: " + response.status() + " " + body);
  return body ? JSON.parse(body) : [];
}

async function signIn(page: Page) {
  await page.goto(baseUrl);
  await expect(page.locator("#loginForm")).toBeVisible();
  await page.locator("#loginEmail").fill(email);
  await page.locator("#loginPassword").fill(password);
  await page.locator("#loginForm button[type=submit]").click();
  await expect(page.locator("#welcomeMessage")).toContainText(/.+/, { timeout: 30000 });
  await expect(page.locator("html")).toHaveAttribute("data-dashboard-ready", "true", { timeout: 45000 });
}

async function openTransactionDetails(page: Page, title: string) {
  const row = page.locator("#list .item").filter({ hasText: title });
  await expect(row).toHaveCount(1, { timeout: 30000 });
  await row.locator("[data-details]").click();
  await expect(page.locator("#balanceDetailDlg")).toBeVisible();
  await expect(page.locator("#balanceDetailTitle")).toContainText(title);
}

test.use({ serviceWorkers: "block" });

test.describe.serial("transaction edit and delete — allowlisted production test identity", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(120000);
    expect(baseUrl).toBe("http://127.0.0.1:4173");
    expect(supabaseUrl).toBe(expectedProjectUrl);
    expect(email).toBe(expectedEmail);
    expect(password).not.toBe("");
    expect(publishableKey).not.toBe("");

    marker = "E2E-TXN-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
    fixtureIds = new Set<string>();
    createResponseTasks = [];
    cashbookPage = null;

    page.on("dialog", dialog => dialog.accept());
    page.on("response", response => {
      if (!/\/rest\/v1\/rpc\/create_(expense_v1|shared_expense_v4)$/.test(response.url())) return;
      createResponseTasks.push((async () => {
        try {
          const value = await response.json();
          const id = typeof value === "string" ? value : value?.transaction_id;
          if (typeof id === "string" && id.length > 20) fixtureIds.add(id);
        } catch {
          // Marker-based cleanup recovers a fixture if the create response is lost.
        }
      })());
    });
    await signIn(page);
  });

  test.afterEach(async ({ page, request }) => {
    if (cashbookPage) {
      await cashbookPage.close().catch(() => {});
      cashbookPage = null;
    }
    await Promise.allSettled(createResponseTasks);

    const auth = await page.evaluate(() => {
      const authKey = "sb-magxbczgrxeypryjborr-auth-token";
      const raw = sessionStorage.getItem(authKey) || localStorage.getItem(authKey);
      const session = raw ? JSON.parse(raw) : {};
      return {
        token: session.access_token || session.currentSession?.access_token || "",
        userId: session.user?.id || session.currentSession?.user?.id || ""
      };
    }).catch(() => ({ token: "", userId: "" }));

    if (!auth.token) {
      if (fixtureIds.size) throw new Error("Cannot clean E2E fixtures: authenticated session unavailable.");
      return;
    }
    expect(auth.userId).toBe(expectedUserId);

    const markerRows = await readRows(
      request, auth.token, "transactions",
      "user_id=eq." + expectedUserId + "&title=ilike.*" + marker + "*&select=id,related_transaction_id,transaction_kind"
    );
    for (const row of markerRows) {
      fixtureIds.add(row.transaction_kind === "payable" && row.related_transaction_id
        ? row.related_transaction_id
        : row.id);
    }

    const masterIds = [...fixtureIds];
    const childIds = new Set<string>();
    for (const id of masterIds) {
      const children = await readRows(
        request, auth.token, "transactions",
        "user_id=eq." + expectedUserId + "&related_transaction_id=eq." + id + "&select=id"
      );
      for (const child of children) childIds.add(child.id);

      const existing = await readRows(
        request, auth.token, "transactions",
        "user_id=eq." + expectedUserId + "&id=eq." + id + "&select=id"
      );
      if (existing.length) {
        const deletion = await request.post(
          supabaseUrl + "/rest/v1/rpc/delete_transaction_aggregate",
          { headers: authHeaders(auth.token), data: { p_transaction_id: id }, timeout: 20000 }
        );
        if (!deletion.ok()) {
          const remaining = await readRows(
            request, auth.token, "transactions",
            "user_id=eq." + expectedUserId + "&id=eq." + id + "&select=id"
          );
          if (remaining.length) {
            throw new Error("Mandatory cleanup failed for " + id + ": " + deletion.status() + " " + await deletion.text());
          }
        }
      }
    }

    const allIds = [...new Set([...masterIds, ...childIds])];
    if (allIds.length) {
      const inFilter = "in.(" + allIds.join(",") + ")";
      const checks = await Promise.all([
        readRows(request, auth.token, "transactions", "user_id=eq." + expectedUserId + "&id=" + inFilter + "&select=id"),
        readRows(request, auth.token, "transactions", "user_id=eq." + expectedUserId + "&related_transaction_id=" + inFilter + "&select=id"),
        readRows(request, auth.token, "transaction_splits", "user_id=eq." + expectedUserId + "&transaction_id=" + inFilter + "&select=id"),
        readRows(request, auth.token, "cash_movements", "user_id=eq." + expectedUserId + "&transaction_id=" + inFilter + "&select=id"),
        readRows(request, auth.token, "transaction_settlements", "user_id=eq." + expectedUserId + "&transaction_id=" + inFilter + "&select=id"),
        readRows(request, auth.token, "settlements", "user_id=eq." + expectedUserId + "&transaction_id=" + inFilter + "&select=id"),
        readRows(request, auth.token, "card_payment_allocations", "user_id=eq." + expectedUserId + "&payable_transaction_id=" + inFilter + "&select=id"),
        readRows(request, auth.token, "mutual_adjustments", "user_id=eq." + expectedUserId + "&receivable_transaction_id=" + inFilter + "&select=id"),
        readRows(request, auth.token, "mutual_adjustments", "user_id=eq." + expectedUserId + "&payable_transaction_id=" + inFilter + "&select=id"),
        readRows(request, auth.token, "recurring_payment_occurrences", "user_id=eq." + expectedUserId + "&generated_transaction_id=" + inFilter + "&select=id")
      ]);
      const remainingCount = checks.reduce((sum, result) => sum + result.length, 0);
      if (remainingCount) {
        throw new Error("Cleanup verification failed: " + remainingCount + " related rows remain for " + marker);
      }
    }

    const leftovers = await readRows(
      request, auth.token, "transactions",
      "user_id=eq." + expectedUserId + "&title=ilike.*" + marker + "*&select=id"
    );
    expect(leftovers, "E2E transaction fixture was not fully cleaned up").toEqual([]);
  });

  test("edits and deletes a normal expense; mobile actions stay within the viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#add").click();
    await page.locator("#desc").fill(marker);
    await page.locator("#amt").fill("17.25");
    await page.locator("#transactionDate").fill(await page.evaluate(() => {
      const d = new Date();
      return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    }));
    await page.locator("#paymentMethod").selectOption("unpaid");
    await expect(page.locator(".create-payable-toggle")).toBeVisible();
    const typeBox = await page.locator("#typ").boundingBox();
    const categoryBox = await page.locator("#cat").boundingBox();
    const checkboxBox = await page.locator("#createPayable").boundingBox();
    const checkboxTextBox = await page.locator(".create-payable-toggle span").boundingBox();
    expect(typeBox).not.toBeNull();
    expect(categoryBox).not.toBeNull();
    expect(checkboxBox).not.toBeNull();
    expect(checkboxTextBox).not.toBeNull();
    // On phones the fields are intentionally stacked, not squeezed side by side.
    expect(categoryBox!.y).toBeGreaterThan(typeBox!.y + typeBox!.height - 2);
    expect(Math.abs(checkboxTextBox!.y + checkboxTextBox!.height / 2 - (checkboxBox!.y + checkboxBox!.height / 2))).toBeLessThan(12);

    const assertFormFitsViewport = async () => {
      const dialogBox = await page.locator("#dlg").boundingBox();
      expect(dialogBox).not.toBeNull();
      expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
      expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual((await page.evaluate(() => innerWidth)) + 1);
      const fields = page.locator("#form input:not([type=hidden]):visible, #form select:visible");
      for (let i = 0; i < await fields.count(); i++) {
        const box = await fields.nth(i).boundingBox();
        if (!box) continue;
        expect(box.x).toBeGreaterThanOrEqual(dialogBox!.x - 1);
        expect(box.x + box.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width + 1);
      }
      const cancelBox = await page.locator("#cancel").boundingBox();
      const saveBox = await page.locator("#form .actions button:last-child").boundingBox();
      expect(cancelBox).not.toBeNull();
      expect(saveBox).not.toBeNull();
      expect(cancelBox!.x + cancelBox!.width).toBeLessThanOrEqual(saveBox!.x + 1);
      expect(saveBox!.x + saveBox!.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width + 1);
      expect(cancelBox!.width).toBeGreaterThan(0);
      expect(saveBox!.width).toBeGreaterThan(0);
    };

    await assertFormFitsViewport();
    await page.locator("#createPayable").check();
    await expect(page.locator("#payableFields")).toBeVisible();
    await page.locator("#payableType").selectOption("person");
    await assertFormFitsViewport();
    await page.locator("#createPayable").uncheck();

    await page.setViewportSize({ width: 320, height: 740 });
    await assertFormFitsViewport();
    await page.setViewportSize({ width: 390, height: 844 });

    await page.locator("#form .actions button:last-child").click();
    await expect(page.locator("#dlg")).not.toBeVisible();

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-dashboard-ready", "true", { timeout: 45000 });
    await openTransactionDetails(page, marker);

    const assertDetailActionsFit = async (viewportWidth: number) => {
      const dialogBox = await page.locator("#balanceDetailDlg").boundingBox();
      const editBox = await page.locator("#editActiveTransaction").boundingBox();
      const deleteBox = await page.locator("#deleteActiveTransaction").boundingBox();
      expect(dialogBox).not.toBeNull();
      expect(editBox).not.toBeNull();
      expect(deleteBox).not.toBeNull();
      const actionsMount = page.locator("#balanceDetailHeaderActions");
      const actionsGrid = page.locator("#balanceDetailHeaderActions > .transaction-header-actions");
      const mountBox = await actionsMount.boundingBox();
      const gridBox = await actionsGrid.boundingBox();
      expect(mountBox).not.toBeNull();
      expect(gridBox).not.toBeNull();
      expect(Math.abs(gridBox!.width - mountBox!.width)).toBeLessThanOrEqual(2);
      for (const [locator, box] of [
        [page.locator("#editActiveTransaction"), editBox!],
        [page.locator("#deleteActiveTransaction"), deleteBox!]
      ] as const) {
        expect(box.x).toBeGreaterThanOrEqual(dialogBox!.x - 1);
        expect(box.x + box.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width + 1);
        expect(box.x + box.width).toBeLessThanOrEqual(viewportWidth + 1);
        expect(box.width).toBeGreaterThan(0);
        const textFits = await locator.evaluate(el => {
          const node = el as HTMLElement;
          return node.scrollWidth <= node.clientWidth + 1;
        });
        expect(textFits).toBe(true);
      }
      const overlap = editBox!.x < deleteBox!.x + deleteBox!.width
        && deleteBox!.x < editBox!.x + editBox!.width
        && editBox!.y < deleteBox!.y + deleteBox!.height
        && deleteBox!.y < editBox!.y + editBox!.height;
      expect(overlap).toBe(false);
    };
    await assertDetailActionsFit(390);
    await page.setViewportSize({ width: 320, height: 740 });
    await assertDetailActionsFit(320);
    await page.setViewportSize({ width: 390, height: 844 });

    await page.locator("#editActiveTransaction").click();
    await expect(page.locator("#dlg")).toBeVisible();
    const updatedTitle = marker + "-EDITED";
    await page.locator("#desc").fill(updatedTitle);
    await page.locator("#amt").fill("25.50");
    await page.locator("#cat").selectOption("Other");
    await page.locator("#note").fill("E2E edit verification");
    await page.locator("#form .actions button:last-child").click();

    await expect(page.locator("#balanceDetailDlg")).toBeVisible();
    const updatedRow = page.locator("#list .item").filter({ hasText: updatedTitle });
    await expect(updatedRow).toContainText("₹25.50");
    await expect(page.locator("#balanceDetailTitle")).toContainText(updatedTitle);

    await page.locator("#deleteActiveTransaction").click();
    await expect(page.locator("#deleteTransactionDlg")).toBeVisible();
    const dialogBox = await page.locator("#deleteTransactionDlg").boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
    expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(390);
    await expect(page.locator("#confirmDeleteTransaction")).toBeVisible();
    await page.locator("#confirmDeleteTransaction").click();
    await expect(page.locator("#balanceDetailDlg")).not.toBeVisible();
    await expect(page.locator("#list .item").filter({ hasText: marker })).toHaveCount(0);
  });

  test("edits shared participant shares and deletes the unpaid split aggregate", async ({ page }) => {
    await page.locator("#add").click();
    await page.locator("#desc").fill(marker);
    await page.locator("#amt").fill("50.00");
    await page.locator("#typ").selectOption("Shared");
    await page.locator("#yourShare").fill("20.00");
    await page.locator("#addSplitPerson").click();

    const participant = page.locator("#participantSplits .participant-person").first();
    await expect(participant.locator("option").nth(1)).toBeAttached({ timeout: 20000 });
    await participant.selectOption({ index: 1 });
    await page.locator("#participantSplits .participant-share").first().fill("30.00");
    await page.locator("#paymentMethod").selectOption("unpaid");
    await page.locator("#form .actions button:last-child").click();
    await expect(page.locator("#dlg")).not.toBeVisible();

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-dashboard-ready", "true", { timeout: 45000 });
    await openTransactionDetails(page, marker);

    await page.locator("#editActiveTransaction").click();
    await page.locator("#amt").fill("60.00");
    await page.locator("#yourShare").fill("25.00");
    await page.locator("#participantSplits .participant-share").first().fill("35.00");
    await page.locator("#form .actions button:last-child").click();

    const updatedRow = page.locator("#list .item").filter({ hasText: marker });
    await expect(updatedRow).toContainText("₹60.00");
    await expect(page.locator("#balanceDetailDlg")).toBeVisible();

    await page.locator("#deleteActiveTransaction").click();
    await expect(page.locator("#deleteTransactionDlg")).toBeVisible();
    await page.locator("#confirmDeleteTransaction").click();
    await expect(page.locator("#balanceDetailDlg")).not.toBeVisible();
    await expect(page.locator("#list .item").filter({ hasText: marker })).toHaveCount(0);
  });

  test("deletes an unpaid expense and its exclusively linked payable", async ({ page }) => {
    await page.locator("#add").click();
    await page.locator("#desc").fill(marker);
    await page.locator("#amt").fill("75.00");
    await page.locator("#typ").selectOption("Personal");
    await page.locator("#paymentMethod").selectOption("unpaid");
    await page.locator("#createPayable").check();
    await expect(page.locator("#payableFields")).toBeVisible();
    await page.locator("#payableType").selectOption("person");

    const payablePerson = page.locator("#payablePerson");
    await expect(payablePerson.locator("option").nth(1)).toBeAttached({ timeout: 20000 });
    await payablePerson.selectOption({ index: 1 });
    await page.locator("#payableAmount").fill("75.00");
    await page.locator("#form .actions button:last-child").click();
    await expect(page.locator("#dlg")).not.toBeVisible();

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-dashboard-ready", "true", { timeout: 45000 });
    await openTransactionDetails(page, marker);
    await expect(page.locator("#balanceDetailTransactions")).toContainText("Payable");

    await page.locator("#deleteActiveTransaction").click();
    await page.locator("#confirmDeleteTransaction").click();
    await expect(page.locator("#balanceDetailDlg")).not.toBeVisible();
    await expect(page.locator("#list .item").filter({ hasText: marker })).toHaveCount(0);
  });

  test("removes the generated Cash Book movement and refreshes an already-open Cash Book", async ({ page }) => {
    await page.locator("#add").click();
    await page.locator("#desc").fill(marker);
    await page.locator("#amt").fill("12.75");
    await page.locator("#typ").selectOption("Personal");
    await page.locator("#paymentMethod").selectOption("cash");
    await page.locator("#form .actions button:last-child").click();
    await expect(page.locator("#dlg")).not.toBeVisible();

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-dashboard-ready", "true", { timeout: 45000 });

    cashbookPage = await page.context().newPage();
    const authSnapshot = await page.evaluate(() => {
      const authKey = "sb-magxbczgrxeypryjborr-auth-token";
      const raw = sessionStorage.getItem(authKey) || localStorage.getItem(authKey) || "";
      const session = raw ? JSON.parse(raw) : {};
      const activityKey = session.user?.id ? "payables-tracker:last-activity:" + session.user.id : "";
      return {
        authKey,
        raw,
        activityKey,
        activityValue: activityKey
          ? (sessionStorage.getItem(activityKey) || localStorage.getItem(activityKey) || "")
          : ""
      };
    });
    expect(authSnapshot.raw, "Authenticated session should be available for the Cash Book tab").not.toBe("");
    await cashbookPage.addInitScript(snapshot => {
      try {
        if (snapshot.raw) sessionStorage.setItem(snapshot.authKey, snapshot.raw);
        if (snapshot.activityKey && snapshot.activityValue) {
          sessionStorage.setItem(snapshot.activityKey, snapshot.activityValue);
        }
      } catch {}
    }, authSnapshot);
    await cashbookPage.goto(baseUrl + "/cashbook.html", { waitUntil: "domcontentloaded" });
    await expect(cashbookPage.locator("#accountSelect option")).not.toHaveCount(0, { timeout: 30000 });
    const cashAccountId = await cashbookPage.locator("#accountSelect").evaluate(select => {
      const option = [...(select as HTMLSelectElement).options]
        .find(item => item.textContent?.trim().toLowerCase() === "physical cash");
      return option?.value || "";
    });
    expect(cashAccountId, "Physical Cash account should exist for the test user").not.toBe("");
    await cashbookPage.locator("#accountSelect").selectOption(cashAccountId);
    await expect(cashbookPage.locator("#transactions")).toContainText(marker, { timeout: 30000 });

    // Cash-paid expenses are marked Paid, so include all statuses before opening it.
    await page.locator("#statusF").selectOption("all");
    await openTransactionDetails(page, marker);
    await page.locator("#deleteActiveTransaction").click();
    await page.locator("#confirmDeleteTransaction").click();
    await expect(page.locator("#balanceDetailDlg")).not.toBeVisible();
    await expect(page.locator("#list .item").filter({ hasText: marker })).toHaveCount(0);
    await expect(cashbookPage.locator("#transactions")).not.toContainText(marker, { timeout: 20000 });
  });
});
