import { test, expect, Page } from "@playwright/test";

const email = process.env.TEST_USER_EMAIL!;
const password = process.env.TEST_USER_PASSWORD!;
const productionUrl = "https://payables-tracker-ten.vercel.app";

async function signIn(page: Page) {
  await page.goto("/");
  await expect(page.locator("#loginForm")).toBeVisible();
  await page.locator("#loginEmail").fill(email);
  await page.locator("#loginPassword").fill(password);
  await page.locator("#loginForm button[type=submit]").click();
  await expect(page.locator("#welcomeMessage")).toContainText(/.+/, { timeout: 30000 });
  await expect(page.locator("html")).toHaveAttribute("data-dashboard-ready", "true", { timeout: 45000 });
}

test.describe("production read-only smoke", () => {
  test.beforeAll(() => {
    if (!email || !password) throw new Error("TEST_USER_EMAIL and TEST_USER_PASSWORD repository secrets are required.");
  });

  test("dashboard and Cash Book load without issuing database writes", async ({ page }, testInfo) => {
    const blockedWrites: string[] = [];
    const pageErrors: string[] = [];

    // Fail closed for every PostgREST mutation, including RPC calls. Auth's
    // password-token exchange is intentionally outside /rest/v1 and is allowed.
    await page.route("**/rest/v1/**", async route => {
      const method = route.request().method().toUpperCase();
      if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        blockedWrites.push(method + " " + route.request().url());
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    });
    page.on("pageerror", error => pageErrors.push(error.message));

    await signIn(page);
    await expect(page.locator("#totalPayables")).toBeVisible();
    await expect(page.locator("#totalCardOutstanding")).toBeVisible();
    await expect(page.locator("#bankAccounts")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("production-dashboard-readonly.png"), fullPage: true });

    await page.goto("/cashbook.html");
    await expect(page.locator("#signedInEmail")).toContainText(new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
    await expect(page.locator("#accountSelect option")).not.toHaveCount(0, { timeout: 30000 });
    await expect(page.locator("#transactions")).toBeVisible();
    await expect(page.locator("#closing")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("production-cashbook-readonly.png"), fullPage: true });

    expect(blockedWrites, "The smoke test attempted a blocked database mutation").toEqual([]);
    expect(pageErrors, "The app raised uncaught browser errors").toEqual([]);
  });
});
