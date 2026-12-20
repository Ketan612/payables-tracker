import { test, expect, APIRequestContext } from "@playwright/test";

const expectedEmail = "ketansoni1206@gmail.com";
const expectedUserId = "4c4d16c8-9e68-43fe-981e-d3237bcbc820";
const expectedProjectUrl = "https://magxbczgrxeypryjborr.supabase.co";
const supabaseUrl = process.env.SUPABASE_URL ?? "";
const email = (process.env.TEST_USER_EMAIL ?? "").trim().toLowerCase();
const password = process.env.TEST_USER_PASSWORD ?? "";
const publishableKey = process.env.SUPABASE_ANON_KEY ?? "";

function headers(token: string) {
  return {
    apikey: publishableKey,
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Prefer: "return=representation"
  };
}

async function rows(request: APIRequestContext, token: string, query: string) {
  const response = await request.get(`${supabaseUrl}/rest/v1/bank_accounts?${query}`, {
    headers: headers(token)
  });
  const body = await response.text();
  expect(response.ok(), `Bank account read failed: ${response.status()} ${body}`).toBeTruthy();
  return body ? JSON.parse(body) : [];
}

test("production test account can write and always cleans its own test bank account", async ({ request }) => {
  test.setTimeout(60000);

  // Fail closed: this test is permitted only for the one explicitly approved
  // non-personal production test identity and the known production project.
  expect(supabaseUrl.replace(/\/$/, "")).toBe(expectedProjectUrl);
  expect(email).toBe(expectedEmail);
  expect(password, "TEST_USER_PASSWORD must be configured as a GitHub Actions secret").not.toBe("");
  expect(publishableKey).not.toBe("");

  const signIn = await request.post(
    `${expectedProjectUrl}/auth/v1/token?grant_type=password`,
    {
      headers: { apikey: publishableKey, "Content-Type": "application/json" },
      data: { email, password }
    }
  );
  const signInBody = await signIn.text();
  expect(signIn.ok(), `Test-account sign-in failed: ${signIn.status()} ${signInBody}`).toBeTruthy();
  const session = JSON.parse(signInBody);
  expect(String(session.user?.email ?? "").toLowerCase()).toBe(expectedEmail);
  expect(session.user?.id).toBe(expectedUserId);
  const token = session.access_token as string;
  expect(token).toBeTruthy();

  // Deterministic marker allows cleanup even if the insert response is lost.
  const marker = `E2E-PROD-CLEANUP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const filter = `user_id=eq.${expectedUserId}&account_name=eq.${encodeURIComponent(marker)}`;
  let cleanupError: unknown;

  try {
    expect(await rows(request, token, `select=id&${filter}`)).toEqual([]);

    const insert = await request.post(
      `${expectedProjectUrl}/rest/v1/bank_accounts?select=id,user_id,account_name,account_type`,
      {
        headers: headers(token),
        data: {
          user_id: expectedUserId,
          account_name: marker,
          institution_name: "Automated E2E",
          account_type: "bank",
          notes: "Temporary production E2E record; must be deleted by test cleanup."
        }
      }
    );
    const insertBody = await insert.text();
    expect(insert.ok(), `Test bank-account insert failed: ${insert.status()} ${insertBody}`).toBeTruthy();
    const inserted = JSON.parse(insertBody);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].user_id).toBe(expectedUserId);
    expect(inserted[0].account_name).toBe(marker);

    const visible = await rows(request, token, `select=id,user_id,account_name&${filter}`);
    expect(visible).toHaveLength(1);
    expect(visible[0].id).toBe(inserted[0].id);
  } finally {
    // Delete by both owner and unique marker; never issue an unscoped delete.
    // Retry transient failures, and verify absence after each attempt.
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const deletion = await request.delete(
          `${expectedProjectUrl}/rest/v1/bank_accounts?${filter}`,
          { headers: headers(token), timeout: 15000 }
        );
        const deletionBody = await deletion.text();
        if (!deletion.ok()) {
          cleanupError = new Error(`Cleanup DELETE attempt ${attempt} failed: ${deletion.status()} ${deletionBody}`);
          continue;
        }
        const remaining = await rows(request, token, `select=id&${filter}`);
        if (remaining.length === 0) {
          cleanupError = undefined;
          break;
        }
        cleanupError = new Error(`Cleanup verification attempt ${attempt}: ${remaining.length} test record(s) remain.`);
      } catch (error) {
        cleanupError = error;
      }
    }
  }

  if (cleanupError) throw cleanupError;
});
