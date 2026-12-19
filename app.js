const SUPABASE_URL = "https://magxbczgrxeypryjborr.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_o3SjG1KCygJ99RuamTJdsQ_RIkHJ-gX";

const supabaseClient = window.supabase.createClient(
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY,
  { auth: { storageKey: "sb-magxbczgrxeypryjborr-auth-token", storage: window.payablesAuthStorage(), persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }
);
const K = "payables-v1";

const seed = [
  {id:"emi",desc:"Loan EMI",amt:21746,typ:"Personal",cat:"Loan / EMI",mon:"October 2026",st:"Pending",note:"Provisional — verify payment status."},
  {id:"som",desc:"Somnath",amt:2497,typ:"Personal",cat:"Other",mon:"October 2026",st:"Pending"},
  {id:"amz",desc:"Amazon Pay ICICI uncovered",amt:626,typ:"Personal",cat:"Credit card",mon:"October 2026",st:"Pending"},
  {id:"icloud",desc:"iCloud",amt:219,typ:"Personal",cat:"Subscription",mon:"October 2026",st:"Pending"},
  {id:"axis-p",desc:"Axis card — personal",amt:6975.89,typ:"Personal",cat:"Credit card",mon:"October 2026",st:"Pending",note:"Calculated from supplied transaction list; ₹12 overall adjustment is separate."},
  {id:"axis-c",desc:"Axis card — common",amt:3401.21,typ:"Common",cat:"Credit card",mon:"October 2026",st:"Pending",note:"After ₹29.32 surcharge credit."},
  {id:"axis-adj",desc:"Axis overall adjustment",amt:12,typ:"Personal",cat:"Credit card",mon:"October 2026",st:"Pending",note:"Deduct once; allocation to confirm."},
  {id:"nov-common",desc:"Amazon Pay ICICI common expense",amt:1730,typ:"Common",cat:"Credit card",mon:"November 2026",st:"Pending",note:"November expense, not card issuer payment."}
];

let rows;
// ==========================================
// Shared expense participants
// ==========================================

let people = [];
let accounts = [];
let expenseCategories = [];
let transactionSplits = [];
let transactionSettlements = [];
let transactionCreateInProgress = false;
let settlements = [];
let transactionsLoadVersion = 0;
let transactionSplitsLoadVersion = 0;
let transactionSettlementsLoadVersion = 0;

async function loadPeople() {
  const userId = currentUserId;

  if (!userId) {
    people = [];
    renderPeople();
    return;
  }

  const { data, error } = await supabaseClient
    .from("people")
    .select("id, name, phone, notes")
    .eq("user_id", userId)
    .order("name", { ascending: true });

  if (currentUserId !== userId) return;

  if (error) {
    console.error("Failed to load people:", error);
    alert("Could not load people: " + error.message);
    people = [];
    renderPeople();
    return;
  }

  people = data || [];
  renderPeople();
}

try {
  rows = JSON.parse(localStorage.getItem(K)) || seed;
} catch {
  rows = seed;
}
async function loadTransactionSplits() {
  const requestVersion = ++transactionSplitsLoadVersion;
  const userId = currentUserId;

  if (!userId) {
    if (requestVersion !== transactionSplitsLoadVersion) return;
    transactionSplits = [];
    return;
  }

  const { data, error } = await supabaseClient
    .from("transaction_splits")
    .select(`
      id,
      transaction_id,
      person_id,
      participant_label,
      share_amount,
      is_current_user,
      amount_settled,
      balance_direction
    `)
    .eq("user_id", userId);

  if (currentUserId !== userId || requestVersion !== transactionSplitsLoadVersion) return;

  if (error) {
    console.error("Failed to load transaction splits:", error);
    transactionSplits = [];
    alert("Could not load shared expense details: " + error.message);
    return;
  }

  transactionSplits = data || [];
}
async function loadTransactionSettlements() {
  const requestVersion = ++transactionSettlementsLoadVersion;
  const userId = currentUserId;

  if (!userId) {
    if (requestVersion !== transactionSettlementsLoadVersion) return;
    transactionSettlements = [];
    settlements = [];
    return;
  }

  const loadLedger = (includeLegacyId = true) =>
    supabaseClient
      .from("settlements")
      .select(`
        id,
        transaction_id,
        split_id,
        person_id,
        amount,
        settlement_date,
        direction,
        payment_method,
        account_id,
        reference_note,
        ${includeLegacyId ? "legacy_transaction_settlement_id," : ""}
        created_at
      `)
      .eq("user_id", userId)
      .order("settlement_date", { ascending: false })
      .order("created_at", { ascending: false });

  const [legacyResult, initialLedgerResult] = await Promise.all([
    supabaseClient
      .from("transaction_settlements")
      .select(`
        id,
        transaction_id,
        split_id,
        payable_transaction_id,
        settlement_type,
        amount,
        settlement_date,
        notes,
        is_opening_balance,
        created_at
      `)
      .eq("user_id", userId)
      .order("settlement_date", { ascending: false })
      .order("created_at", { ascending: false }),

    loadLedger(true)
  ]);

  if (currentUserId !== userId || requestVersion !== transactionSettlementsLoadVersion) return;

  if (legacyResult.error) {
    console.error(
      "Failed to load legacy settlement history:",
      legacyResult.error
    );
    transactionSettlements = [];
    settlements = [];
    alert(
      "Could not load legacy settlement history: " +
      legacyResult.error.message
    );
    return;
  }

  let ledgerResult = initialLedgerResult;

  // Before migration, retry without the not-yet-created column.
  if (
    ledgerResult.error &&
    ledgerResult.error.message?.includes(
      "legacy_transaction_settlement_id"
    ) &&
    (
      ledgerResult.error.code === "42703" ||
      ledgerResult.error.code === "PGRST204" ||
      ledgerResult.error.message.toLowerCase().includes("schema cache") ||
      ledgerResult.error.message.toLowerCase().includes("does not exist")
    )
  ) {
    console.warn(
      "Settlement migration column not found. Retrying without it."
    );

    ledgerResult = await loadLedger(false);

    if (!ledgerResult.error) {
      ledgerResult.data = (ledgerResult.data || []).map(item => ({
        ...item,
        legacy_transaction_settlement_id: null
      }));
    }
  }

  if (currentUserId !== userId || requestVersion !== transactionSettlementsLoadVersion) return;

  if (ledgerResult.error) {
    console.error(
      "Failed to load settlement ledger:",
      ledgerResult.error
    );
    transactionSettlements = [];
    settlements = [];
    alert(
      "Could not load settlement ledger: " +
      ledgerResult.error.message
    );
    return;
  }

  transactionSettlements = legacyResult.data || [];
  settlements = ledgerResult.data || [];

  // Refresh an open transaction detail view when settlement history arrives late.
  if (activeDetailsTransactionId && $("#balanceDetailDlg")?.open) {
    const activeTransaction = rows.find(row => row.id === activeDetailsTransactionId);
    if (activeTransaction) {
      showTransactionDetails(activeTransaction, {
        returnToCardId: activeDetailsReturnCardId,
        hideBackButton: activeDetailsHideBackButton
      });
    }
  }
}
async function loadAccounts() {
  const userId = currentUserId;

  if (!userId) {
    accounts = [];
    transactionSplits = [];
    return;
  }
  
  const { data, error } = await supabaseClient
    .from("bank_accounts")
    .select("id, account_name, account_type")
    .eq("user_id", userId)
    .eq("is_active", true)
    .order("account_name", { ascending: true });

  if (currentUserId !== userId) return;

  if (error) {
    console.error("Failed to load accounts:", error);
    alert("Could not load accounts: " + error.message);
    accounts = [];
    return;
  }

  accounts = data || [];
}
function getPhysicalCashAccountId() {
  return accounts.find(account =>
    account.account_type === "cash" &&
    account.account_name.trim().toLowerCase() === "physical cash"
  )?.id || null;
}
function renderCategoryOptions(selectedValue = $("#cat")?.value) {
  const select = $("#cat");
  if (!select) return;
  const selected = selectedValue || "";
  select.innerHTML = "";
  expenseCategories.forEach(category => {
    const option = document.createElement("option");
    option.value = category.name;
    option.textContent = category.name;
    select.appendChild(option);
  });
  if (selected && !expenseCategories.some(category => category.name === selected)) {
    const legacyOption = document.createElement("option");
    legacyOption.value = selected;
    legacyOption.textContent = selected;
    select.appendChild(legacyOption);
  }
  if (selected) select.value = selected;
  else if (expenseCategories.some(category => category.name === "Other")) select.value = "Other";
}
function renderCategoryList() {
  const container = $("#categoryList");
  if (!container) return;
  container.innerHTML = expenseCategories.length
    ? expenseCategories.map(category => `
        <div class="category-list-row">
          <span>${safe(category.name)}</span>
          <span class="hint">${category.is_default ? "Default" : "Custom"}</span>
          ${category.is_default ? "" : `<button type="button" class="secondary category-edit-button" data-edit-category="${category.id}" aria-label="Edit ${safe(category.name)}">Edit</button>`}
        </div>
      `).join("")
    : '<p class="hint">No categories available yet.</p>';

  container.querySelectorAll("[data-edit-category]").forEach(button => {
    button.addEventListener("click", async () => {
      const userId = currentUserId;
      const category = expenseCategories.find(item => item.id === button.dataset.editCategory);
      if (!userId || !category || category.is_default) return;
      const requestedName = window.prompt("Rename custom category", category.name);
      if (requestedName === null) return;
      const name = requestedName.trim().replace(/\s+/g, " ");
      if (name.length < 2 || name.length > 40) {
        alert("Category name must be between 2 and 40 characters.");
        return;
      }
      const result = await supabaseClient.rpc("rename_expense_category", {
        p_category_id: category.id,
        p_name: name
      });
      if (currentUserId !== userId) return;
      if (result.error) {
        if (result.error.code === "23505") return alert("This category already exists.");
        console.error("Category rename failed:", result.error);
        return alert("Could not rename category: " + result.error.message);
      }
      const selected = $("#cat")?.value;
      await loadCategories();
      if (selected === category.name) $("#cat").value = name;
    });
  });
}
async function loadCategories() {
  const userId = currentUserId;
  if (!userId) {
    expenseCategories = [];
    renderCategoryOptions("");
    renderCategoryList();
    return;
  }
  const { data, error } = await supabaseClient
    .from("expense_categories")
    .select("id, name, is_default")
    .eq("user_id", userId)
    .order("is_default", { ascending: false })
    .order("name", { ascending: true });
  if (currentUserId !== userId) return;
  if (error) throw error;
  expenseCategories = data || [];
  renderCategoryOptions($("#cat")?.value || "Other");
  renderCategoryList();
}
function populatePaymentDropdowns() {
  const method = $("#paymentMethod").value;

  // Dataset refreshes can finish after the user has already opened the
  // transaction dialog and selected a funding source. Preserve valid choices
  // when rebuilding options so a late refresh cannot silently clear them.
  const previousSelections = {
    paymentAccount: $("#paymentAccount").value,
    payableAccount: $("#payableAccount").value,
    paymentCard: $("#paymentCard").value,
    payableCard: $("#payableCard").value,
    payablePerson: $("#payablePerson").value
  };

  const sourceAccounts = accounts.filter(
    account => account.account_type === method
  );

  const accountOptions = (items, labelField) =>
    items.map(item =>
      `<option value="${safe(item.id)}">${safe(item[labelField])}</option>`
    ).join("");

  const rebuildSelect = (selector, placeholder, items, labelField, previousValue) => {
    const select = $(selector);
    select.innerHTML =
      `<option value="">${placeholder}</option>` +
      accountOptions(items, labelField);

    if (previousValue && items.some(item => item.id === previousValue)) {
      select.value = previousValue;
    }
  };

  rebuildSelect("#paymentAccount", "Select account", sourceAccounts, "account_name", previousSelections.paymentAccount);
  rebuildSelect("#payableAccount", "Select account / fund", accounts, "account_name", previousSelections.payableAccount);
  rebuildSelect("#paymentCard", "Select card", cards, "name", previousSelections.paymentCard);
  rebuildSelect("#payableCard", "Select card", cards, "name", previousSelections.payableCard);
  rebuildSelect("#payablePerson", "Select person", people, "name", previousSelections.payablePerson);
}
function updateDefaultPayableAmount() {
  if (!$("#createPayable").checked) return;

  const method = $("#paymentMethod").value;

  // Credit-card purchases always create a payable for the full amount.
  // Shared expenses paid by other methods default to your own share.
  const amount = method === "credit_card"
    ? Number($("#amt").value) || 0
    : $("#typ").value === "Shared"
      ? Number($("#yourShare").value) || 0
      : Number($("#amt").value) || 0;

  const payableAmount = $("#payableAmount");

  if (!payableAmount.dataset.manuallyEdited) {
    payableAmount.value = amount > 0 ? amount.toFixed(2) : "";
  }
}

function updatePaymentFields() {
  const method = $("#paymentMethod").value;
  const payableCheckbox = $("#createPayable");

  // Credit-card purchases automatically require a payable.
  if (method === "credit_card") {
    payableCheckbox.checked = true;
    payableCheckbox.disabled = true;
    payableCheckbox.dataset.autoChecked = "true";

    // Credit-card payable must equal the full purchase amount.
    $("#payableAmount").dataset.manuallyEdited = "";
    $("#payableAmount").value =
      (Number($("#amt").value) || 0).toFixed(2);
  } else {
    payableCheckbox.disabled = false;

    // Remove the payable that was automatically enabled by Credit Card.
    if (payableCheckbox.dataset.autoChecked === "true") {
      payableCheckbox.checked = false;
      payableCheckbox.dataset.autoChecked = "";
    }
  }

  const createPayable =
    payableCheckbox.checked || method === "credit_card";

  const payableType = $("#payableType").value;

  // Bank and wallet payments are tied to their selected funding account.
  $("#paymentAccountField").hidden = !["bank", "wallet"].includes(method);

  // Only Credit Card requires card selection.
  $("#paymentCardField").hidden =
    method !== "credit_card";

  $("#payableFields").hidden = !createPayable;

  // Card destination is automatic for credit-card purchases.
  $("#payableType").closest("label").hidden =
    method === "credit_card";

  $("#payablePersonField").hidden =
    !createPayable ||
    method === "credit_card" ||
    payableType !== "person";

  $("#payableAccountField").hidden =
    !createPayable ||
    method === "credit_card" ||
    payableType !== "account";

  $("#payableCardField").hidden =
    !createPayable ||
    method === "credit_card" ||
    payableType !== "credit_card";
}

const $ = s => document.querySelector(s);
// ==========================================
// People management
// ==========================================



function renderPeople() {
  const container = $("#peopleList");
  if (!container) return;

  container.innerHTML = people.length
    ? `
      <div class="people-simple-list">
        ${people.map(person => {
          const balance = getPersonOutstandingSummary(person.id);
          const netClass = balance.net > 0.005
            ? "positive"
            : balance.net < -0.005
              ? "negative"
              : "zero";

          const netSign = balance.net > 0.005
            ? "+"
            : balance.net < -0.005
              ? "−"
              : "";

          return `
            <div class="people-simple-row">
              <button
                type="button"
                class="people-simple-open"
                data-person-open="${safe(person.id)}"
              >
                <strong>${safe(person.name)}</strong>
                <span class="people-simple-net ${netClass}">
                  ${netSign}${fmt(Math.abs(balance.net))}
                </span>
              </button>

              <button
                type="button"
                class="people-edit-button"
                data-person-edit="${safe(person.id)}"
              >
                Edit
              </button>
            </div>
          `;
        }).join("")}
      </div>
    `
    : '<p class="hint">No people added yet.</p>';
}


function openPersonDialog(person = null) {
  $("#personFormTitle").textContent =
    person ? "Edit person" : "Add person";

  $("#personId").value = person?.id || "";
  $("#personName").value = person?.name || "";
  $("#personPhone").value = person?.phone || "";
  $("#personNotes").value = person?.notes || "";

  $("#personDlg").showModal();
}

$("#addPerson").addEventListener("click", () => {
  if (!currentUserId) {
    alert("Please log in before adding a person.");
    return;
  }

  openPersonDialog();
});

$("#cancelPerson").addEventListener("click", () => {
  $("#personDlg").close();
});

$("#peopleList").addEventListener("click", event => {
  const editButton = event.target.closest("[data-person-edit]");

  if (editButton) {
    const person = people.find(
      item => item.id === editButton.dataset.personEdit
    );

    if (person) openPersonDialog(person);
    return;
  }

  const openButton = event.target.closest("[data-person-open]");

  if (openButton) {
    openPersonLedger(openButton.dataset.personOpen);
  }
});

$("#personForm").addEventListener("submit", async event => {
  event.preventDefault();

  const userId = currentUserId;

  if (!userId) {
    alert("Please log in before saving a person.");
    return;
  }

  const personId = $("#personId").value;
  const name = $("#personName").value.trim();
  const phone = $("#personPhone").value.trim();
  const notes = $("#personNotes").value.trim();

  if (!name) {
    alert("Please enter the person's name.");
    return;
  }

  const payload = {
    name,
    phone: phone || null,
    notes: notes || null
  };

  try {
    let result;

    if (personId) {
      result = await supabaseClient
        .from("people")
        .update(payload)
        .eq("id", personId)
        .eq("user_id", userId)
        .select("id")
        .single();
    } else {
      result = await supabaseClient
        .from("people")
        .insert({
          ...payload,
          user_id: userId
        })
        .select("id")
        .single();
    }

    if (currentUserId !== userId) return;

    if (result.error) {
      console.error("People save failed:", result.error);
      alert("Could not save person: " + result.error.message);
      return;
    }

    $("#personDlg").close();
    $("#personForm").reset();

    await loadPeople();
    populatePaymentDropdowns();

    alert(personId ? "Person updated successfully." : "Person added successfully.");

  } catch (error) {
    console.error("Unexpected people save error:", error);
    alert("Unable to save person. Please try again.");
  }
});


// Bank account dialog CRUD (the markup existed but had no event handlers).
$("#addBankAccount").addEventListener("click", () => {
  if (!currentUserId) return alert("Please log in before adding a bank account.");
  $("#bankAccountFormTitle").textContent = "Add bank account";
  $("#bankAccountId").value = "";
  $("#bankAccountForm").reset();
  $("#bankAccountType").value = "bank";
  $("#bankAccountDlg").showModal();
});
$("#cancelBankAccount").addEventListener("click", () => $("#bankAccountDlg").close());
$("#bankAccountForm").addEventListener("submit", async event => {
  event.preventDefault();
  const userId = currentUserId;
  if (!userId) return alert("Please log in before saving a bank account.");
  const name = $("#bankAccountName").value.trim();
  const lastFour = $("#bankLastFour").value.trim();
  if (!name) return alert("Please enter an account name.");
  if (lastFour && !/^\d{4}$/.test(lastFour)) return alert("Last four digits must contain exactly four numbers.");
  const payload = {
    account_name: name,
    institution_name: $("#bankInstitution").value.trim() || null,
    account_type: $("#bankAccountType").value || "bank",
    last_four: lastFour || null,
    notes: $("#bankAccountNotes").value.trim() || null,
    is_active: true
  };
  try {
    const result = $("#bankAccountId").value
      ? await supabaseClient.from("bank_accounts").update(payload).eq("id", $("#bankAccountId").value).eq("user_id", userId).select("id").single()
      : await supabaseClient.from("bank_accounts").insert({ ...payload, user_id: userId }).select("id").single();
    if (currentUserId !== userId) return;
    if (result.error) return alert("Could not save bank account: " + result.error.message);
    $("#bankAccountDlg").close();
    $("#bankAccountForm").reset();
    await loadAccounts();
    populatePaymentDropdowns();
  } catch (error) {
    console.error("Unexpected bank account save error:", error);
    alert("Unable to save bank account. Please try again.");
  }
});

$("#manageCategories").addEventListener("click", () => {
  renderCategoryList();
  $("#categoriesDlg").showModal();
});
$("#cancelCategories").addEventListener("click", () => $("#categoriesDlg").close());
$("#categoryForm").addEventListener("submit", async event => {
  event.preventDefault();
  const userId = currentUserId;
  if (!userId) return alert("Please log in before adding a category.");
  const name = $("#newCategoryName").value.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 40) {
    return alert("Category name must be between 2 and 40 characters.");
  }
  const result = await supabaseClient
    .from("expense_categories")
    .insert({ user_id: userId, name, is_default: false })
    .select("id, name, is_default")
    .single();
  if (currentUserId !== userId) return;
  if (result.error) {
    if (result.error.code === "23505") return alert("This category already exists.");
    console.error("Category save failed:", result.error);
    return alert("Could not add category: " + result.error.message);
  }
  await loadCategories();
  $("#cat").value = result.data.name;
  $("#newCategoryName").value = "";
  $("#categoriesDlg").close();
});
$("#paymentMethod").addEventListener("change", () => {
  populatePaymentDropdowns();
  updatePaymentFields();
});

