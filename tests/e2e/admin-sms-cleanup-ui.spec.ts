import { test, expect, Page } from "@playwright/test";

const email = process.env.ADMIN_USER_EMAIL!;
const password = process.env.ADMIN_USER_PASSWORD!;
const captureRef = process.env.GITHUB_RUN_ID!;

async function signIn(page: Page) {
  await page.goto("/");
  await expect(page.locator("#loginForm")).toBeVisible();
  await page.locator("#loginEmail").fill(email);
  await page.locator("#loginPassword").fill(password);
  await page.locator("#loginForm button[type=submit]").click();
  await expect(page.locator("#welcomeMessage")).toContainText(/.+/, { timeout: 30000 });
}

test.use({ serviceWorkers: "block", screenshot: "off", video: "off", trace: "off" });

test("admin SMS cleanup search, exact selection, validation and cancel are safe", async ({ page }) => {
  if (!email || !password || !captureRef) throw new Error("ADMIN_USER_EMAIL, ADMIN_USER_PASSWORD and GITHUB_RUN_ID are required.");
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await signIn(page);
  await page.goto("/sms-admin-cleanup.html");
  await expect(page.locator("#email")).toHaveText(email.trim().toLowerCase(), { timeout: 30000 });
  await page.locator("#query").fill(captureRef);
  await page.locator("#search").click();
  await expect(page.locator("#status")).toContainText(/matching capture record/i);
  const result = page.locator(".result").filter({ hasText: captureRef });
  await expect(result).toHaveCount(1);
  await result.locator("button[data-id]").click();
  await expect(page.locator("#detail")).toBeVisible();
  await expect(page.locator("#detailBody")).toContainText(captureRef);
  await expect(page.locator("#delete")).toBeEnabled();
  await page.locator("#reason").fill("short");
  await page.locator("#delete").click();
  await expect(page.locator("#deleteStatus")).toContainText("between 10 and 500");
  await page.locator("#reason").fill("E2E cancellation safety check");
  page.once("dialog", dialog => dialog.dismiss());
  await page.locator("#delete").click();
  await expect(page.locator("#detail")).toBeVisible();
  expect(errors).toEqual([]);
});