$("#createPayable").addEventListener("change", () => {
  $("#payableAmount").dataset.manuallyEdited = "";
  updateDefaultPayableAmount();
  updatePaymentFields();
});

$("#payableAmount").addEventListener("input", () => {
  $("#payableAmount").dataset.manuallyEdited = "true";
});

$("#payableType").addEventListener("change", updatePaymentFields);


const fmt = n =>
  "₹" + Number(n).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

const pending = x =>
  !["Paid", "Settled", "Cancelled", "Received"].includes(x.st);

function todayDate() {
  const now = new Date();

  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0")
  ].join("-");
}

function monthLabel(x) {
  if (!x.transactionDate) return x.mon || "Unspecified";

  const [year, month, day] = x.transactionDate.split("-").map(Number);

  return new Date(year, month - 1, day).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric"
  });
}

function save() {
  localStorage.setItem(K, JSON.stringify(rows));
  render();
}

function safe(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}
async function loadTransactions() {
  const requestVersion = ++transactionsLoadVersion;
  const userId = currentUserId;

  if (!userId) {
    if (requestVersion !== transactionsLoadVersion) return;
    rows = [];
    render();
    return;
  }

  try {
    const { data, error } = await supabaseClient
      .from("transactions")
      .select("*")
      .eq("user_id", userId)
      .order("transaction_date", { ascending: false });

    if (currentUserId !== userId || requestVersion !== transactionsLoadVersion) return;

    if (error) {
      console.error("Failed to load transactions:", error);
      rows = [];
      render();
      alert("Could not load cloud transactions: " + error.message);
      return;
    }

    
rows = (data || []).map(x => ({
  id: x.id,
  desc: x.title,
  amt: Number(x.amount),
  transactionDate: x.transaction_date,
  due: x.due_date || "",

  typ: (
    x.transaction_kind === "shared_expense" ||
    (
      x.transaction_kind === "expense" &&
      x.expense_context === "shared"
    )
  )
    ? "Shared"
    : x.expense_scope === "common"
      ? "Common"
      : "Personal",

  cat: x.category,

  st: {
    pending: "Pending",
    partially_paid: "Partially Paid",
    paid: "Paid",
    received: "Received",
    settled: "Settled",
    cancelled: "Cancelled"
  }[x.status] || x.status,

  rawStatus: x.status,
  note: x.notes || "",

  // Transaction relationship
  transactionKind: x.transaction_kind,
  relatedTransactionId: x.related_transaction_id,

  // Expense classification
  expenseContext: x.expense_context,
  expenseScope: x.expense_scope,

  // Payment source
  paymentMethod: x.payment_method,
  paymentAccountId: x.payment_account_id,
  paymentCardId: x.payment_card_id,
  payerType: x.payer_type,

  // Payable destination
  payableToType: x.payable_to_type,
  payableToPersonId: x.payable_to_person_id,
  payableToAccountId: x.payable_to_account_id,
  payableToCardId: x.payable_to_card_id,

  // Counterparty
  counterpartyPersonId: x.counterparty_person_id,

  // Carry-forward / accounting
  isCarriedForward: x.is_carried_forward,
  carriedFromMonth: x.carried_from_month,
  accountingCycle: x.accounting_cycle
}));

    render();

  } catch (error) {
    if (currentUserId !== userId || requestVersion !== transactionsLoadVersion) return;

    console.error("Unexpected transaction loading error:", error);
    rows = [];
    render();

    alert("Unable to load transactions. Please check your connection and try again.");
  }
}
function render() {
  const m = $("#monthF").value;
  const t = $("#typeF").value;
  const selectedStatus = $("#statusF").value;
  // "Pending" is the outstanding-work view: include both unpaid and
  // partially-paid records. "All statuses" removes the status restriction.
  const matchesStatus = x =>
    selectedStatus === "all" ||
    (selectedStatus === "Pending" && pending(x)) ||
    (selectedStatus !== "Pending" && x.st === selectedStatus);

  const linkedExpenseIds = new Set(
    rows
      .filter(x =>
        x.transactionKind === "payable" &&
        x.relatedTransactionId
      )
      .map(x => x.relatedTransactionId)
  );

  const a = rows.filter(x =>
    !(
      x.transactionKind === "payable" &&
      x.relatedTransactionId
    ) &&
    (m === "all" || monthLabel(x) === m) &&
    (t === "all" || x.typ === t) &&
    matchesStatus(x)
  );
  
  $("#list").innerHTML = a.length
    ? a.map(x => `
      <div class="item">
        <div>
          <b>${safe(x.desc)}</b>
          <small>
            ${safe(monthLabel(x))} · ${safe(x.typ)} · ${safe(x.cat)}
            ${x.transactionKind === "payable" ? " · Payable" : ""}
          </small>
          <small>${safe(x.st)} ${x.note ? "· " + safe(x.note) : ""}</small>
        </div>

        <div class="right">
          <strong>${fmt(x.amt)}</strong><br>

          <button class="edit" data-details="${safe(x.id)}">Details</button>

            ${pending(x) && x.transactionKind === "payable"
            ? `<button
                type="button"
                class="paid"
                data-settle-type="payable"
                data-settle-id="${safe(x.id)}"
              >Record Payment</button>`
            : pending(x) &&
              !linkedExpenseIds.has(x.id) &&
              !transactionSplits.some(split => split.transaction_id === x.id) &&
              x.transactionKind !== "payable" &&
              x.typ !== "Shared"
                ? `<button class="paid" data-paid="${safe(x.id)}">Paid</button>`
                : ""}
        </div>
      </div>
    `).join("")
    : "<p>No records in this view.</p>";

  
  
// Exclude master expenses linked to payables from pending totals.
const pendingForTotals = rows.filter(x =>
  pending(x) &&
  !(
    ["expense", "shared_expense"].includes(x.transactionKind) &&
    linkedExpenseIds.has(x.id)
  )
);

const p = pendingForTotals
  .filter(x => x.typ === "Personal")
  .reduce((v, x) => v + x.amt, 0);

const c = pendingForTotals
  .filter(x => x.typ === "Common")
  .reduce((v, x) => v + x.amt, 0);

const shared = pendingForTotals
  .filter(x => x.typ === "Shared")
  .reduce((v, x) => v + x.amt, 0);

$("#p").textContent = fmt(p);
$("#c").textContent = fmt(c);
$("#t").textContent = fmt(p + c + shared);


// 1. Total receivables: remaining amount people owe you.
const totalReceivables = transactionSplits
  .filter(x =>
    x.balance_direction === "person_owes_user" &&
    !x.is_current_user
  )
  .reduce((total, x) =>
    total + Math.max(
      0,
      Number(x.share_amount || 0) -
      Number(x.amount_settled || 0)
    ), 0);


// 2. Total payables: pending payable transactions.
const payableRows = rows.filter(x =>
  x.transactionKind === "payable" &&
  getPayableOutstanding(x) > 0.005
);

const participantPayables = transactionSplits.filter(x =>
  x.balance_direction === "user_owes_person" &&
  !x.is_current_user
);

const participantPayableTotal = participantPayables.reduce(
  (total, x) => total + getReceivableOutstanding(x),
  0
);

const linkedPayableTotal = payableRows.reduce(
  (total, x) => total + getPayableOutstanding(x),
  0
);

const totalPayables = linkedPayableTotal + participantPayableTotal;

const totalCardOutstanding = payableRows
  .filter(x => x.payableToType === "credit_card")
  .reduce(
    (total, x) => total + getPayableOutstanding(x),
    0
  );


// 4. Expenses created in the current month.
// Count master expenses only, not their linked payable transactions.
const currentMonth = todayDate().slice(0, 7);

const totalExpensesThisMonth = rows
  .filter(x =>
    ["expense", "shared_expense"].includes(x.transactionKind) &&
    x.transactionDate &&
    x.transactionDate.slice(0, 7) === currentMonth
  )
  .reduce((total, x) => total + x.amt, 0);


// Update dashboard cards.
$("#totalReceivables").textContent = fmt(totalReceivables);
$("#totalPayables").textContent = fmt(totalPayables);
$("#totalCardOutstanding").textContent = fmt(totalCardOutstanding);

$("#bankBalance small").textContent = "TOTAL EXPENSES THIS MONTH";
$("#totalBankBalance").textContent = fmt(totalExpensesThisMonth);
}

function showBalanceDetails(title, items, summary) {
  $("#balanceDetailDlg").classList.remove("person-ledger-open");
  balanceDetailView = { title, items, summary };

  $("#balanceDetailTitle").textContent = title;
  $("#balanceDetailHeaderActions").innerHTML = "";
  $("#balanceDetailSummary").textContent = summary;
  
  $("#balanceDetailTransactions").innerHTML = items.length
    ? items.map((item, index) => `
        <div class="item"
             data-item-index="${index}"
             style="cursor:pointer">
          <div>
            <b>${safe(item.title)}</b>
            <small>${safe(item.subtitle || "")}</small>
          </div>
          <div class="right">
            <strong>${fmt(item.amount)}</strong>
          </div>
        </div>
      `).join("")
    : "<p>No transactions found.</p>";

  $("#balanceDetailDlg").showModal();
}


// Stores the currently displayed balance list for the Back action.
let balanceDetailView = null;
let activeDetailsTransactionId = null;
let activeDetailsReturnCardId = null;
let activeDetailsHideBackButton = false;
let transactionMutationInProgress = false;
let pendingDeleteTransactionId = null;

function getReceivableOutstanding(split) {
  return Math.max(
    0,
    Number(split.share_amount || 0) -
    Number(split.amount_settled || 0)
  );
}

function getPayableSettled(payableId) {
  return transactionSettlements
    .filter(x =>
      x.settlement_type === "payable" &&
      x.payable_transaction_id === payableId
    )
    .reduce((total, x) => total + Number(x.amount || 0), 0);
}

function getPayableOutstanding(payable) {
  return Math.max(
    0,
    Number(payable.amt || 0) - getPayableSettled(payable.id)
  );
}
function getPersonLedger(personId) {
  const receivables = transactionSplits
    .filter(split =>
      split.person_id === personId &&
      split.balance_direction === "person_owes_user" &&
      !split.is_current_user
    )
    .map(split => {
      const master = rows.find(
        transaction => transaction.id === split.transaction_id
      );

      const original = Number(split.share_amount || 0);
      const settled = Number(split.amount_settled || 0);

      return {
        sourceType: "receivable",
        sourceId: split.id,
        masterId: split.transaction_id,
        title: master?.desc || "Shared expense",
        date: master?.transactionDate || "",
        original,
        settled,
        outstanding: Math.max(0, original - settled)
      };
    });

  const sharedPayables = transactionSplits
    .filter(split =>
      split.person_id === personId &&
      split.balance_direction === "user_owes_person" &&
      !split.is_current_user
    )
    .map(split => {
      const master = rows.find(
        transaction => transaction.id === split.transaction_id
      );

      const original = Number(split.share_amount || 0);
      const settled = Number(split.amount_settled || 0);

      return {
        sourceType: "participant_payable",
        sourceId: split.id,
        masterId: split.transaction_id,
        title: master?.desc || "Shared expense",
        date: master?.transactionDate || "",
        original,
        settled,
        outstanding: Math.max(0, original - settled)
      };
    });

  const directPayables = rows
    .filter(transaction =>
      transaction.transactionKind === "payable" &&
      transaction.payableToType === "person" &&
      transaction.payableToPersonId === personId
    )
    .map(payable => {
      const masterId = payable.relatedTransactionId || payable.id;
      const master = rows.find(x => x.id === masterId) || payable;

      const settled = getPayableSettled(payable.id);

      return {
        sourceType: "payable",
        sourceId: payable.id,
        masterId,
        title: master.desc,
        date: master.transactionDate || payable.transactionDate || "",
        original: Number(payable.amt || 0),
        settled,
        outstanding: getPayableOutstanding(payable)
      };
    });

  return {
    receivables: receivables.filter(x => x.outstanding > 0.005),
    payables: [...sharedPayables, ...directPayables]
      .filter(x => x.outstanding > 0.005)
  };
}

function getPersonOutstandingSummary(personId) {
  const ledger = getPersonLedger(personId);

  const receivable = ledger.receivables.reduce(
    (total, item) => total + item.outstanding,
    0
  );

  const payable = ledger.payables.reduce(
    (total, item) => total + item.outstanding,
    0
  );

  return {
    receivable,
    payable,
    net: receivable - payable
  };
}
let activePersonLedgerId = null;



function openPersonLedger(personId) {
  const person = people.find(x => x.id === personId);

  if (!person) {
    alert("Person could not be found.");
    return;
  }

  activePersonLedgerId = personId;
  $("#balanceDetailDlg").classList.add("person-ledger-open");

  const ledger = getPersonLedger(personId);
  const summary = getPersonOutstandingSummary(personId);

  const netLabel = summary.net > 0.005
    ? `${person.name} owes you`
    : summary.net < -0.005
      ? `You owe ${person.name}`
      : "All balances settled";

  $("#balanceDetailTitle").textContent = person.name;
  $("#balanceDetailHeaderActions").innerHTML = "";

  // Compact person balance summary
  $("#balanceDetailSummary").innerHTML = `
    <div class="person-ledger-summary">
      <div>
        <small>NET OUTSTANDING</small>
        <strong class="${
          summary.net > 0.005
            ? "positive"
            : summary.net < -0.005
              ? "negative"
              : "zero"
        }">
          ${summary.net > 0.005 ? "+" : summary.net < -0.005 ? "−" : ""}
          ${fmt(Math.abs(summary.net))}
        </strong>
        <span>${safe(netLabel)}</span>
      </div>

      <div class="person-ledger-breakdown">
        <div>
          <small>Receivable</small>
          <strong>${fmt(summary.receivable)}</strong>
        </div>
        <div>
          <small>Payable</small>
          <strong>${fmt(summary.payable)}</strong>
        </div>
      </div>
    </div>
  `;

  // Combine receivables and payables into one ledger.
  const items = [
    ...ledger.receivables.map(item => ({
      ...item,
      direction: "receivable",
      actionLabel: "Record Received"
    })),
    ...ledger.payables.map(item => ({
      ...item,
      direction: "payable",
      actionLabel: "Record Payment"
    }))
  ];

  items.sort((a, b) =>
    String(b.date || "").localeCompare(String(a.date || ""))
  );

  $("#balanceDetailTransactions").innerHTML = `
    <div class="person-ledger-table-wrap">
      <div class="person-ledger-table">

        <div class="person-ledger-table-head">
          <span>Transaction</span>
          <span>Amount</span>
          <span>Settled</span>
          <span>Outstanding</span>
          <span>Action</span>
        </div>

        ${
          items.length
            ? items.map(item => `
                <div class="person-ledger-table-row">
              
                  <div class="person-ledger-transaction">
                    <strong>${safe(item.title)}</strong>
                    <button
                      type="button"
                      class="ledger-reference"
                      data-person-master="${safe(item.masterId)}"
                    >
                      View transaction
                    </button>
                  </div>
              
                  <div class="person-ledger-amount" data-label="Amount">
                    ${fmt(item.original)}
                  </div>
              
                  <div class="person-ledger-amount" data-label="Settled">
                    ${fmt(item.settled)}
                  </div>
              
                  <div class="person-ledger-amount ${
                    item.outstanding > 0.005 ? "pending" : ""
                  }" data-label="Net outstanding">
                    ${fmt(item.outstanding)}
                  </div>
              
                  <div class="person-ledger-action" data-label="Action">
                    <button
                      type="button"
                      class="ledger-action ${item.direction}"
                      data-settle-type="${safe(item.sourceType)}"
                      data-settle-id="${safe(item.sourceId)}"
                    >
                      ${item.actionLabel}
                    </button>
                  </div>
              
                </div>
              `).join("")
            : `
              <div class="person-ledger-empty">
                No outstanding transactions.
              </div>
            `
        }

        ${items.length ? `
          <div class="person-ledger-total" role="group" aria-label="Ledger totals">
            <strong class="person-ledger-total-title">Total</strong>
            <div class="person-ledger-total-cell"><span class="person-ledger-total-label">Amount</span><strong>${fmt(items.reduce((sum, item) => sum + item.original, 0))}</strong></div>
            <div class="person-ledger-total-cell"><span class="person-ledger-total-label">Settled</span><strong>${fmt(items.reduce((sum, item) => sum + item.settled, 0))}</strong></div>
            <div class="person-ledger-total-cell"><span class="person-ledger-total-label">Outstanding</span><strong>${fmt(items.reduce((sum, item) => sum + item.outstanding, 0))}</strong></div>
            <span class="person-ledger-total-spacer" aria-hidden="true"></span>
          </div>
        ` : ""}

      </div>
    </div>
  `;

  if (!$("#balanceDetailDlg").open) {
    $("#balanceDetailDlg").showModal();
  }
}
// Open the settlement dialog for one specific obligation.
function openSettlementDialog(type, targetId) {
  let outstanding = 0;
  let title = "";

  if (type === "payable") {
    const payable = rows.find(x =>
      x.id === targetId &&
      x.transactionKind === "payable"
    );

    if (!payable) {
      alert("Payable transaction could not be found.");
      return;
    }

    outstanding = getPayableOutstanding(payable);
    title = payable.desc;

  } else if (
    type === "receivable" ||
    type === "participant_payable"
  ) {
    const split = transactionSplits.find(x =>
      x.id === targetId
    );

    if (!split) {
      alert("Participant record could not be found.");
      return;
    }

    if (
      type === "receivable" &&
      split.balance_direction !== "person_owes_user"
    ) {
      alert("This is not a receivable record.");
      return;
    }

    if (
      type === "participant_payable" &&
      split.balance_direction !== "user_owes_person"
    ) {
      alert("This is not a participant payable record.");
      return;
    }

    outstanding = Math.max(
      0,
      Number(split.share_amount || 0) -
      Number(split.amount_settled || 0)
    );

    const person = people.find(p =>
      p.id === split.person_id
    );

    title = person?.name ||
      split.participant_label ||
      "Participant";

  } else {
    alert("Invalid settlement type.");
    return;
  }

  if (outstanding <= 0.005) {
    alert("This obligation has already been fully settled.");
    return;
  }

  $("#settlementTitle").textContent =
    type === "receivable"
      ? "Record amount received — " + title
      : "Record payment — " + title;

  $("#settlementOutstanding").textContent =
    "Outstanding amount: " + fmt(outstanding);

  $("#settlementTargetId").value = targetId;
  $("#settlementType").value = type;
  $("#settlementAmount").value = outstanding.toFixed(2);
  $("#settlementDate").value = todayDate();
  $("#settlementNotes").value = "";

  const paymentMethod = $("#settlementPaymentMethod");
  const accountSelect = $("#settlementAccount");
  const accountField = $("#settlementAccountField");

  paymentMethod.value = "bank";
  accountSelect.innerHTML =
    '<option value="">Select bank account</option>';

  accounts
    .filter(account =>
      account.account_type === "bank"
    )
    .forEach(account => {
      const option = document.createElement("option");
      option.value = account.id;
      option.textContent = account.account_name;
      accountSelect.appendChild(option);
    });

  const isBank = paymentMethod.value === "bank";
  accountField.hidden = !isBank;
  accountSelect.required = isBank;

  $("#settlementDlg").showModal();
}

// Cancel settlement.
$("#cancelSettlement").addEventListener("click", () => {
  $("#settlementDlg").close();
});

// Show bank account selection only for bank settlements.
$("#settlementPaymentMethod").addEventListener("change", () => {
  const isBank = $("#settlementPaymentMethod").value === "bank";

  $("#settlementAccountField").hidden = !isBank;
  $("#settlementAccount").required = isBank;
});

// Save settlement through the database RPC.
$("#settlementForm").addEventListener("submit", async event => {
  event.preventDefault();

  const userId = currentUserId;

  if (!userId) {
    alert("Please log in before recording a settlement.");
    return;
  }

  const type = $("#settlementType").value;
  const targetId = $("#settlementTargetId").value;
  const amount = Number($("#settlementAmount").value);
    const settlementDate = $("#settlementDate").value;
  const notes = $("#settlementNotes").value.trim();
  const paymentMethod = $("#settlementPaymentMethod").value;
  const accountId = paymentMethod === "bank"
    ? $("#settlementAccount").value
    : paymentMethod === "cash"
      ? getPhysicalCashAccountId()
      : null;
  if (!Number.isFinite(amount) || amount <= 0) {
    alert("Enter a valid settlement amount greater than zero.");
    return;
  }

  if (!settlementDate) {
    alert("Select the settlement date.");
    return;
  }
    if (!["bank", "cash", "wallet", "other"].includes(paymentMethod)) {
    alert("Select a valid payment method.");
    return;
  }

  if (paymentMethod === "bank" && !accountId) {
    alert("Select the bank account used for this settlement.");
    return;
  }

  // Recalculate outstanding immediately before saving.
  let outstanding = 0;
  let masterId = null;

  if (type === "payable") {
    const payable = rows.find(x =>
      x.id === targetId &&
      x.transactionKind === "payable"
    );

    if (!payable) {
      alert("Payable transaction could not be found. Refresh and try again.");
      return;
    }

    outstanding = getPayableOutstanding(payable);
    masterId = payable.relatedTransactionId || null;

  } else if (
    type === "receivable" ||
    type === "participant_payable"
  ) {
    const split = transactionSplits.find(x =>
      x.id === targetId
    );

    if (!split) {
      alert("Participant record could not be found. Refresh and try again.");
      return;
    }

    if (
      type === "receivable" &&
      split.balance_direction !== "person_owes_user"
    ) {
      alert("This is not a receivable record.");
      return;
    }

    if (
      type === "participant_payable" &&
      split.balance_direction !== "user_owes_person"
    ) {
      alert("This is not a participant payable record.");
      return;
    }

    outstanding = Math.max(
      0,
      Number(split.share_amount || 0) -
      Number(split.amount_settled || 0)
    );

    masterId = split.transaction_id;

  } else {
    alert("Invalid settlement type.");
    return;
  }

  if (outstanding <= 0.005) {
    alert("This obligation has already been fully settled.");
    return;
  }

  const amountInPaise = Math.round(amount * 100);
  const outstandingInPaise = Math.round(outstanding * 100);

  if (amountInPaise > outstandingInPaise) {
    alert(
      "Settlement amount cannot exceed the current outstanding amount of " +
      fmt(outstanding) + "."
    );
    return;
  }

  try {
    let result;

    if (type === "payable") {
      result = await supabaseClient.rpc("record_payable_settlement", {
        p_payable_transaction_id: targetId,
        p_amount: amount,
        p_settlement_date: settlementDate,
        p_notes: notes || null
      });

        } else {
      const split = transactionSplits.find(x =>
        x.id === targetId
      );

      if (!split) {
        alert("Participant record could not be found. Refresh and try again.");
        return;
      }

      result = await supabaseClient.rpc("record_person_settlement", {
        p_person_id: split.person_id,
        p_direction: type === "receivable"
          ? "received_by_user"
          : "paid_by_user",
        p_total_amount: amount,
        p_settlement_date: settlementDate,
        p_payment_method: paymentMethod,
        p_account_id: accountId,
        p_allocations: [
          {
            split_id: targetId,
            amount: amount
          }
        ],
        p_reference_note: notes || null
      });
    }

    if (currentUserId !== userId) return;

    if (result.error) {
      console.error("Settlement recording failed:", result.error);
      alert("Could not record settlement: " + result.error.message);
      return;
    }

    $("#settlementDlg").close();

    // Reload transactions, split balances and settlement history.
    await Promise.all([
      loadTransactions(),
      loadTransactionSplits(),
      loadTransactionSettlements()
    ]);

    if (currentUserId !== userId) return;

    render();

    // Refresh master transaction details.
    if (masterId) {
      const master = rows.find(x => x.id === masterId);

      if (master) {
        showTransactionDetails(master, {
          hideBackButton: activeDetailsHideBackButton
        });
      }
    }

    alert("Settlement recorded successfully.");

  } catch (error) {
    console.error("Unexpected settlement error:", error);
    alert("Unable to record settlement. Please try again.");
  }
});


// Display complete details for an individual transaction.

function showTransactionDetails(transaction, extra = {}) {
  if (!transaction) return;
  activeDetailsTransactionId = transaction.id;
  activeDetailsReturnCardId = extra.returnToCardId || null;
  activeDetailsHideBackButton = !!extra.hideBackButton;

  const paymentAccount = accounts.find(
    x => x.id === transaction.paymentAccountId
  );

  const paymentCard = cards.find(
    x => x.id === transaction.paymentCardId
  );

  const payablePerson = people.find(
    x => x.id === transaction.payableToPersonId
  );

  const payableAccount = accounts.find(
    x => x.id === transaction.payableToAccountId
  );

  const payableCard = cards.find(
    x => x.id === transaction.payableToCardId
  );

  const paymentSource = {
    bank: paymentAccount?.account_name || "Bank account",
    cash: "Cash",
    wallet: paymentAccount?.account_name || "Wallet",
    credit_card: paymentCard?.name || "Credit card",
    friend_card: "Friend's card",
    unpaid: "Unpaid",
    other: "Other"
  }[transaction.paymentMethod] || "Not specified";

  let payableDestination = "Not specified";

  if (transaction.payableToType === "person") {
    payableDestination = payablePerson?.name || "Person";
  } else if (transaction.payableToType === "account") {
    payableDestination = payableAccount?.account_name || "Account";
  } else if (transaction.payableToType === "credit_card") {
    payableDestination = payableCard?.name || "Credit card";
  }

  const linkedPayables = rows.filter(x =>
    x.transactionKind === "payable" &&
    x.relatedTransactionId === transaction.id
  );
  
  const participantSplits = transactionSplits.filter(x =>
    x.transaction_id === transaction.id
  );
  
  const receivables = participantSplits.filter(x =>
    x.balance_direction === "person_owes_user" &&
    !x.is_current_user
  );
  
  const participantPayables = participantSplits.filter(x =>
    x.balance_direction === "user_owes_person" &&
    !x.is_current_user
  );
  
  const displayReceivables = receivables.filter(
    split => getReceivableOutstanding(split) > 0.005
  );
  
  const displayParticipantPayables = participantPayables.filter(
    split => getReceivableOutstanding(split) > 0.005
  );
  
  const displayLinkedPayables = linkedPayables.filter(
    payable => getPayableOutstanding(payable) > 0.005
  );

const allSharesHtml = participantSplits.length
  ? participantSplits.map(split => {
      const person = split.is_current_user
        ? null
        : people.find(p => p.id === split.person_id);

      const name = split.is_current_user
        ? "You"
        : person?.name || split.participant_label || "Participant";

      return `
        <div class="item">
          <div>
            <b>${safe(name)}</b>
            <small>Share: ${fmt(split.share_amount)}</small>
          </div>
        </div>
      `;
    }).join("")
  : "<p>No participant shares recorded.</p>";

  const receivableHtml = displayReceivables.length
    ? displayReceivables.map(split => {
        const outstanding = getReceivableOutstanding(split);
        const settled = Number(split.amount_settled || 0);
        const person = people.find(p => p.id === split.person_id);

        return `
          <div class="item">
            <div>
              <b>${safe(person?.name || split.participant_label || "Participant")}</b>
              <small>Share: ${fmt(split.share_amount)}</small>
              <small>Received: ${fmt(settled)}</small>
              <small>Outstanding: ${fmt(outstanding)}</small>
            </div>
            <div class="right">
              ${outstanding > 0.005
                ? `<button type="button" class="edit"
                    data-settle-type="receivable"
                    data-settle-id="${safe(split.id)}"
                    data-settle-outstanding="${outstanding}">
                    Settle Amount
                  </button>`
                : `<small>Fully received</small>`
              }
            </div>
          </div>
        `;
      }).join("")
    : "<p>No receivables recorded for this transaction.</p>";

  const participantPayableHtml = displayParticipantPayables.length
    ? displayParticipantPayables.map(split => {
        const outstanding = Math.max(
          0,
          Number(split.share_amount || 0) -
          Number(split.amount_settled || 0)
        );

        const settled = Number(split.amount_settled || 0);
        const person = people.find(p => p.id === split.person_id);

        return `
          <div class="item">
            <div>
              <b>${safe(person?.name || split.participant_label || "Participant")}</b>
              <small>Total: ${fmt(split.share_amount)}</small>
              <small>Paid: ${fmt(settled)}</small>
              <small>Outstanding: ${fmt(outstanding)}</small>
              <small>Type: Participant payable</small>
            </div>
            <div class="right">
              ${outstanding > 0.005
                ? `<button type="button" class="paid"
                    data-settle-type="participant_payable"
                    data-settle-id="${safe(split.id)}"
                    data-settle-outstanding="${outstanding}">
                    Record Payment
                  </button>`
                : `<small>Fully paid</small>`
              }
            </div>
          </div>
        `;
      }).join("")
    : "<p>No participant payables recorded.</p>";

  const linkedPayableHtml = displayLinkedPayables.length
    ? displayLinkedPayables.map(payable => {
        const outstanding = getPayableOutstanding(payable);
        const settled = getPayableSettled(payable.id);
  
        let destination = "Not specified";
  
        if (payable.payableToType === "person") {
          destination = people.find(p =>
            p.id === payable.payableToPersonId
          )?.name || "Person";
        } else if (payable.payableToType === "account") {
          destination = accounts.find(a =>
            a.id === payable.payableToAccountId
          )?.account_name || "Account";
        } else if (payable.payableToType === "credit_card") {
          destination = cards.find(c =>
            c.id === payable.payableToCardId
          )?.name || "Credit card";
        }
  
        return `
          <div class="item">
            <div>
              <b>Pay ${fmt(outstanding)} to ${safe(destination)}</b>
              <small>Expense: ${safe(payable.desc)}</small>
              <small>Total payable: ${fmt(payable.amt)}</small>
              <small>Paid: ${fmt(settled)}</small>
              <small>Remaining: ${fmt(outstanding)}</small>
              <small>Due: ${safe(payable.due || "Not specified")}</small>
            </div>
            <div class="right">
              ${outstanding > 0.005
                ? `<button type="button" class="paid"
                    data-settle-type="payable"
                    data-settle-id="${safe(payable.id)}"
                    data-settle-outstanding="${outstanding}">
                    Record Payment
                  </button>`
                : `<small>Fully paid</small>`
              }
            </div>
          </div>
        `;
      }).join("")
    : "";

  const payableSections = [];
  
  if (displayParticipantPayables.length) {
    payableSections.push(participantPayableHtml);
  }
  
  if (displayLinkedPayables.length) {
    payableSections.push(linkedPayableHtml);
  }
  
  const payableHtml = payableSections.join("");

  const legacyHistory = transactionSettlements.filter(x =>
    (
      x.settlement_type === "receivable" &&
      receivables.some(s => s.id === x.split_id)
    ) ||
    (
      x.settlement_type === "payable" &&
      (
        participantPayables.some(s => s.id === x.split_id) ||
        linkedPayables.some(p => p.id === x.payable_transaction_id)
      )
    )
  );

  // Exclude legacy receivable rows already represented in the new ledger.
  const migratedLegacyIds = new Set(
    settlements
      .map(x => x.legacy_transaction_settlement_id)
      .filter(Boolean)
  );

  const visibleLegacyHistory = legacyHistory.filter(x =>
    !migratedLegacyIds.has(x.id)
  );

  const newLedgerHistory = settlements
    .filter(x =>
      (
        x.direction === "received_by_user" &&
        receivables.some(s => s.id === x.split_id)
      ) ||
      (
        x.direction === "paid_by_user" &&
        participantPayables.some(s => s.id === x.split_id)
      )
    )
    .map(x => ({
      ...x,
      settlement_type: x.direction === "received_by_user"
        ? "receivable"
        : "payable",
      notes: x.reference_note,
      is_opening_balance: false
    }));

  const history = [
    ...visibleLegacyHistory,
    ...newLedgerHistory
  ].sort((a, b) => {
    const dateCompare =
      String(b.settlement_date || "").localeCompare(
        String(a.settlement_date || "")
      );

    if (dateCompare !== 0) return dateCompare;

    return String(b.created_at || "").localeCompare(
      String(a.created_at || "")
    );
  });

  const historyHtml = history.length
    ? history.map(item => {
        const split = participantSplits.find(
          s => s.id === item.split_id
        );

        const payable = linkedPayables.find(
          p => p.id === item.payable_transaction_id
        );

        const person = split
          ? people.find(p => p.id === split.person_id)
          : null;

        const target = split
          ? person?.name || split.participant_label || "Participant"
          : payable?.desc || "Payable";

        return `
          <div class="item">
            <div>
              <b>${safe(target)}</b>
              <small>
                ${item.settlement_type === "receivable"
                  ? "Received"
                  : "Payment made"}
                · ${safe(item.settlement_date || "")}
              </small>
              <small>${safe(
                item.notes ||
                (item.is_opening_balance
                  ? "Opening balance"
                  : item.payment_method
                    ? "Payment method: " + item.payment_method
                    : "No notes")
              )}</small>
            </div>
            <div class="right">
              <strong>${fmt(item.amount)}</strong>
            </div>
          </div>
        `;
      }).join("")
    : "<p>No settlement history yet.</p>";

  $("#balanceDetailTitle").textContent = transaction.desc;

  const canManageTransaction =
    ["expense", "shared_expense"].includes(transaction.transactionKind) &&
    !transaction.relatedTransactionId;

  $("#balanceDetailHeaderActions").innerHTML = `
    <div class="transaction-header-actions">
      ${canManageTransaction ? `
        <button type="button" class="transaction-action transaction-action-edit" id="editActiveTransaction">Edit transaction</button>
        <button type="button" class="transaction-action transaction-action-delete" id="deleteActiveTransaction">Delete</button>
      ` : ""}
      <button type="button" class="secondary transaction-action-info" id="showTransactionInfo">Transaction details</button>
    </div>
  `;

  $("#editActiveTransaction")?.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    edit(transaction);
  });
  $("#deleteActiveTransaction")?.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    openDeleteTransactionDialog(transaction);
  });

  const transactionInfoButton = $("#showTransactionInfo");
  if (transactionInfoButton) {
    transactionInfoButton.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      openActiveTransactionInfo();
    });
  }
  
  $("#balanceDetailSummary").innerHTML = `
    ${extra.hideBackButton
      ? ""
      : `<div class="actions">
           <button type="button" class="secondary" id="backToBalanceList">
             ← Back to list
           </button>
         </div>`
    }
  `;
$("#balanceDetailTransactions").innerHTML = `
    <div class="item">
      <div>
        <b>Master Transaction</b>
        <small>${safe(transaction.desc)}</small>
        <small>${safe(transaction.note || "No description")}</small>
      </div>
      <div class="right">
        <strong>${fmt(transaction.amt)}</strong>
      </div>
    </div>

    <h3>Expense Split</h3>
    ${allSharesHtml}

    ${displayReceivables.length
      ? `<h3>Receivables</h3>${receivableHtml}`
      : ""}

    ${payableSections.length
      ? `<h3>Payables</h3>${payableHtml}`
      : ""}

    <h3>Settlement History</h3>
    ${historyHtml}
`;

  $("#balanceDetailDlg").classList.remove("person-ledger-open");
  if (!$("#balanceDetailDlg").open) {
    $("#balanceDetailDlg").showModal();
  }
}

function openDeleteTransactionDialog(transaction) {
  if (!transaction || transaction.transactionKind === "payable") return;
  pendingDeleteTransactionId = transaction.id;
  $("#deleteTransactionSummary").textContent =
    `${transaction.desc} · ${transaction.transactionDate || "Date not recorded"} · ${fmt(transaction.amt)}`;
  $("#deleteTransactionFeedback").textContent = "";
  $("#deleteTransactionFeedback").className = "delete-feedback";
  $("#confirmDeleteTransaction").disabled = false;
  $("#confirmDeleteTransaction").textContent = "Delete transaction";
  $("#deleteTransactionDlg").showModal();
}

$("#cancelDeleteTransaction").addEventListener("click", () => {
  if (transactionMutationInProgress) return;
  pendingDeleteTransactionId = null;
  $("#deleteTransactionDlg").close();
});

$("#confirmDeleteTransaction").addEventListener("click", async () => {
  const transactionId = pendingDeleteTransactionId;
  if (!transactionId || transactionMutationInProgress) return;
  if (!currentUserId) {
    $("#deleteTransactionFeedback").textContent = "Please sign in again before deleting this transaction.";
    $("#deleteTransactionFeedback").className = "delete-feedback error";
    return;
  }

  const button = $("#confirmDeleteTransaction");
  transactionMutationInProgress = true;
  button.disabled = true;
  button.textContent = "Deleting...";
  $("#cancelDeleteTransaction").disabled = true;
  $("#deleteTransactionFeedback").textContent = "";

  try {
    const { data, error } = await supabaseClient.rpc("delete_transaction_aggregate", {
      p_transaction_id: transactionId
    });
    if (error) {
      $("#deleteTransactionFeedback").textContent = "This transaction can't be deleted safely: " + error.message;
      $("#deleteTransactionFeedback").className = "delete-feedback error";
      return;
    }
    if (!data?.deleted) {
      $("#deleteTransactionFeedback").textContent = "The database did not confirm deletion. Refresh the page before retrying.";
      $("#deleteTransactionFeedback").className = "delete-feedback error";
      return;
    }

    $("#deleteTransactionDlg").close();
    $("#balanceDetailDlg").close();
    pendingDeleteTransactionId = null;
    activeDetailsTransactionId = null;
    await Promise.all([loadTransactions(), loadTransactionSplits(), loadTransactionSettlements()]);
    render();

    try {
      localStorage.setItem("payables:transaction-change", JSON.stringify({
        id: transactionId, action: "deleted", at: Date.now()
      }));
    } catch (storageError) {
      console.warn("Could not notify the Cash Book tab about the transaction deletion:", storageError);
    }
    alert("Transaction deleted successfully.");
  } catch (error) {
    console.error("Unexpected transaction deletion error:", error);
    $("#deleteTransactionFeedback").textContent =
      "Unable to delete transaction. " + (error?.message || "Please try again.");
    $("#deleteTransactionFeedback").className = "delete-feedback error";
  } finally {
    transactionMutationInProgress = false;
    button.disabled = false;
    button.textContent = "Delete transaction";
    $("#cancelDeleteTransaction").disabled = false;
  }
});

// Open individual transaction when clicked.
$("#balanceDetailTransactions").addEventListener("click", event => {
  const linked = event.target.closest("[data-card-master]");
  if (linked) {
    event.preventDefault();
    const tx = rows.find(x => x.id === linked.dataset.cardMaster);
    if (tx) showTransactionDetails(tx, { returnToCardId: linked.dataset.cardId });
    else alert("The linked purchase record could not be found.");
    return;
  }

  const cardPayButton = event.target.closest("[data-card-payable]");
  if (cardPayButton) {
    event.preventDefault();
    event.stopPropagation();
    openCardPaymentDialog(cardPayButton.dataset.cardId, cardPayButton.dataset.cardPayable);
    return;
  }

  const settleButton = event.target.closest("[data-settle-type]");

  if (settleButton) {
    openSettlementDialog(
      settleButton.dataset.settleType,
      settleButton.dataset.settleId
    );
    return;
  }
  // Open the master transaction from the Person Ledger.
  const masterButton = event.target.closest("[data-person-master]");

  if (masterButton) {
    const masterId = masterButton.dataset.personMaster;

    const masterTransaction = rows.find(
      x => x.id === masterId
    );

    if (!masterTransaction) {
      alert("Master transaction could not be found.");
      return;
    }

    showTransactionDetails(masterTransaction);
    return;
  }

  const itemElement = event.target.closest("[data-item-index]");
  if (!itemElement || !balanceDetailView) return;

  const index = Number(itemElement.dataset.itemIndex);
  const selectedItem = balanceDetailView.items[index];

  if (!selectedItem) return;

  const transaction = rows.find(
    x => x.id === selectedItem.transactionId
  );

  if (!transaction) {
    alert("Transaction details could not be found.");
    return;
  }

  const extra = balanceDetailView.title === "Total Receivables"
    ? {
        receivableAmount: selectedItem.amount,
        receivablePerson: selectedItem.subtitle
      }
    : {};


  showTransactionDetails(transaction, extra);
});

// Return to the original balance transaction list.
function openActiveTransactionInfo() {
  const transaction = rows.find(x => x.id === activeDetailsTransactionId);
  if (!transaction) {
    alert("Transaction information could not be found.");
    return;
  }

  const paymentAccount = accounts.find(x => x.id === transaction.paymentAccountId);
  const paymentCard = cards.find(x => x.id === transaction.paymentCardId);
  const payablePerson = people.find(x => x.id === transaction.payableToPersonId);
  const payableAccount = accounts.find(x => x.id === transaction.payableToAccountId);
  const payableCard = cards.find(x => x.id === transaction.payableToCardId);

  const paymentSource = {
    bank: paymentAccount?.account_name || "Bank account",
    cash: "Cash",
    wallet: paymentAccount?.account_name || "Wallet",
    credit_card: paymentCard?.name || "Credit card",
    friend_card: "Friend's card",
    unpaid: "Unpaid / not paid yet",
    other: "Other"
  }[transaction.paymentMethod] || "Not recorded";

  let payableDestination = "Not applicable";
  if (transaction.payableToType === "person") payableDestination = payablePerson?.name || "Person";
  else if (transaction.payableToType === "account") payableDestination = payableAccount?.account_name || "Account / fund";
  else if (transaction.payableToType === "credit_card") payableDestination = payableCard?.name || "Credit card";

  const linkedPayables = rows.filter(x =>
    x.transactionKind === "payable" &&
    (x.relatedTransactionId === transaction.id || x.id === transaction.id)
  );
  const payableRows = transaction.transactionKind === "payable"
    ? [transaction]
    : linkedPayables;
  const payableOriginal = payableRows.reduce((sum, x) => sum + Number(x.amt || 0), 0);
  const payablePaid = payableRows.reduce((sum, x) => sum + getPayableSettled(x.id), 0);
  const payableOutstanding = Math.max(0, payableOriginal - payablePaid);

  const ownSplits = transactionSplits.filter(x => x.transaction_id === transaction.id);
  const splitOriginal = ownSplits.reduce((sum, x) => sum + Number(x.share_amount || 0), 0);
  const splitPaid = ownSplits.reduce((sum, x) => sum + Number(x.amount_settled || 0), 0);

  const allHistory = [
    ...transactionSettlements
      .filter(x => x.transaction_id === transaction.id || payableRows.some(p => p.id === x.payable_transaction_id))
      .map(x => ({
        date: x.settlement_date,
        amount: Number(x.amount || 0),
        direction: x.settlement_type === "receivable" ? "Received" : "Paid",
        method: x.notes || (x.is_opening_balance ? "Opening balance" : "Legacy settlement"),
        created: x.created_at || ""
      })),
    ...settlements
      .filter(x => x.transaction_id === transaction.id || payableRows.some(p => p.id === x.transaction_id))
      .filter(x => !x.legacy_transaction_settlement_id || !transactionSettlements.some(oldItem => oldItem.id === x.legacy_transaction_settlement_id))
      .map(x => ({
        date: x.settlement_date,
        amount: Number(x.amount || 0),
        direction: x.direction === "received_by_user" ? "Received" : "Paid",
        method: [x.payment_method, accounts.find(a => a.id === x.account_id)?.account_name, x.reference_note].filter(Boolean).join(" · ") || "Settlement",
        created: x.created_at || ""
      }))
  ].sort((a,b) => String(b.date || "").localeCompare(String(a.date || "")) || String(b.created || "").localeCompare(String(a.created || "")));

  const linkedRecords = [];
  if (transaction.relatedTransactionId) {
    const master = rows.find(x => x.id === transaction.relatedTransactionId);
    if (master) linkedRecords.push(["Master transaction", master.desc]);
  }
  linkedPayables.forEach(x => linkedRecords.push(["Linked payable", x.desc + " · " + fmt(x.amt)]));
  if (transaction.payableToType && transaction.payableToType !== "none") {
    linkedRecords.push(["Payable destination", payableDestination]);
  }
  ownSplits.forEach(split => {
    const person = people.find(p => p.id === split.person_id);
    linkedRecords.push([
      split.balance_direction === "person_owes_user" ? "Receivable share" : "Payable share",
      (person?.name || split.participant_label || "Participant") + " · " + fmt(split.share_amount)
    ]);
  });

  const value = v => safe(String(v ?? "Not recorded"));
  const section = (title, body) => `<section class="transaction-info-section"><h3>${title}</h3>${body}</section>`;
  const row = (label, val) => `<div class="transaction-info-row"><small>${value(label)}</small><b>${value(val)}</b></div>`;
  const historyHtml = allHistory.length
    ? allHistory.map(item => `
        <div class="transaction-info-history-item">
          <div><b>${value(item.direction)} · ${value(item.date || "Date not recorded")}</b><small>${value(item.method)}</small></div>
          <strong>${fmt(item.amount)}</strong>
        </div>`).join("")
    : '<p class="transaction-info-empty">No payment or settlement history is recorded for this transaction.</p>';
  const linkedHtml = linkedRecords.length
    ? linkedRecords.map(([label,val]) => row(label,val)).join("")
    : '<p class="transaction-info-empty">No linked records are recorded.</p>';

  const financialRows = [];
  if (payableRows.length) {
    financialRows.push(row("Original payable", fmt(payableOriginal)));
    financialRows.push(row("Paid / settled", fmt(payablePaid)));
    financialRows.push(row("Remaining outstanding", fmt(payableOutstanding)));
  }
  if (ownSplits.length) {
    financialRows.push(row("Total split shares", fmt(splitOriginal)));
    financialRows.push(row("Split amount settled", fmt(splitPaid)));
    financialRows.push(row("Split amount remaining", fmt(Math.max(0, splitOriginal - splitPaid))));
  }
  if (!financialRows.length) {
    financialRows.push(row("Recorded transaction amount", fmt(transaction.amt)));
    financialRows.push(row("Payment state", transaction.st || "Not recorded"));
    financialRows.push(row("Payment source", paymentSource));
  }

  $("#transactionInfoContent").innerHTML = `
    <div class="transaction-info-hero">
      <small>TRANSACTION AMOUNT</small>
      <strong>${fmt(transaction.amt)}</strong>
      <span>${value(transaction.desc || "Untitled transaction")}</span>
    </div>
    ${section("Transaction details", [
      row("Transaction ID", transaction.id),
      row("Date", transaction.transactionDate || "Not recorded"),
      row("Due date", transaction.due || "Not set"),
      row("Type", transaction.typ || "Not recorded"),
      row("Category", transaction.cat || "Not recorded"),
      row("Status", transaction.st || "Not recorded")
    ].join(""))}
    ${section("Payment & outstanding", [
      row("Payment source", paymentSource),
      row("Paid from card", paymentCard?.name || "Not applicable"),
      ...financialRows
    ].join(""))}
    ${section("Linked records", linkedHtml)}
    ${section("Payment history", historyHtml)}
    ${section("Notes", `<p class="transaction-info-notes">${value(transaction.note || "No notes recorded.")}</p>`)}
  `;

  $("#transactionInfoDlg").showModal();
}


$("#balanceDetailSummary").addEventListener("click", event => {
  if (event.target.id !== "backToBalanceList") return;

  // A transaction opened from a credit-card passbook must return to that
  // passbook, not the dashboard balance list.
  if (activeDetailsReturnCardId) {
    const cardId = activeDetailsReturnCardId;
    activeDetailsReturnCardId = null;
    showCardTransactions(cardId, "pending");
    return;
  }

  if (!balanceDetailView) return;
  showBalanceDetails(
    balanceDetailView.title,
    balanceDetailView.items,
    balanceDetailView.summary
  );
});


// Close dashboard detail dialog.
$("#closeBalanceDetail").onclick = () => {
  $("#balanceDetailDlg").classList.remove("person-ledger-open");
  $("#balanceDetailDlg").close();
};
// Close transaction information dialog.
$("#closeTransactionInfo").addEventListener("click", () => {
  $("#transactionInfoDlg").close();
});

// Total Receivables details.
$("#receivablesBalance").onclick = () => {
  const items = transactionSplits
    .filter(x =>
      x.balance_direction === "person_owes_user" &&
      !x.is_current_user
    )
    .map(x => {
      const transaction = rows.find(
        r => r.id === x.transaction_id
      );

      const person = people.find(
        p => p.id === x.person_id
      );

      const outstanding = Math.max(
        0,
        Number(x.share_amount || 0) -
        Number(x.amount_settled || 0)
      );

      return {
          transactionId: transaction?.id,
          title: transaction?.desc || "Shared expense",
          subtitle: person?.name || x.participant_label || "Person",
          amount: outstanding
        };
    })
    .filter(x => x.amount > 0);

  showBalanceDetails(
    "Total Receivables",
    items,
    "Outstanding amounts people owe you."
  );
};


// Total Payables details.
$("#payablesBalance").onclick = () => {
  const linkedItems = rows
    .filter(x =>
      x.transactionKind === "payable" &&
      getPayableOutstanding(x) > 0.005
    )
    .map(x => ({
      transactionId: x.id,
      title: x.desc,
      subtitle: x.due
        ? "Due: " + x.due
        : "Pending payable",
      amount: getPayableOutstanding(x)
    }));

  const participantItems = transactionSplits
    .filter(x =>
      x.balance_direction === "user_owes_person" &&
      !x.is_current_user
    )
    .map(x => {
      const transaction = rows.find(
        r => r.id === x.transaction_id
      );

      const person = people.find(
        p => p.id === x.person_id
      );

      return {
        transactionId: x.transaction_id,
        title: transaction?.desc || "Shared expense",
        subtitle: "Payable to: " +
          (person?.name || x.participant_label || "Person"),
        amount: getReceivableOutstanding(x)
      };
    })
    .filter(x => x.amount > 0.005);

  showBalanceDetails(
    "Total Payables",
    [...linkedItems, ...participantItems],
    "All outstanding payable balances."
  );
};


// Credit Card Outstanding details.
$("#creditCardsBalance").onclick = () => {
  const items = rows
    .filter(x =>
      x.transactionKind === "payable" &&
      x.payableToType === "credit_card" &&
      getPayableOutstanding(x) > 0.005
    )
    .map(x => {
      const card = cards.find(
        c => c.id === x.payableToCardId
      );

      return {
        transactionId: x.id,
        title: x.desc,
        subtitle: card?.name || "Credit card payable",
        amount: getPayableOutstanding(x)
      };
    });

  showBalanceDetails(
    "Credit Card Outstanding",
    items,
    "Outstanding amounts payable to credit cards."
  );
};


// Total Expenses This Month details.
$("#bankBalance").onclick = () => {
  const currentMonth = todayDate().slice(0, 7);

  const items = rows
    .filter(x =>
      ["expense", "shared_expense"].includes(x.transactionKind) &&
      x.transactionDate &&
      x.transactionDate.slice(0, 7) === currentMonth
    )
    .map(x => ({
      transactionId: x.id,
      title: x.desc,
      subtitle: x.transactionDate,
      amount: x.amt
    }));

  showBalanceDetails(
    "Total Expenses This Month",
    items,
    "Expenses recorded during the current month."
  );
};
function edit(x) {
  if (x?.transactionKind === "payable") {
    alert("Payable transactions must be managed through their settlement records.");
    return;
  }

  const isEditing = !!x;
  const isShared = x?.typ === "Shared";
  const ownSplits = isShared ? transactionSplits.filter(split => split.transaction_id === x.id) : [];

  $("#ft").textContent = isEditing ? "Edit transaction" : "Add transaction";
  $("#id").value = x?.id || "";

  for (let [el, k] of [
    ["desc", "desc"], ["amt", "amt"], ["typ", "typ"],
    ["cat", "cat"], ["due", "due"], ["st", "st"], ["note", "note"]
  ]) {
    $("#" + el).value = x?.[k] ?? ({ typ: "Personal", cat: "Other", st: "Pending" }[k] || "");
  }
  $("#transactionDate").value = x?.transactionDate || (isEditing ? "" : todayDate());

  const paymentMethod = x?.paymentMethod || "unpaid";
  const methodSelect = $("#paymentMethod");
  if (!isEditing) {
    methodSelect.querySelectorAll("option[data-edit-only='true']").forEach(option => option.remove());
  }
  if (paymentMethod && ![...methodSelect.options].some(option => option.value === paymentMethod)) {
    const option = document.createElement("option");
    option.value = paymentMethod;
    option.dataset.editOnly = "true";
    option.textContent = ({ friend_card: "Friend's card", other: "Other" })[paymentMethod] || paymentMethod;
    methodSelect.appendChild(option);
  }
  methodSelect.value = paymentMethod;

  $("#createPayable").checked = false;
  $("#createPayable").disabled = false;
  $("#createPayable").dataset.autoChecked = "";
  $("#payableType").value = "";
  $("#payablePerson").value = "";
  $("#payableAccount").value = "";
  $("#payableCard").value = "";
  $("#payableAmount").value = "";
  $("#payableAmount").dataset.manuallyEdited = "";
  $("#payableDueDate").value = "";
  $("#payableNotes").value = "";

  $("#paymentFields").hidden = false;
  $("#sharedFields").hidden = !isShared;
  $("#sharedPayer").disabled = isEditing;
  $("#typ").disabled = isEditing;
  $("#st").disabled = isEditing;
  $("#sharedPayer").value = x?.payerType === "person" ? "participant" : "user";
  updateSharedPayerField();

  $("#participantSplits").innerHTML = "";
  $("#yourShare").value = "";
  if (isShared) {
    const currentUserSplit = ownSplits.find(split => split.is_current_user);
    $("#yourShare").value = currentUserSplit ? Number(currentUserSplit.share_amount).toFixed(2) : "";
    ownSplits.filter(split => !split.is_current_user).forEach(split => {
      addSplitPerson();
      const row = $("#participantSplits").lastElementChild;
      const select = row.querySelector(".participant-person");
      const shareInput = row.querySelector(".participant-share");
      select.value = split.person_id || "";
      select.dataset.originalLabel = split.participant_label || "";
      select.addEventListener("change", () => delete select.dataset.originalLabel);
      shareInput.value = Number(split.share_amount || 0).toFixed(2);
    });
    if (x?.payerType === "person" && $("#sharedPayerPerson")) {
      $("#sharedPayerPerson").value = x.counterpartyPersonId || "";
      $("#sharedPayerPerson").disabled = true;
    }
    updateSplitTotal();
  }

  populatePaymentDropdowns();
  $("#paymentAccount").value = x?.paymentAccountId || "";
  $("#paymentCard").value = x?.paymentCardId || "";
  updatePaymentFields();

  $("#createPayable").closest("label").hidden = isEditing;
  $("#payableFields").hidden = true;

  const linkedPayables = isEditing ? rows.filter(row =>
    row.transactionKind === "payable" && row.relatedTransactionId === x.id
  ) : [];
  const linkedPayable = linkedPayables.length > 0;
  const creditCardOption = methodSelect.querySelector('option[value="credit_card"]');
  if (creditCardOption) {
    creditCardOption.disabled = isEditing && !linkedPayable && paymentMethod !== "credit_card";
  }
  const hasSettlementHistory = isEditing && (
    linkedPayables.some(child =>
      ["partially paid", "paid", "settled"].includes(String(child.st || "").toLowerCase())
    ) ||
    transactionSettlements.some(item =>
      item.transaction_id === x.id ||
      ownSplits.some(split => split.id === item.split_id) ||
      linkedPayables.some(child =>
        child.id === item.payable_transaction_id || child.id === item.transaction_id
      )
    ) ||
    settlements.some(item =>
      item.transaction_id === x.id ||
      linkedPayables.some(child => child.id === item.transaction_id) ||
      ownSplits.some(split => split.id === item.split_id)
    )
  );

  const sourceLocked = linkedPayable || hasSettlementHistory;
  methodSelect.disabled = sourceLocked;
  $("#paymentAccount").disabled = sourceLocked;
  $("#paymentCard").disabled = sourceLocked;
  $("#sharedPayerPerson").disabled = isEditing;

  $("#amt").disabled = hasSettlementHistory;
  $("#yourShare").disabled = hasSettlementHistory;
  $("#participantSplits").querySelectorAll("select, input").forEach(field => field.disabled = hasSettlementHistory);
  $("#participantSplits").querySelectorAll(".remove-split").forEach(button => button.hidden = hasSettlementHistory);
  $("#addSplitPerson").hidden = hasSettlementHistory;

  const hint = $("#transactionEditHint");
  if (hint) {
    hint.hidden = !isEditing;
    hint.textContent = hasSettlementHistory
      ? "Settlement history exists. Description, date, category and notes can be edited; amount, participant shares and payment source are locked to protect the payment history."
      : linkedPayable
        ? "A linked payable exists. The payable relationship is preserved; payment source is locked. Amount and participant shares can be changed while the payable remains unpaid."
        : "Update the transaction details and, for shared expenses, keep participant shares equal to the total amount.";
  }

  $("#dlg").showModal();
}
// ==========================================
// Shared expense split UI
// ==========================================
function ensureSharedPayerPersonField() {
  const payerSelect = $("#sharedPayer");

  if (!payerSelect || $("#sharedPayerPersonField")) return;

  const field = document.createElement("div");
  field.id = "sharedPayerPersonField";
  field.hidden = true;

  field.innerHTML = `
    <label>Who paid?
      <select id="sharedPayerPerson">
        <option value="">Select participant</option>
      </select>
    </label>
  `;

  payerSelect.closest("label")
    .insertAdjacentElement("afterend", field);
}

function updateSharedPayerOptions() {
  const select = $("#sharedPayerPerson");
  if (!select) return;

  const previousValue = select.value;

  select.innerHTML =
    '<option value="">Select participant</option>' +
    people.map(person =>
      `<option value="${safe(person.id)}">${safe(person.name)}</option>`
    ).join("");

  if (people.some(person => person.id === previousValue)) {
    select.value = previousValue;
  }
}

function updateSharedPayerField() {
  const isSomeoneElse = $("#sharedPayer").value === "participant";

  $("#sharedPayerPersonField").hidden = !isSomeoneElse;

  if (isSomeoneElse) {
    updateSharedPayerOptions();
  }
}

ensureSharedPayerPersonField();

$("#sharedPayer").addEventListener("change", updateSharedPayerField);
function updateSplitTotal() {
  const amount = Number($("#amt").value) || 0;
  const yourShare = Number($("#yourShare").value) || 0;

  const participantInputs = [
    ...document.querySelectorAll(".participant-share")
  ];

  const participantTotal = participantInputs.reduce(
    (sum, input) => sum + (Number(input.value) || 0),
    0
  );

  const total = yourShare + participantTotal;
  const remaining = amount - total;

  $("#splitTotal").textContent =
    `Allocated: ${fmt(total)} / ${fmt(amount)} · ` +
    (Math.abs(remaining) < 0.005
      ? "Split balanced"
      : remaining > 0
        ? `Remaining: ${fmt(remaining)}`
        : `Excess: ${fmt(Math.abs(remaining))}`);
}

function addSplitPerson() {
  const wrapper = document.createElement("div");
  wrapper.className = "grid participant-row";

  const options = people.map(person =>
    `<option value="${safe(person.id)}">${safe(person.name)}</option>`
  ).join("");

  wrapper.innerHTML = `
    <label>Participant
      <select class="participant-person" required>
        <option value="">Select person</option>
        ${options}
      </select>
    </label>

    <label>Share (₹)
      <input
        class="participant-share"
        type="number"
        min="0.01"
        step=".01"
        required
      >
    </label>

    <button
      type="button"
      class="remove-split"
      aria-label="Remove participant"
      title="Remove participant"
    >
      <span aria-hidden="true">−</span>
    </button>
  `;

  $("#participantSplits").appendChild(wrapper);

  wrapper.querySelector(".participant-share")
    .addEventListener("input", updateSplitTotal);

  wrapper.querySelector(".remove-split")
    .addEventListener("click", () => {
      wrapper.remove();
      updateSplitTotal();
    });
}

$("#typ").addEventListener("change", async () => {
  const isShared = $("#typ").value === "Shared";

  $("#sharedFields").hidden = !isShared;

  if (isShared) {
    // Reset the split inputs before awaiting the participant refresh. Resetting
    // after the request can erase values the user entered while it was loading.
    $("#sharedPayer").value = "user";
    updateSharedPayerField();
  
    $("#participantSplits").innerHTML = "";
    $("#yourShare").value = "";
    updateSplitTotal();

    // The dashboard already loads the user's people list after authentication.
    // Avoid a redundant request on every Shared toggle; it can race with the
    // user's split entry on slower mobile connections.
    if (!people.length) await loadPeople();
  }
  });

$("#amt").addEventListener("input", () => {
  updateSplitTotal();
  updateDefaultPayableAmount();
});

$("#yourShare").addEventListener("input", () => {
  updateSplitTotal();
  updateDefaultPayableAmount();
});

$("#addSplitPerson").addEventListener("click", () => {
  if (!people.length) {
    alert("No participants found. Add people first.");
    return;
  }

  addSplitPerson();
});
function validateSharedSplit() {
  if ($("#typ").value !== "Shared") return true;

  const amount = Math.round((Number($("#amt").value) || 0) * 100);
  const yourShare = Math.round((Number($("#yourShare").value) || 0) * 100);

  const rows = [
    ...document.querySelectorAll(".participant-row")
  ];

  if (amount <= 0 || yourShare <= 0) {
    alert("Enter a valid expense amount and your share.");
    return false;
  }

  if (!rows.length) {
    alert("Add at least one participant.");
    return false;
  }

  const selectedPeople = [];
  let participantTotal = 0;

  for (const row of rows) {
    const personId = row.querySelector(".participant-person").value;
    const share = Number(row.querySelector(".participant-share").value);

    if (!personId || !Number.isFinite(share) || share <= 0) {
      alert("Select a participant and enter a valid share for every row.");
      return false;
    }

    if (selectedPeople.includes(personId)) {
      alert("A participant cannot be added more than once.");
      return false;
    }

    selectedPeople.push(personId);
    participantTotal += Math.round(share * 100);
  }

  if (yourShare + participantTotal !== amount) {
    alert("Your share and participant shares must equal the expense amount.");
    return false;
  }
  if ($("#sharedPayer").value === "participant") {
    const payerId = $("#sharedPayerPerson").value;
  
    if (!payerId) {
      alert("Select who paid for this expense.");
      return false;
    }
  
    if (!selectedPeople.includes(payerId)) {
      alert("The person who paid must also be included in the expense split.");
      return false;
    }
  }
  return true;
}

$("#add").onclick = () => edit();

$("#cancel").onclick = () => $("#dlg").close();

$("#form").onsubmit = async e => {
  e.preventDefault();

  if (!currentUserId) {
    alert("Please log in before adding a transaction.");
    return;
  }

  const id = $("#id").value;
  const type = $("#typ").value;
  const amount = Number($("#amt").value);
  const transactionDate = $("#transactionDate").value;
  const paymentMethod = $("#paymentMethod").value;
  const createPayable = $("#createPayable").checked;
  const someoneElsePays =
    type === "Shared" &&
    $("#sharedPayer").value === "participant";
    
  if (!Number.isFinite(amount) || amount <= 0) {
    alert("Enter a valid transaction amount.");
    return;
  }

  if (!transactionDate) {
    alert("Select a transaction date.");
    return;
  }

  if (type === "Shared" && !validateSharedSplit()) {
    return;
  }

  // Existing master transaction: update through the atomic database RPC.
  if (id) {
    const existingTransaction = rows.find(x => x.id === id);
    if (!existingTransaction) {
      alert("Transaction could not be found. Please refresh and try again.");
      return;
    }
    if (existingTransaction.transactionKind === "payable") {
      alert("Payable transactions must be updated through their settlement records.");
      return;
    }
    if (transactionMutationInProgress) return;

    const paymentAccountId = paymentMethod === "cash"
      ? getPhysicalCashAccountId()
      : ["bank", "wallet"].includes(paymentMethod)
        ? $("#paymentAccount").value || null
        : null;
    const paymentCardId = paymentMethod === "credit_card" ? $("#paymentCard").value || null : null;

    if (["bank", "wallet"].includes(paymentMethod) && !paymentAccountId) {
      alert("Select the account used for this payment.");
      return;
    }
    if (paymentMethod === "cash" && !paymentAccountId) {
      alert("Physical Cash account is unavailable. Refresh the page and try again.");
      return;
    }
    if (paymentMethod === "credit_card" && !paymentCardId) {
      alert("Select the credit card used for this purchase.");
      return;
    }

    let splits = null;
    if (type === "Shared") {
      if (!validateSharedSplit()) return;
      splits = [{
        person_id: null,
        participant_label: "You",
        share_amount: Number($("#yourShare").value),
        is_current_user: true
      }];
      document.querySelectorAll(".participant-row").forEach(row => {
        const select = row.querySelector(".participant-person");
        const person = people.find(item => item.id === select.value);
        splits.push({
          person_id: select.value,
          participant_label: select.dataset.originalLabel || person?.name || "Participant",
          share_amount: Number(row.querySelector(".participant-share").value),
          is_current_user: false
        });
      });
    }

    const detailWasOpen = $("#balanceDetailDlg").open;
    const detailOptions = {
      returnToCardId: activeDetailsReturnCardId,
      hideBackButton: activeDetailsHideBackButton
    };
    const submitButton = $("#form").querySelector('[type="submit"]');
    const originalButtonText = submitButton?.textContent || "Save";
    transactionMutationInProgress = true;
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.textContent = "Saving...";
    }

    try {
      const { data, error } = await supabaseClient.rpc("edit_transaction_aggregate", {
        p_transaction_id: id,
        p_title: $("#desc").value.trim(),
        p_amount: amount,
        p_transaction_date: transactionDate,
        p_due_date: $("#due").value || null,
        p_category: $("#cat").value,
        p_notes: $("#note").value || null,
        p_payment_method: paymentMethod,
        p_payment_account_id: paymentAccountId,
        p_payment_card_id: paymentCardId,
        p_splits: splits
      });

      if (error) {
        console.error("Transaction update failed:", error);
        alert("Could not update transaction: " + error.message);
        return;
      }
      if (!data?.transaction_id) {
        alert("The database did not confirm the transaction update. Please refresh before retrying.");
        return;
      }

      $("#dlg").close();
      if (detailWasOpen) $("#balanceDetailDlg").close();
      await Promise.all([loadTransactions(), loadTransactionSplits(), loadTransactionSettlements()]);
      render();

      try {
        localStorage.setItem("payables:transaction-change", JSON.stringify({ id, action: "updated", at: Date.now() }));
      } catch (storageError) {
        console.warn("Could not notify the Cash Book tab about the transaction update:", storageError);
      }

      if (detailWasOpen) {
        const updatedTransaction = rows.find(row => row.id === id);
        if (updatedTransaction) showTransactionDetails(updatedTransaction, detailOptions);
      }
      alert("Transaction updated successfully.");
    } catch (error) {
      console.error("Unexpected transaction update error:", error);
      alert("Unable to update transaction. Please try again.");
    } finally {
      transactionMutationInProgress = false;
      if (submitButton) {
        submitButton.disabled = false;
        submitButton.textContent = originalButtonText;
      }
    }
    return;
  }

  // Validate payment source.
  if (!someoneElsePays && ["bank", "wallet"].includes(paymentMethod)) {
    if (!$("#paymentAccount").value) {
      alert("Select the account used for this payment.");
      return;
    }
  }

  if (!someoneElsePays && paymentMethod === "credit_card") {
    if (!$("#paymentCard").value) {
      alert("Select the credit card used for this purchase.");
      return;
    }
  }

  // Validate optional payable destination.
  // Credit-card purchases automatically create a full card payable.
  if (
  !someoneElsePays &&
  createPayable &&
  paymentMethod !== "credit_card"
) {
    const payableType = $("#payableType").value;

    if (!payableType) {
      alert("Select a payable destination type.");
      return;
    }

    const destinationSelected = {
      person: $("#payablePerson").value,
      account: $("#payableAccount").value,
      credit_card: $("#payableCard").value
    }[payableType];

    if (!destinationSelected) {
      alert("Select the payable destination.");
      return;
    }

    const payableAmount = Number($("#payableAmount").value);

    if (
      !Number.isFinite(payableAmount) ||
      payableAmount <= 0 ||
      payableAmount > amount
    ) {
      alert("Enter a valid payable amount not exceeding the transaction amount.");
      return;
    }
  }

  const payableAmount = createPayable
    ? Number($("#payableAmount").value) || null
    : null;

  const payableType =
    createPayable && paymentMethod !== "credit_card"
      ? $("#payableType").value || null
      : null;

  const payablePersonId =
    payableType === "person"
      ? $("#payablePerson").value || null
      : null;

  const payableAccountId =
    payableType === "account"
      ? $("#payableAccount").value || null
      : null;

  const payableCardId =
    payableType === "credit_card"
      ? $("#payableCard").value || null
      : null;

  const paymentAccountId =
    ["bank", "wallet"].includes(paymentMethod)
      ? $("#paymentAccount").value
      : paymentMethod === "cash"
        ? getPhysicalCashAccountId()
        : null;

  if (!someoneElsePays && paymentMethod === "cash" && !paymentAccountId) {
    alert("Physical Cash account is unavailable. Refresh the page and try again.");
    return;
  }

  const paymentCardId =
    paymentMethod === "credit_card"
      ? $("#paymentCard").value
      : null;

  
  const commonParams = {
    p_title: $("#desc").value.trim(),
    p_amount: amount,
    p_transaction_date: transactionDate,
    p_category: $("#cat").value,
    p_notes: $("#note").value || null,
    p_payment_method: paymentMethod,
    p_payment_account_id: paymentAccountId,
    p_payment_card_id: paymentCardId,
  
    p_create_payable: someoneElsePays ? false : createPayable,
    p_payable_amount: someoneElsePays ? null : payableAmount,
    p_payable_to_type: someoneElsePays ? null : payableType,
    p_payable_to_person_id: someoneElsePays ? null : payablePersonId,
    p_payable_to_account_id: someoneElsePays ? null : payableAccountId,
    p_payable_to_card_id: someoneElsePays ? null : payableCardId,
  
    p_payable_due_date: someoneElsePays
      ? null
      : createPayable
        ? $("#payableDueDate").value || null
        : null,
  
    p_payable_notes: someoneElsePays
      ? null
      : createPayable
        ? $("#payableNotes").value || null
        : null
  };
  
  let functionName;
  let rpcParams;

  if (type === "Shared") {
    const yourShare = Number($("#yourShare").value);

    const splits = [
      {
        person_id: null,
        participant_label: "You",
        share_amount: yourShare,
        is_current_user: true
      }
    ];

    document.querySelectorAll(".participant-row").forEach(row => {
      const personId = row.querySelector(".participant-person").value;
      const share = Number(row.querySelector(".participant-share").value);
      const person = people.find(p => p.id === personId);

      splits.push({
        person_id: personId,
        participant_label: person.name,
        share_amount: share,
        is_current_user: false
      });
    });

    functionName = "create_shared_expense_v4";
    
    rpcParams = {
      ...commonParams,
      p_splits: splits,
      p_payer_person_id: someoneElsePays
        ? $("#sharedPayerPerson").value
        : null
    };

  } else {
    functionName = "create_expense_v1";

    rpcParams = {
      ...commonParams,
      p_expense_scope: type === "Common" ? "common" : "personal"
    };
  }

  // Prevent concurrent submit events from creating duplicate transactions.
  // Set the lock synchronously before the first await so a second event cannot race.
  if (transactionCreateInProgress) return;
  transactionCreateInProgress = true;
  const submitButton = $("#form").querySelector('[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    const { data, error } = await supabaseClient.rpc(
      functionName,
      rpcParams
    );

    if (error) {
      console.error("Transaction save failed:", error);
      alert("Could not save transaction: " + error.message);
      return;
    }

    if (!data) {
      alert("The database did not return a transaction ID. Please verify the transaction before retrying.");
      return;
    }

    $("#dlg").close();
    await Promise.all([loadTransactions(), loadTransactionSplits(), loadTransactionSettlements()]);
    render();

  } catch (error) {
    console.error("Unexpected transaction save error:", error);
    alert("Unable to save transaction. Please try again.");
  } finally {
    transactionCreateInProgress = false;
    if (submitButton) submitButton.disabled = false;
  }
};
$("#list").onclick = async e => {
  const detailsButton = e.target.closest("[data-details]");

  if (detailsButton) {
    const transaction = rows.find(
      x => x.id === detailsButton.dataset.details
    );

    if (transaction) {
      showTransactionDetails(transaction, {
        hideBackButton: true
      });
    }

    return;
  }

  const settlementButton = e.target.closest("[data-settle-type]");

  if (settlementButton) {
    openSettlementDialog(
      settlementButton.dataset.settleType,
      settlementButton.dataset.settleId
    );
    return;
  }

  const editButton = e.target.closest("[data-edit]");

  if (editButton) {
    const transaction = rows.find(
      x => x.id === editButton.dataset.edit
    );

    if (transaction) edit(transaction);
    return;
  }

  const paidButton = e.target.closest("[data-paid]");

  if (paidButton) {
    const paidId = paidButton.dataset.paid;

    const transaction = rows.find(x => x.id === paidId);

    if (!transaction) return;

    // Never bypass settlement history for payable/master obligations.
    const hasObligations =
      transaction.transactionKind === "payable" ||
      rows.some(x =>
        x.transactionKind === "payable" &&
        x.relatedTransactionId === paidId
      ) ||
      transactionSplits.some(
        split => split.transaction_id === paidId
      );

    if (hasObligations) {
      alert("Please use the settlement details to record this payment.");
      return;
    }

    if (!confirm("Mark this transaction as paid?")) return;

    if (!currentUserId) {
      alert("Please log in first.");
      return;
    }

    const { error } = await supabaseClient
      .from("transactions")
      .update({ status: "paid" })
      .eq("id", paidId)
      .eq("user_id", currentUserId);

    if (error) {
      console.error("Payment update failed:", error);
      alert("Could not update payment: " + error.message);
      return;
    }

    await loadTransactions();
  }
};

["monthF", "typeF", "statusF"].forEach(id => {
  $("#" + id).onchange = () => {
    // Keep the credit-card summary in sync with the current in-memory
    // transaction and settlement data whenever the user changes list filters.
    render();
    renderSchedules();
  };
});

render();

// ==========================================
// Card-cycle and recurring EMI schedules
// ==========================================

const CARDKEY = "payables-cards-v1";
const EMIKEY = "payables-emis-v1";
const PREFKEY = "payables-reminders-v1";

// Credit cards are now loaded from Supabase.
let cards = [];

let emis = JSON.parse(localStorage.getItem(EMIKEY) || "[]");

let prefs = JSON.parse(
  localStorage.getItem(PREFKEY) || '{"email":"","days":3}'
);

$("#reminderEmail").value = prefs.email || "";
$("#reminderDays").value = String(prefs.days || 3);


// ==========================================
// Load EMI schedules from Supabase
// ==========================================

async function loadEmis() {
  const userId = currentUserId;

  if (!userId) {
    emis = [];
    renderSchedules();
    return;
  }

  try {
    const { data, error } = await supabaseClient
      .from("emi_schedules")
      .select("*")
      .eq("user_id", userId)
      .eq("is_active", true)
      .order("first_due_date", { ascending: true });

    // Ignore results if the logged-in user changed.
    if (currentUserId !== userId) return;

    if (error) {
      console.error("Failed to load EMI schedules:", error);

      emis = [];
      renderSchedules();

      alert("Could not load cloud EMI schedules: " + error.message);
      return;
    }

    emis = (data || []).map(x => ({
      id: x.id,
      name: x.loan_name,
      amount: Number(x.installment_amount),
      due: x.first_due_date || "",
      start: x.start_date || "",
      end: x.end_date || "",
      reminder: Number(x.reminder_days || 3)
    }));

    renderSchedules();

  } catch (error) {
    if (currentUserId !== userId) return;

    console.error("Unexpected EMI loading error:", error);

    emis = [];
    renderSchedules();

    alert("Unable to load EMI schedules. Please check your connection and try again.");
  }
}


// ==========================================
// Load credit-card schedules from Supabase
// ==========================================

async function loadCards() {
  const userId = currentUserId;

  if (!userId) {
    cards = [];
    renderSchedules();
    return;
  }

  try {
    const { data, error } = await supabaseClient
      .from("payment_cards")
      .select("*")
      .eq("user_id", userId)
      .eq("is_active", true)
      .order("created_at", { ascending: true });

    if (currentUserId !== userId) return;

    if (error) {
      console.error("Failed to load credit cards:", error);
      cards = [];
      renderSchedules();
      alert("Could not load cloud credit cards: " + error.message);
      return;
    }

    cards = (data || []).map(x => ({
      id: x.id,
      name: x.card_name,
      start: x.cycle_start_day,
      statement: x.statement_day,
      end: x.cycle_end_day,
      dueDay: x.due_day,
      dueDate: x.payment_due_date || "",
      issuer: x.issuer || "",
      lastFour: x.last_four || "",
      notes: x.notes || ""
    }));

    renderSchedules();

  } catch (error) {
    if (currentUserId !== userId) return;

    console.error("Unexpected credit-card loading error:", error);
    cards = [];
    renderSchedules();

    alert("Unable to load credit cards. Please check your connection and try again.");
  }
}
// ==========================================

function getCardPayables(cardId, includeSettled = false) {
  return rows.filter(x =>
    x.transactionKind === "payable" &&
    x.payableToType === "credit_card" &&
    x.payableToCardId === cardId &&
    (includeSettled || getPayableOutstanding(x) > 0.005)
  ).map(payable => ({
    payable,
    outstanding: getPayableOutstanding(payable),
    settled: getPayableSettled(payable.id),
    master: rows.find(x => x.id === payable.relatedTransactionId) || payable
  })).sort((a,b) =>
    String(a.payable.transactionDate || "").localeCompare(String(b.payable.transactionDate || ""))
  );
}

let activeCardDetailId = null;

let cardPaymentItems = [];
let cardPaymentTargetId = null;
let cardPaymentFullMode = true;

function renderCardPaymentAllocations() {
  const container = $("#cardPaymentAllocations");
  if (!container) return;
  if (cardPaymentFullMode) {
    container.hidden = true;
    const totalEl = $("#cardPaymentAllocationTotal");
    if (totalEl) totalEl.textContent = "";
    return;
  }
  container.hidden = false;
  container.innerHTML = `
    <div class="card-allocation-heading"><b>Choose purchases to cover</b><small>Enter how much of each purchase this payment should cover.</small></div>
    ${cardPaymentItems.map(item => `
      <div class="card-allocation-row" data-allocation-row="${safe(item.payable.id)}">
        <label class="card-allocation-choice">
          <input type="checkbox" data-allocation-select="${safe(item.payable.id)}" checked>
          <span><b>${safe(item.payable.desc || "Card purchase")}</b><small>Outstanding: ${fmt(item.outstanding)}</small></span>
        </label>
        <label class="card-allocation-amount">Pay now (₹)
          <input type="number" min="0.01" step="0.01" max="${Number(item.outstanding).toFixed(2)}" value="${Number(item.outstanding).toFixed(2)}" data-allocation-amount="${safe(item.payable.id)}">
        </label>
      </div>`).join("")}
    <div class="card-allocation-total"><span>Allocated amount</span><b id="cardPaymentAllocationTotal">₹0.00</b></div>
    <p class="hint" id="cardPaymentAllocationHint">Allocation total must equal the payment amount.</p>`;
  updateCardPaymentAllocationTotal();
}

function updateCardPaymentAllocationTotal() {
  const total = [...document.querySelectorAll("[data-allocation-select]:checked")]
    .reduce((sum, checkbox) => {
      const field = document.querySelector('[data-allocation-amount="' + checkbox.dataset.allocationSelect + '"]');
      return sum + Math.round(Number(field?.value || 0) * 100);
    }, 0) / 100;
  const totalEl = $("#cardPaymentAllocationTotal");
  if (totalEl) totalEl.textContent = fmt(total);
  const amount = Number($("#cardPaymentAmount").value || 0);
  const hint = $("#cardPaymentAllocationHint");
  if (hint) {
    const matches = Math.abs(Math.round(total * 100) - Math.round(amount * 100)) === 0;
    hint.textContent = matches ? "Allocation matches the payment amount." : "Remaining to allocate: " + fmt(Math.max(0, amount-total)) + (total > amount ? " · Reduce allocations by " + fmt(total-amount) : "");
    hint.classList.toggle("allocation-valid", matches);
  }
}

function openCardPaymentDialog(cardId, payableId) {
  const card = cards.find(x => x.id === cardId);
  if (!card) return alert("Credit card could not be found.");
  const all = getCardPayables(cardId);
  cardPaymentTargetId = payableId || null;
  cardPaymentItems = payableId ? all.filter(x => x.payable.id === payableId) : all;
  const outstanding = cardPaymentItems.reduce((sum,x) => sum + x.outstanding, 0);
  if (!cardPaymentItems.length || outstanding <= 0.005) return alert("There is no outstanding balance to pay.");

  $("#cardPaymentCardId").value = cardId;
  $("#cardPaymentPayableId").value = payableId || "";
  $("#cardPaymentTitle").textContent = payableId ? "Pay this purchase" : "Record credit card payment";
  $("#cardPaymentOutstanding").textContent = card.name + " · " + (payableId ? "Purchase outstanding: " : "Card outstanding: ") + fmt(outstanding);
  $("#cardPaymentAmount").value = outstanding.toFixed(2);
  $("#cardPaymentAmount").max = outstanding.toFixed(2);
  $("#cardPaymentDate").value = todayDate();
  $("#cardPaymentMethod").value = "cash";
  $("#cardPaymentReference").value = "";
  cardPaymentFullMode = true;
  $("#cardPaymentFullMode").checked = true;
  $("#cardPaymentFullModeLabel").textContent = payableId ? "Pay this purchase in full" : "Pay full card outstanding";
  $("#cardPaymentAmount").readOnly = true;
  renderCardPaymentAllocations();

  const select = $("#cardPaymentAccount");
  select.innerHTML = '<option value="">Select bank account</option>';
  accounts.filter(x => x.account_type === "bank").forEach(account => {
    const option = document.createElement("option");
    option.value = account.id;
    option.textContent = account.account_name;
    select.appendChild(option);
  });
  $("#cardPaymentAccountField").hidden = true;
  select.required = false;
  $("#cardPaymentDlg").showModal();
}

$("#cardPaymentFullMode").addEventListener("change", () => {
  cardPaymentFullMode = $("#cardPaymentFullMode").checked;
  const total = cardPaymentItems.reduce((sum,x) => sum + x.outstanding,0);
  $("#cardPaymentAmount").readOnly = cardPaymentFullMode;
  if (cardPaymentFullMode) {
    $("#cardPaymentAmount").value = total.toFixed(2);
  } else {
    $("#cardPaymentAmount").value = "";
    $("#cardPaymentAmount").focus();
  }
  renderCardPaymentAllocations();
});
$("#cardPaymentAmount").addEventListener("input", updateCardPaymentAllocationTotal);
$("#cardPaymentAllocations").addEventListener("input", event => {
  if (event.target.matches("[data-allocation-amount]")) updateCardPaymentAllocationTotal();
});
$("#cardPaymentAllocations").addEventListener("change", event => {
  if (event.target.matches("[data-allocation-select]")) {
    const field = document.querySelector('[data-allocation-amount="' + event.target.dataset.allocationSelect + '"]');
    if (field) field.disabled = !event.target.checked;
  }
  updateCardPaymentAllocationTotal();
});
$("#cardPaymentMethod").addEventListener("change", () => {
  const bank = $("#cardPaymentMethod").value === "bank";
  $("#cardPaymentAccountField").hidden = !bank;
  $("#cardPaymentAccount").required = false;
});
$("#cancelCardPayment").addEventListener("click", () => $("#cardPaymentDlg").close());

$("#cardPaymentForm").addEventListener("submit", async event => {
  event.preventDefault();
  const userId = currentUserId;
  if (!userId) return alert("Please log in before recording a card payment.");
  const cardId = $("#cardPaymentCardId").value;
  const amount = Number($("#cardPaymentAmount").value);
  const paymentDate = $("#cardPaymentDate").value;
  const method = $("#cardPaymentMethod").value;
  const accountId = method === "bank"
    ? $("#cardPaymentAccount").value
    : method === "cash"
      ? getPhysicalCashAccountId()
      : null;
  if (method === "cash" && !accountId) return alert("Physical Cash account is unavailable. Refresh the page and try again.");
  const note = $("#cardPaymentReference").value.trim();

  if (!Number.isFinite(amount) || amount <= 0 || Math.round(amount*100) !== amount*100) return alert("Enter a valid amount with up to two decimal places.");
  if (!paymentDate) return alert("Select the payment date.");
  

  const open = getCardPayables(cardId);
  let allocations = [];
  if (cardPaymentFullMode) {
    const eligible = cardPaymentTargetId ? open.filter(x => x.payable.id === cardPaymentTargetId) : open;
    const total = eligible.reduce((sum,x) => sum+x.outstanding,0);
    if (Math.abs(Math.round(total*100)-Math.round(amount*100)) !== 0) return alert("The outstanding balance changed. Please reopen the payment dialog.");
    allocations = eligible.filter(x => x.outstanding > 0.005).map(x => ({
      payable_transaction_id:x.payable.id, amount:Math.round(x.outstanding*100)/100
    }));
  } else {
    allocations = [...document.querySelectorAll("[data-allocation-select]:checked")].map(checkbox => {
      const id = checkbox.dataset.allocationSelect;
      const field = document.querySelector('[data-allocation-amount="' + id + '"]');
      return { payable_transaction_id:id, amount:Number(field?.value || 0) };
    });
    const invalid = allocations.some(x => !Number.isFinite(x.amount) || x.amount <= 0 || Math.round(x.amount*100)!==x.amount*100);
    if (!allocations.length || invalid) return alert("Select at least one purchase and enter a valid amount for each.");
    const allocated = allocations.reduce((sum,x)=>sum+Math.round(x.amount*100),0);
    if (allocated !== Math.round(amount*100)) return alert("The selected transaction amounts must add up exactly to the payment amount.");
    for (const allocation of allocations) {
      const item = open.find(x=>x.payable.id===allocation.payable_transaction_id);
      if (!item || allocation.amount > item.outstanding + 0.005) return alert("An allocation exceeds the selected purchase's remaining balance. Refresh and try again.");
    }
  }

  const button = $("#cardPaymentForm").querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = "Recording...";
  try {
    const result = await supabaseClient.rpc("record_card_payment", {
      p_payment_card_id:cardId,
      p_amount:amount,
      p_payment_date:paymentDate,
      p_payment_method:method,
      p_payment_account_id:accountId,
      p_allocations:allocations,
      p_reference_note:note || null
    });
    if (currentUserId !== userId) return;
    if (result.error) throw result.error;
    $("#cardPaymentDlg").close();
    await Promise.all([loadTransactions(),loadTransactionSettlements(),loadCards()]);
    if (currentUserId !== userId) return;
    render();
    renderSchedules();
    if (activeCardDetailId === cardId) showCardTransactions(cardId, "pending");
    alert("Card payment recorded. Selected purchase balances have been updated.");
  } catch (error) {
    console.error("Card payment failed:",error);
    alert("Could not record card payment: " + (error.message || "Please try again."));
  } finally {
    button.disabled = false;
    button.textContent = "Record payment";
  }
});

let activeCardPassbookTab = "pending";

function resolveCardMaster(item, cardId) {
  const linked = item.payable.relatedTransactionId
    ? rows.find(x => x.id === item.payable.relatedTransactionId)
    : null;
  if (linked) return linked;

  // Older records may lack related_transaction_id. Only use a safe,
  // unambiguous match on card, amount and purchase date.
  const candidates = rows.filter(x =>
    x.transactionKind !== "payable" &&
    x.paymentCardId === cardId &&
    Number(x.amt) === Number(item.payable.amt) &&
    String(x.transactionDate || "") === String(item.payable.transactionDate || "")
  );
  return candidates.length === 1 ? candidates[0] : null;
}

function showCardTransactions(cardId, tab = activeCardPassbookTab) {
  const card = cards.find(x => String(x.id) === String(cardId));
  if (!card) {
    console.warn("Credit card passbook could not find card:", cardId);
    return;
  }
  cardId = String(card.id);
  activeCardDetailId = cardId;
  activeCardPassbookTab = tab;

  const allItems = getCardPayables(cardId, true);
  const openItems = allItems.filter(x => x.outstanding > 0.005);
  const total = openItems.reduce((sum,x) => sum + x.outstanding,0);
  const history = transactionSettlements
    .filter(x => x.settlement_type === "payable" &&
      allItems.some(item => item.payable.id === x.payable_transaction_id))
    .sort((a,b) => String(b.settlement_date || "").localeCompare(String(a.settlement_date || "")));

  $("#balanceDetailTitle").textContent = card.name + " · Passbook";
  $("#balanceDetailSummary").innerHTML = `
    <div class="modal-dashboard">
      <div class="modal-dashboard-hero">
        <span class="modal-eyebrow">CURRENT CARD OUTSTANDING</span>
        <strong>${fmt(total)}</strong>
        <small>${openItems.length} pending / partially paid purchase${openItems.length === 1 ? "" : "s"}</small>
      </div>
      <div class="modal-dashboard-metrics">
        <div><span>To be paid</span><b>${fmt(total)}</b></div>
        <div><span>Pending purchases</span><b>${openItems.length}</b></div>
      </div>
    </div>`;
  $("#balanceDetailHeaderActions").innerHTML = `
    <button type="button" class="secondary passbook-action" id="showCardPaymentHistory" aria-pressed="${tab === "history"}">Payment history</button>
    <button type="button" class="passbook-action passbook-primary" id="payWholeCard" ${total <= 0.005 ? "disabled" : ""}>Record payment</button>`;

  const transactionHtml = openItems.length ? openItems.map(item => {
    const master = resolveCardMaster(item, cardId);
    const displayRecord = master || item.payable;
    const masterId = master?.id || "";
    return `
      <article class="item card-passbook-entry">
        <button type="button" class="card-passbook-linked" ${masterId ? `data-card-master="${safe(masterId)}" data-card-id="${safe(cardId)}"` : "disabled"}>
          <b>${safe(displayRecord.desc || "Card purchase")}</b>
          <small>Purchase date: ${safe(displayRecord.transactionDate || item.payable.transactionDate || "Date not recorded")}</small>
          <small>Original expense: ${fmt(master?.amt ?? item.payable.amt)}</small>
          ${master ? '<small class="linked-record-label">Linked original expense · View details</small>' : '<small class="linked-record-warning">Original expense link not found · Showing payable record</small>'}
          <small>Card bill paid: ${fmt(item.settled)} · Remaining: ${fmt(item.outstanding)}</small>
        </button>
        <div class="right">
          <strong>${fmt(item.outstanding)}</strong>
          <small class="card-passbook-balance">To be paid</small>
          <button type="button" class="card-passbook-pay" data-card-payable="${safe(item.payable.id)}" data-card-id="${safe(cardId)}">Pay</button>
        </div>
      </article>`;
  }).join("") : '<p class="hint passbook-empty">No pending purchases on this card.</p>';

  const historyHtml = history.length ? history.map(payment => {
    const item = allItems.find(x => x.payable.id === payment.payable_transaction_id);
    const master = item ? resolveCardMaster(item, cardId) : null;
    const paymentNote = String(payment.notes || "");
    const paymentId = paymentNote.startsWith("CARD_PAYMENT:") ? paymentNote.slice("CARD_PAYMENT:".length) : "";
    return `
      <article class="item card-payment-history-entry">
        <div>
          <b>${safe(master?.desc || item?.payable.desc || "Card payment")}</b>
          <small>Paid on ${safe(payment.settlement_date || "Date not recorded")}</small>
          <small>${safe(paymentNote.startsWith("CARD_PAYMENT:") ? "Credit card bill payment" : paymentNote || "Payment recorded")}</small>
          <small>Linked purchase: ${safe(master?.desc || "Original expense link unavailable")}</small>
        </div>
        <div class="right"><strong>${fmt(payment.amount)}</strong><small>Paid</small></div>
      </article>`;
  }).join("") : '<p class="hint passbook-empty">No payment history recorded for this card yet.</p>';

  $("#balanceDetailTransactions").innerHTML = tab === "history"
    ? `<section class="card-passbook-section"><div class="passbook-section-heading"><h3>Past payments</h3><span>${history.length} payment entries</span></div>${historyHtml}</section>`
    : `<section class="card-passbook-section"><div class="passbook-section-heading"><h3>Pending transactions</h3><span>${openItems.length} purchases</span></div>${transactionHtml}</section>`;

  // Populate the passbook first, then explicitly open its dialog.
  const passbookDialog = $("#balanceDetailDlg");
  passbookDialog.classList.remove("person-ledger-open");
  if (!passbookDialog.open) passbookDialog.showModal();
}

// Each credit-card passbook button gets its own click handler when rendered.
$("#balanceDetailHeaderActions").addEventListener("click", event => {
  if (event.target.closest("#payWholeCard") && activeCardDetailId) openCardPaymentDialog(activeCardDetailId,null);
  if (event.target.closest("#showCardPaymentHistory") && activeCardDetailId) showCardTransactions(activeCardDetailId,"history");
});
$("#balanceDetailTransactions").addEventListener("click", event => {
  const button = event.target.closest("[data-card-payable]");
  if (button) {
    event.stopImmediatePropagation();
    openCardPaymentDialog(button.dataset.cardId,button.dataset.cardPayable);
  }
});

// Save EMI schedules (temporary local)
// ==========================================

function saveEmis() {
  localStorage.setItem(EMIKEY, JSON.stringify(emis));
  renderSchedules();
}


// ==========================================
// Render credit cards and EMI schedules
// ==========================================
function renderSchedules() {

  $("#cards").innerHTML = cards.length
    ? cards.map(c => {
        const outstanding = getCardPayables(c.id).reduce((sum,item) => sum + item.outstanding,0);
        return '<div class="item credit-card-item">' +
          '<button type="button" class="credit-card-open" data-card-view="' + safe(c.id) + '">' +
          '<span class="credit-card-main"><b>' + safe(c.name) +
          '</b><small class="credit-card-outstanding">Outstanding <strong>' + fmt(outstanding) +
          '</strong></small><small>Cycle ' + safe(c.start ?? "—") + '–' +
          safe(c.end ?? "—") + ' · Statement day ' + safe(c.statement ?? "—") +
          '</small><small>Payment due: ' + safe(c.dueDate || "Not specified") +
          '</small></span></button><div class="right"><button type="button" class="edit" data-card="' +
          safe(c.id) + '">Remove</button></div></div>';
      }).join("")
    : '<p class="hint">No cards added yet.</p>';

  // Bind directly to native buttons rather than relying on delegated clicks
  // from a role=button div. This is more reliable for touch interaction.
  $("#cards").querySelectorAll(".credit-card-open[data-card-view]").forEach(button => {
    button.addEventListener("click", () => {
      showCardTransactions(button.dataset.cardView, "pending");
    });
  });

  $("#emis").innerHTML = emis.length
    ? emis.map((x, i) => `
        <div class="item">
          <div>
            <b>${safe(x.name)}</b>
            <small>${fmt(x.amount)} monthly · Next due ${safe(x.due)}</small>
            <small>
              Reminder ${x.reminder} day(s) before
              ${x.end ? " · Ends " + safe(x.end) : ""}
            </small>
          </div>

          <div class="right">
            <button class="edit" data-emi="${i}">Remove</button>
          </div>
        </div>
      `).join("")
    : '<p class="hint">No recurring EMIs added yet.</p>';
}

// ==========================================
// Credit-card dialog handlers (Supabase)
// ==========================================

$("#addCard").onclick = () => {
  if (!currentUserId) {
    alert("Please log in before adding a credit card.");
    return;
  }

  $("#cardDlg").showModal();
};

$("#cancelCard").onclick = () => $("#cardDlg").close();

$("#cardForm").onsubmit = async e => {
  e.preventDefault();

  const userId = currentUserId;

  if (!userId) {
    alert("Please log in before adding a credit card.");
    return;
  }

  const name = $("#cardName").value.trim();
  const start = Number($("#cycleStart").value);
  const statement = Number($("#statementDay").value);
  const end = Number($("#cycleEnd").value);
  const dueDay = Number($("#cardDueDay").value);
  const dueDate = $("#cardDueDate").value || null;

  if (!name) {
    alert("Please enter a card name.");
    return;
  }

  for (const [label, value] of [
    ["Cycle start day", start],
    ["Statement day", statement],
    ["Cycle end day", end],
    ["Payment due day", dueDay]
  ]) {
    if (!Number.isInteger(value) || value < 1 || value > 31) {
      alert(label + " must be between 1 and 31.");
      return;
    }
  }

  const payload = {
    user_id: userId,
    card_name: name,
    cycle_start_day: start,
    statement_day: statement,
    cycle_end_day: end,
    due_day: dueDay,
    payment_due_date: dueDate,
    is_active: true
  };

  try {
    console.log("Saving credit card:", payload);
    
    const { data, error } = await supabaseClient
      .from("payment_cards")
      .insert(payload)
      .select("id, user_id, card_name")
      .single();
    
    console.log("Supabase insert response:", { data, error });
    
    if (currentUserId !== userId) return;

    if (error) {
      console.error("Failed to save credit card:", error);
      alert("Could not save credit card: " + error.message);
      return;
    }

    $("#cardDlg").close();
    e.target.reset();

    await loadCards();
    populatePaymentDropdowns();

  } catch (error) {
    console.error("Unexpected credit-card save error:", error);
    alert("Unable to save credit card. Please try again.");
  }
};
// ==========================================
// EMI dialog handlers (Supabase)
// ==========================================

$("#addEmi").onclick = () => $("#emiDlg").showModal();

$("#cancelEmi").onclick = () => $("#emiDlg").close();

$("#emiForm").onsubmit = async e => {
  e.preventDefault();

  if (!currentUserId) {
    alert("Please log in before adding an EMI schedule.");
    return;
  }

  const name = $("#emiName").value.trim();
  const amount = Number($("#emiAmount").value);
  const due = $("#emiDue").value;
  const start = $("#emiStart").value || null;
  const end = $("#emiEnd").value || null;
  const reminder = Number($("#emiReminder").value);
  
  if (!name || !due || !Number.isFinite(amount) || amount <= 0) {
    alert("Please enter a valid EMI name, amount and due date.");
    return;
  }

  if (end && start && end < start) {
    alert("End date cannot be earlier than start date.");
    return;
  }

  const dueDay = new Date(due + "T00:00:00").getDate();

  const { error } = await supabaseClient
    .from("emi_schedules")
    .insert({
      user_id: currentUserId,
      lender_name: "Not specified",
      loan_name: name,
      installment_amount: amount,
      first_due_date: due,
      due_day: dueDay,
      start_date: start,
      end_date: end,
      reminder_days: reminder,
      is_active: true
    });

  if (error) {
    console.error("Failed to save EMI schedule:", error);
    alert("Could not save EMI schedule: " + error.message);
    return;
  }

  await loadEmis();

  $("#emiDlg").close();
  e.target.reset();
};
// ==========================================
// Remove credit-card or EMI schedule
// ==========================================

document.addEventListener("click", async e => {

  // Remove credit card from Supabase
  if (e.target.dataset.card !== undefined) {

    const userId = currentUserId;
    const cardId = e.target.dataset.card;

    if (!userId) {
      alert("Please log in before removing a credit card.");
      return;
    }

    const confirmed = confirm(
      "Are you sure you want to remove this credit card?"
    );

    if (!confirmed) return;

    try {
      const { error } = await supabaseClient
        .from("payment_cards")
        .delete()
        .eq("id", cardId)
        .eq("user_id", userId);

      if (currentUserId !== userId) return;

      if (error) {
        console.error("Failed to remove credit card:", error);
        alert("Could not remove credit card: " + error.message);
        return;
      }

      await loadCards();
      populatePaymentDropdowns();

    } catch (error) {
      console.error("Unexpected credit-card removal error:", error);
      alert("Unable to remove credit card. Please try again.");
    }

    return;
  }


  // Remove EMI from Supabase
  if (e.target.dataset.emi !== undefined) {

    if (!currentUserId) {
      alert("Please log in before removing an EMI schedule.");
      return;
    }

    const index = Number(e.target.dataset.emi);
    const selectedEmi = emis[index];

    if (!selectedEmi || !selectedEmi.id) {
      alert("Could not identify this cloud EMI schedule.");
      return;
    }

    const confirmed = confirm(
      "Are you sure you want to remove this EMI schedule?"
    );

    if (!confirmed) return;

    const userId = currentUserId;

    const { error } = await supabaseClient
      .from("emi_schedules")
      .delete()
      .eq("id", selectedEmi.id)
      .eq("user_id", userId);

    if (currentUserId !== userId) return;

    if (error) {
      console.error("Failed to remove EMI schedule:", error);
      alert("Could not remove EMI schedule: " + error.message);
      return;
    }

    await loadEmis();
  }

});
// ==========================================
// Save reminder preferences (local)
// ==========================================

$("#saveReminder").onclick = () => {

  prefs = {
    email: $("#reminderEmail").value,
    days: +$("#reminderDays").value
  };

  localStorage.setItem(PREFKEY, JSON.stringify(prefs));

  $("#reminderState").textContent =
    "Preferences saved on this device. Email reminders will start only after cloud email delivery is configured.";
};


// ==========================================
// Initial rendering
// ==========================================

renderSchedules();

// Supabase authentication
const authPanel = document.getElementById("authPanel");
const loginForm = document.getElementById("loginForm");
const authMessage = document.getElementById("authMessage");

let currentUserId = null;

function startInactivityTracking() { if (currentUserId) window.payablesSessionPolicy.start(supabaseClient, currentUserId); }
function stopInactivityTracking() { window.payablesSessionPolicy.stop(); }

// Restore the page the user originally requested after authentication.
function getSafeReturnTarget() {
  const raw = new URLSearchParams(window.location.search).get("returnTo");
  if (!raw) return null;
  try {
    const target = new URL(raw, window.location.origin);
    const allowed = new Set(["index.html", "cashbook.html", "sms-capture.html", "sms-admin.html"]);
    const file = target.pathname.split("/").filter(Boolean).pop() || "index.html";
    if (target.origin !== window.location.origin || !allowed.has(file)) return null;
    return target.pathname + target.search + target.hash;
  } catch (_) { return null; }
}
let returnNavigationHandled = false;
function restoreRequestedPage(session) {
  if (!session || returnNavigationHandled) return;
  const target = getSafeReturnTarget();
  if (!target) return;
  returnNavigationHandled = true;
  const targetUrl = new URL(target, window.location.origin);
  const currentFile = window.location.pathname.split("/").filter(Boolean).pop() || "index.html";
  const targetFile = targetUrl.pathname.split("/").filter(Boolean).pop() || "index.html";
  if (targetFile === currentFile) {
    if (targetUrl.hash) window.location.hash = targetUrl.hash;
    window.history.replaceState({}, "", window.location.pathname + window.location.hash);
    return;
  }
  window.location.replace(target);
}

async function loadDashboardCashBookSummary(userId) {
  const openingEl = document.getElementById("dashboardCashbookOpening");
  const closingEl = document.getElementById("dashboardCashbookClosing");
  const changeEl = document.getElementById("dashboardCashbookChange");
  const accountsEl = document.getElementById("dashboardCashbookAccounts");
  if (!openingEl || !closingEl || !changeEl || !accountsEl || !userId) return;
  const money = value => "₹" + Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const month = todayDate().slice(0, 7);
  const monthStart = month + "-01";
  try {
    const [accountsResult, movementsResult, openingsResult] = await Promise.all([
      supabaseClient.from("bank_accounts").select("id,account_name").eq("user_id", userId).eq("is_active", true),
      supabaseClient.from("cash_movements").select("account_id,movement_date,direction,amount").eq("user_id", userId),
      supabaseClient.from("cashbook_opening_balances").select("account_id,month,opening_balance").eq("user_id", userId)
    ]);
    for (const result of [accountsResult, movementsResult, openingsResult]) if (result.error) throw result.error;
    const activeAccounts = accountsResult.data || [];
    const movements = movementsResult.data || [];
    const openingRows = openingsResult.data || [];
    let totalOpening = 0, totalClosing = 0;
    for (const account of activeAccounts) {
      const explicit = new Map(openingRows.filter(x => x.account_id === account.id).map(x => [String(x.month).slice(0,7), Number(x.opening_balance || 0)]));
      let opening;
      if (explicit.has(month)) opening = explicit.get(month);
      else {
        // Match Cash Book's carry-forward logic when the selected month's opening was not manually set.
        let cursor = new Date(monthStart + "T00:00:00");
        opening = 0;
        for (let depth = 0; depth < 36; depth++) {
          cursor.setMonth(cursor.getMonth() - 1);
          const previous = cursor.getFullYear() + "-" + String(cursor.getMonth()+1).padStart(2,"0");
          const net = movements.filter(x => x.account_id === account.id && String(x.movement_date).slice(0,7) === previous)
            .reduce((sum,x) => sum + (x.direction === "in" ? 1 : -1) * Number(x.amount || 0), 0);
          if (explicit.has(previous)) { opening = explicit.get(previous) + net; break; }
          opening += net;
        }
      }
      const monthNet = movements.filter(x => x.account_id === account.id && String(x.movement_date).slice(0,7) === month)
        .reduce((sum,x) => sum + (x.direction === "in" ? 1 : -1) * Number(x.amount || 0), 0);
      totalOpening += opening;
      totalClosing += opening + monthNet;
    }
    const delta = totalClosing - totalOpening;
    openingEl.textContent = money(totalOpening);
    closingEl.textContent = money(totalClosing);
    changeEl.textContent = (delta > 0 ? "+" : delta < 0 ? "−" : "") + money(Math.abs(delta));
    changeEl.classList.toggle("is-negative", delta < 0);
    accountsEl.textContent = activeAccounts.length
      ? activeAccounts.length + " active Cash Book account" + (activeAccounts.length === 1 ? "" : "s") + " · " + new Date(monthStart + "T00:00:00").toLocaleDateString("en-IN", {month:"long",year:"numeric"})
      : "No active Cash Book accounts yet";
  } catch (error) {
    console.error("Cash Book dashboard summary failed:", error);
    openingEl.textContent = closingEl.textContent = changeEl.textContent = "—";
    accountsEl.textContent = "Unable to load Cash Book balances. Open Cash Book to retry.";
  }
}

function updateAuthUI(session) {
  const isLoggedIn = !!session;

  currentUserId = session?.user?.id || null;

  if (isLoggedIn) {
    startInactivityTracking();
  } else {
    stopInactivityTracking();
  }

  authPanel.style.display = isLoggedIn ? "none" : "grid";

  document.querySelector("main").style.display =
    isLoggedIn ? "block" : "none";

  $("#logoutBtn").style.display =
    isLoggedIn ? "inline-block" : "none";

  const welcomeMessage = document.getElementById("welcomeMessage");

  if (isLoggedIn) {
    const fullName = session.user.user_metadata?.full_name;
    const displayName = fullName || session.user.email;

    welcomeMessage.textContent = `Welcome, ${displayName}!`;
  } else {
    welcomeMessage.textContent = "";
  }
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const email = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;

  setAuthMessage("Signing in...", "info");

  try {
    const { data, error } = await supabaseClient.auth.signInWithPassword({
      email,
      password
    });

    if (error) {
      setAuthMessage("Invalid email or password. Please try again.", "error");
      return;
    }

    updateAuthUI(data.session);
    restoreRequestedPage(data.session);
    loginForm.reset();
    setAuthMessage("", "");
  } catch (error) {
    console.error("Login error:", error);
    setAuthMessage("Unable to sign in. Please check your connection and try again.", "error");
  }
});

document.getElementById("forgotPasswordBtn").addEventListener("click", async () => {
  const email = document.getElementById("loginEmail").value.trim();

  if (!email) {
    setAuthMessage("Please enter your registered email address first.", "error");
    return;
  }

  setAuthMessage("Sending password reset email...", "info");

  try {
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin
    });

    if (error) {
      console.error("Password reset request failed:", error);
      setAuthMessage(error.message, "error");
      return;
    }

    setAuthMessage(
      "Password reset link sent! Please check your email.",
      "success"
    );

  } catch (error) {
    console.error("Unexpected password reset error:", error);

    setAuthMessage(
      "Unable to send the reset email. Please check your connection and try again.",
      "error"
    );
  }
});

// Switch between Login and Sign Up
const loginSection = document.getElementById("loginSection");
const signupSection = document.getElementById("signupSection");
const showSignupBtn = document.getElementById("showSignupBtn");
const showLoginBtn = document.getElementById("showLoginBtn");

showSignupBtn.addEventListener("click", () => {
  loginSection.style.display = "none";
  signupSection.style.display = "block";
  authMessage.textContent = "";
  authMessage.className = "auth-message";
});

showLoginBtn.addEventListener("click", () => {
  signupSection.style.display = "none";
  loginSection.style.display = "block";
  authMessage.textContent = "";
  authMessage.className = "auth-message";
});

function setAuthMessage(message, type = "info") {
  authMessage.textContent = message;
  authMessage.className = `auth-message ${type}`;
}

function getSignupErrorMessage(error) {
  const message = (error.message || "").toLowerCase();
  const code = error.code || "";

  if (
    code === "23505" ||
    message.includes("duplicate key") ||
    message.includes("unique constraint")
  ) {
    return "A record already exists. If you already registered, please try signing in.";
  }

  if (
    message.includes("already registered") ||
    message.includes("already exists")
  ) {
    return "This email may already be registered. Please try signing in.";
  }

  if (message.includes("invalid email")) {
    return "Please enter a valid email address.";
  }

  if (
    message.includes("password") &&
    (message.includes("weak") || message.includes("length"))
  ) {
    return "Your password does not meet the security requirements.";
  }

  if (
    code === "over_email_send_rate_limit" ||
    message.includes("rate limit") ||
    message.includes("email rate limit")
  ) {
    return "Too many verification emails have been requested. Please wait a while before trying again.";
  }

  if (message.includes("database error saving new user")) {
    return "We couldn't create your account because of a database error. Please try again later.";
  }

  return "We couldn't create your account. Please try again. If the problem continues, contact us.";
}
const signupForm = document.getElementById("signupForm");

signupForm.addEventListener("submit", async event => {
  event.preventDefault();

  const fullName = document.getElementById("signupName").value.trim();
  const email = document.getElementById("signupEmail").value.trim();
  const password = document.getElementById("signupPassword").value;
  const confirmPassword =
    document.getElementById("signupConfirmPassword").value;

  if (!fullName) {
    setAuthMessage("Please enter your full name.", "error");
    return;
  }

  if (password !== confirmPassword) {
    setAuthMessage("Passwords do not match.", "error");
    return;
  }

  setAuthMessage("Creating your account...", "info");

  try {
    const normalizedEmail = email.trim().toLowerCase();
    const { data, error } = await supabaseClient.auth.signUp({
      email: normalizedEmail,
      password,
      options: {
        data: {
          full_name: fullName
        }
      }
    });

    if (error) {
      console.error("Signup failed:", {
        message: error.message,
        code: error.code,
        status: error.status
      });

      setAuthMessage(getSignupErrorMessage(error), "error");

      // Keep all form values when signup fails.
      return;
    }
    // Check whether Supabase identified this as an existing email.
    if (
      data.user &&
      Array.isArray(data.user.identities) &&
      data.user.identities.length === 0
    ) {
      setAuthMessage(
        "This email is already registered. Please sign in instead.",
        "error"
      );
      return;
    }
    
    if (!data.user) {
      setAuthMessage(
        "Account creation could not be confirmed. Please try again.",
        "error"
      );
      return;
    }

    // Reset the form only after successful signup.
    signupForm.reset();

    if (data.session) {
      setAuthMessage("Account created successfully!", "success");
      updateAuthUI(data.session);
    } else {
      setAuthMessage(
        "Registration successful! Please check your email to verify your account before signing in.",
        "success"
      );
    }

  } catch (error) {
    console.error("Unexpected signup error:", error);

    setAuthMessage(
      "Unable to connect right now. Please check your internet connection and try again.",
      "error"
    );

    // Form values remain unchanged.
  }
});

function initializeAuth() {
  supabaseClient.auth.onAuthStateChange((event, session) => {
    document.documentElement.dataset.dashboardReady = "false";

    if (event === "PASSWORD_RECOVERY") {
      updateAuthUI(null);

      document.getElementById("loginSection").style.display = "none";
      document.getElementById("signupSection").style.display = "none";
      document.getElementById("resetPasswordSection").style.display = "block";

      authMessage.textContent = "";
      return;
    }
    const previousUserId = currentUserId;
    
    updateAuthUI(session);
    if (event === "INITIAL_SESSION" && session) restoreRequestedPage(session);
    
    // Clear previous account data when the logged-in user changes.
    if (previousUserId !== currentUserId) {
      rows = [];
      emis = [];
      cards = [];
      people = [];
      accounts = [];
      expenseCategories = [];
      transactionSplits = [];
      transactionSettlements = [];
      settlements = [];
    
      render();
      renderSchedules();
      renderPeople();
    }
    
    if (session) {
      setTimeout(async () => {
        // Load each dashboard dataset independently. A failure in an unrelated
        // section (for example EMIs or cards) must not prevent balances and people
        // from refreshing after transactions and participant splits have loaded.
        const loadResults = await Promise.allSettled([
          loadTransactions(),
          loadEmis(),
          loadCards(),
          loadPeople(),
          loadAccounts(),
          loadCategories(),
          loadTransactionSplits(),
          loadTransactionSettlements(),
          loadDashboardCashBookSummary(session.user.id)
        ]);

        loadResults.forEach((result, index) => {
          if (result.status === "rejected") {
            console.error("Dashboard data loader failed:", index, result.reason);
          }
        });

        // Always recalculate totals after the independent data loads settle.
        render();
        renderPeople();
        renderSchedules();
        populatePaymentDropdowns();
        document.documentElement.dataset.dashboardReady = "true";
      }, 0);
    } else {
            rows = [];
            emis = [];
            cards = [];
            people = [];
            accounts = [];
            expenseCategories = [];
            transactionSplits = [];
            transactionSettlements = [];
            settlements = [];
          
            renderPeople();
          
            render();
            renderSchedules();
          }
  });
}
$("#logoutBtn").onclick = async () => {
  const { error } = await supabaseClient.auth.signOut({ scope: "local" });

  if (error) {
    alert("Logout failed: " + error.message);
  }
};
document.getElementById("resetPasswordForm").addEventListener("submit", async (event) => {
  event.preventDefault();

  const newPassword = document.getElementById("newPassword").value;
  const confirmPassword = document.getElementById("confirmNewPassword").value;

  if (newPassword !== confirmPassword) {
    setAuthMessage("Passwords do not match.", "error");
    return;
  }

  setAuthMessage("Updating password...", "info");

  try {
    const { error } = await supabaseClient.auth.updateUser({
      password: newPassword
    });

    if (error) {
      console.error("Password update failed:", error);
      setAuthMessage(error.message, "error");
      return;
    }

    const { error: signOutError } = await supabaseClient.auth.signOut();

    if (signOutError) {
      console.error("Sign out after password update failed:", signOutError);
    }

    document.getElementById("resetPasswordForm").reset();

    document.getElementById("resetPasswordSection").style.display = "none";
    document.getElementById("signupSection").style.display = "none";
    document.getElementById("loginSection").style.display = "block";

    authPanel.style.display = "block";
    document.querySelector("main").style.display = "none";

    setAuthMessage(
      "Password updated successfully. Please sign in with your new password.",
      "success"
    );

  } catch (error) {
    console.error("Unexpected password update error:", error);
    setAuthMessage("Unable to update your password. Please try again.", "error");
  }
});
initializeAuth();