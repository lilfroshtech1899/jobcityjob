/* ========== Jobcityjob Application Logic ==========
 * All persistent data is stored in MySQL via the PHP API and the JCDB
 * module. Only lightweight UI prefs (lang / currency) use localStorage.
 */
let currentUser = null;
let currentLang = "en";
let currentCurrency = "USD";
let selectedCandidates = [];
let pendingUnlock = null;

// Versioned currency preference key. A new key lets us drop the old NGN
// default that was saved in visitors' browsers by earlier builds.
const CURRENCY_STORAGE_KEY = "jobcityjob_currency_v2";
const DEFAULT_CURRENCY = "USD";

// The unlock fee is administered from /desk (stored in jc_settings). It
// starts at the bundled fallback and is refreshed from the API on load so a
// price change automatically applies to future payments on every device.
let unlockPriceNGN = (typeof BASE_PRICE_NGN !== "undefined") ? BASE_PRICE_NGN : 100;
let priceReviewNote = (typeof PRICE_REVIEW_NOTE !== "undefined") ? PRICE_REVIEW_NOTE : "";
let userNotifications = [];
let userUnreadCount = 0;
let homeCountriesCount = 0;
let homeStatsTimer = null;
let searchRunning = false;

const SPA_PAGE_IDS = new Set([
  "home", "how", "pricing", "about", "employee-dash", "employee-form",
  "employer-dash", "employer-form", "payment", "blog", "ratings", "admin"
]);
const modalReturnFocus = new WeakMap();
let generatedFieldId = 0;

// Local 3D UI icons — CC0 renders from 3dicons.co (see assets/icons/3d/).
function icon3d(name, className = "") {
  const cls = "icon3d" + (className ? " " + className : "");
  return `<img src="assets/icons/3d/${name}.png" class="${cls}" alt="" aria-hidden="true" />`;
}

const adminState = {
  tab: "overview",
  stats: null,
  employers: [],
  employees: [],
  employersLoaded: false,
  employeesLoaded: false,
  payments: [],
  paymentsSummary: null,
  paymentFilter: "all",
  sent: [],
  notifications: [],
  unread: 0
};

function setMenuState(open) {
  const toggle = document.getElementById("mobileToggle");
  const menu = document.getElementById("navLinks");
  if (!menu) return;
  menu.classList.toggle("open", open);
  if (toggle) {
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
  }
}

function updateActiveNav(pageId) {
  document.querySelectorAll("[data-action='page'][data-page]").forEach(link => {
    const active = link.getAttribute("data-page") === pageId;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}

function pageFromLocation() {
  const path = location.pathname.replace(/\/+$/, "").toLowerCase();
  const hash = (location.hash || "").replace(/^#\/?/, "").split("?")[0].toLowerCase();
  if (hash === "desk" || path === "/desk") return "admin";
  if (SPA_PAGE_IDS.has(hash) && hash !== "admin") return hash;
  return null;
}

function syncPageUrl(pageId, mode) {
  if (!mode || mode === "none") return;
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const atDeskPath = path.toLowerCase() === "/desk";
  const hash = pageId === "admin" ? "#desk" : "#" + pageId;
  let url;
  if (atDeskPath && pageId !== "admin") url = "/" + location.search + hash;
  else if (atDeskPath) url = path + location.search + hash;
  else url = path + location.search + hash;
  try {
    history[mode === "replace" ? "replaceState" : "pushState"]({ page: pageId }, "", url);
  } catch (_) {
    // History can be restricted in sandboxed previews; navigation still works.
  }
}

function associateFormLabels(root = document) {
  const scope = root instanceof Element ? root : document;
  scope.querySelectorAll("label:not([for])").forEach(label => {
    if (label.querySelector("input, select, textarea")) return;
    const next = label.nextElementSibling;
    if (!next) return;
    let control = null;
    if (next.matches("input:not([type='hidden']), select, textarea")) control = next;
    else control = next.querySelector("input:not([type='hidden']), select, textarea");
    if (!control) return;
    if (!control.id) {
      const base = control.name || control.type || "field";
      control.id = "field-" + base.replace(/[^A-Za-z0-9_-]+/g, "-") + "-" + (++generatedFieldId);
    }
    label.htmlFor = control.id;
  });
}

function focusableIn(root) {
  const selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll(selector)).filter(el => el.getClientRects().length > 0);
}

function topModal() {
  const adminModal = document.getElementById("adminModal");
  if (adminModal && !adminModal.hidden) return adminModal;
  const overlays = document.querySelectorAll(".modal-overlay.show");
  return overlays.length ? overlays[overlays.length - 1] : null;
}

function restoreModalFocus(modal) {
  const previous = modalReturnFocus.get(modal);
  if (previous && document.contains(previous) && typeof previous.focus === "function") {
    previous.focus({ preventScroll: true });
  }
  modalReturnFocus.delete(modal);
}

function focusModal(modal, selector) {
  requestAnimationFrame(() => {
    const explicit = selector ? modal.querySelector(selector) : null;
    const target = (explicit && explicit.getClientRects().length)
      ? explicit
      : (focusableIn(modal)[0] || modal);
    if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
  });
}

function openModal(id, focusSelector) {
  const modal = document.getElementById(id);
  if (!modal) return;
  if (!modal.classList.contains("show")) {
    modalReturnFocus.set(modal, document.activeElement);
    modal.classList.add("show");
    document.body.classList.add("modal-open");
  }
  focusModal(modal, focusSelector);
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.remove("show");
  restoreModalFocus(modal);
  if (!document.querySelector(".modal-overlay.show")) document.body.classList.remove("modal-open");
}

function trapModalFocus(e) {
  const modal = topModal();
  if (!modal || e.key !== "Tab") return;
  const items = focusableIn(modal);
  if (!items.length) {
    e.preventDefault();
    modal.focus({ preventScroll: true });
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !modal.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || !modal.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}

// ---------- Init ----------
document.addEventListener("DOMContentLoaded", async () => {
  loadPrefs();
  populateCountrySelects();
  populateCurrencySelects();
  updatePriceDisplay();
  applyTranslations();
  associateFormLabels();
  initGlobalValidation();
  initDelegatedEvents();

  // Restore session from the PHP API (if configured)
  if (typeof JCDB !== "undefined" && typeof apiReady === "function" && apiReady()) {
    try {
      const profile = await JCDB.currentProfile();
      if (profile) currentUser = profile;
    } catch (_) {
      // Session restore is best-effort; the user sees the signed-out UI.
    }
  }

  // Admin-controlled pricing (server source of truth for payments).
  try { await loadPricingSettings(); } catch (_) {}

  updateNav();
  if (currentUser) refreshNotifications({ silent: true });

  // Deep links: /desk or /#desk opens the admin desk. Other hashes restore
  // the matching SPA page so browser refresh and back/forward behave normally.
  const initialPage = pageFromLocation() || "home";
  if (initialPage === "admin") injectAdminPage();
  showPage(initialPage, { history: "none" });

  window.addEventListener("popstate", () => {
    const page = pageFromLocation() || "home";
    if (page === "admin" && !document.getElementById("page-admin")) injectAdminPage();
    showPage(page, { history: "none" });
  });

  // Mobile menu
  const mobileMenuToggle = document.getElementById("mobileToggle");
  const mobileMenu = document.getElementById("navLinks");
  mobileMenuToggle?.addEventListener("click", () => {
    setMenuState(!(mobileMenu && mobileMenu.classList.contains("open")));
  });
  // Close mobile menu after tapping any item (links, Login, Register, etc.).
  // The notification bell and its panel live inside the menu on mobile, so
  // leave the menu open while the user is reading or clearing notifications.
  mobileMenu?.querySelectorAll("a, button").forEach(item => {
    item.addEventListener("click", (event) => {
      if (event.target.closest && event.target.closest("#notifWrap")) return;
      setMenuState(false);
    });
  });
  // Close mobile menu on outside tap
  document.addEventListener("click", (e) => {
    if (!mobileMenu || !mobileMenu.classList.contains("open")) return;
    if (mobileMenu.contains(e.target) || (mobileMenuToggle && mobileMenuToggle.contains(e.target))) return;
    setMenuState(false);
  });
  startHomepageStatsRefresh();
});

function readStoredCurrency() {
  try {
    const current = localStorage.getItem(CURRENCY_STORAGE_KEY);
    if (current && typeof CURRENCIES !== "undefined" && CURRENCIES[current]) {
      return current;
    }

    // Migrate the old preference key. The old default was NGN, so ignore
    // that one legacy value and fall back to USD; keep any other explicit
    // currency the visitor had selected.
    const legacyRaw = localStorage.getItem("jobcityjob_currency");
    if (legacyRaw) {
      let legacy = legacyRaw;
      if (legacy.length >= 2 && legacy[0] === '"' && legacy[legacy.length - 1] === '"') {
        try { legacy = JSON.parse(legacy); } catch (_) {}
      }
      if (legacy && legacy !== "NGN" && typeof CURRENCIES !== "undefined" && CURRENCIES[legacy]) {
        localStorage.setItem(CURRENCY_STORAGE_KEY, legacy);
        return legacy;
      }
    }
  } catch (_) {}
  return DEFAULT_CURRENCY;
}

function loadPrefs() {
  currentLang = localStorage.getItem("jobcityjob_lang") || "en";
  currentCurrency = readStoredCurrency();
  const langEl = document.getElementById("langSelect");
  const curEl = document.getElementById("currencySelect");
  if (langEl) langEl.value = currentLang;
  if (curEl) {
    const hasOption = Array.from(curEl.options).some(option => option.value === currentCurrency);
    if (!hasOption) currentCurrency = DEFAULT_CURRENCY;
    curEl.value = currentCurrency;
  }
}

function storePrefs() {
  localStorage.setItem("jobcityjob_lang", currentLang);
  localStorage.setItem(CURRENCY_STORAGE_KEY, currentCurrency);
}

function saveUser() {
  // currentUser comes from the PHP API session; no local durable copy needed.
  storePrefs();
}

// ---------- Employee form categories ----------
function scrollToEmpCategory(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "start" });
  document.querySelectorAll(".cat-nav-btn").forEach(b => {
    b.classList.toggle("active", b.getAttribute("data-target") === id);
  });
}

// ---------- Navigation ----------
function showPage(pageId, options = {}) {
  if (!SPA_PAGE_IDS.has(pageId)) pageId = "home";
  if (pageId === "admin" && !document.getElementById("page-admin")) injectAdminPage();

  document.querySelectorAll(".page").forEach(p => p.classList.remove("active"));
  const page = document.getElementById("page-" + pageId);
  if (page) page.classList.add("active");
  document.body.classList.toggle("admin-view", pageId === "admin");
  setMenuState(false);
  closeNotifications();
  const adminPanel = document.getElementById("adminNotifPanel");
  if (adminPanel) adminPanel.hidden = true;
  const adminNotifBtn = document.getElementById("adminNotifBtn");
  if (adminNotifBtn) adminNotifBtn.setAttribute("aria-expanded", "false");
  updateActiveNav(pageId);
  syncPageUrl(pageId, options.history === "none" ? "none" : (options.history || "push"));
  window.scrollTo(0, 0);

  if (pageId === "employee-dash") renderEmployeeDash();
  if (pageId === "employer-dash") renderEmployerDash();
  if (pageId === "employee-form") {
    prefillEmployeeForm();
    applyEmployeeCountryRules(document.getElementById("empCountry")?.value || "", {});
  }
  if (pageId === "employer-form") {
    applyEmployerCountryRules(document.getElementById("emprCountry")?.value || "", {});
  }
  if (pageId === "admin") renderAdmin();
  if (pageId === "home") loadHomepageStats();
  if (typeof onPageShown === "function") onPageShown(pageId);
}

function goToDashboard() {
  if (!currentUser) return showAuth("login");
  showPage(currentUser.type === "employee" ? "employee-dash" : "employer-dash");
}

function onPageShown(page) {
  if (page === "blog") renderBlog();
  if (page === "ratings") renderRatings();
}

// ---------- Homepage statistics (live MySQL counts) ----------
const HOME_STAT_FIELDS = {
  statEmployees: "verifiedEmployees",
  statCountries: "countries",
  statMatches: "successfulMatches"
};

function animateHomeStat(el, value) {
  if (!el) return;
  const target = Math.max(0, Math.round(Number(value) || 0));
  el.dataset.value = String(target);
  el.textContent = target.toLocaleString() + (target > 0 ? "+" : "");
}

function applyHomepageStats(stats) {
  const values = {
    verifiedEmployees: stats ? stats.verifiedEmployees : 0,
    countries: stats ? stats.countries : 0,
    successfulMatches: stats ? stats.successfulMatches : 0
  };
  Object.keys(HOME_STAT_FIELDS).forEach(id => {
    animateHomeStat(document.getElementById(id), values[HOME_STAT_FIELDS[id]]);
  });
  homeCountriesCount = values.countries;
  const pill = document.getElementById("countriesPill");
  if (pill) pill.textContent = values.countries.toLocaleString();
  applyTranslations();
}

async function loadHomepageStats() {
  if (typeof JCDB === "undefined" || typeof JCDB.publicStats !== "function" || typeof apiReady !== "function" || !apiReady()) {
    applyHomepageStats(null);
    return;
  }
  try {
    const stats = await JCDB.publicStats();
    if (stats) applyHomepageStats(stats);
  } catch (_) {
    // Keep the last known live values; the markup starts at a real zero.
  }
}

function startHomepageStatsRefresh() {
  if (homeStatsTimer) return;
  homeStatsTimer = setInterval(() => {
    const home = document.getElementById("page-home");
    if (document.visibilityState === "visible" && home && home.classList.contains("active")) {
      loadHomepageStats();
    }
  }, 60000);
}

// ---------- Delegated events (replaces inline handlers) ----------
// Registered once on DOMContentLoaded so dynamically injected markup works
// without duplicate listeners or inline JavaScript.
function initDelegatedEvents() {
  document.addEventListener("click", handleDelegatedClick);
  document.addEventListener("change", handleDelegatedChange);
  document.addEventListener("input", handleDelegatedInput);
  document.addEventListener("submit", handleDelegatedSubmit);
  document.addEventListener("keydown", handleDelegatedKeydown);

  // Clicking the backdrop closes the active dialog, matching the close button.
  document.addEventListener("click", (e) => {
    const overlay = closestEl(e.target, ".modal-overlay.show");
    if (overlay && e.target === overlay) closeModal(overlay.id);
    const adminOverlay = document.getElementById("adminModal");
    if (adminOverlay && !adminOverlay.hidden && e.target === adminOverlay) closeAdminModal();
  });

  // Invite preview fields are static; bind them once instead of per modal open.
  ["inviteDate", "inviteTime", "inviteVenue", "inviteNote"].forEach(fid => {
    const el = document.getElementById(fid);
    if (el) el.addEventListener("input", refreshInvitePreview);
  });
}

function closestEl(target, selector) {
  return target && target.closest ? target.closest(selector) : null;
}

// ---------- Global input validation ----------
// Every form is validated with the same rules: required fields must be
// filled, invalid values are reported, the first problem is scrolled into
// view and highlighted, and the message clears as soon as it is corrected.
function radioGroupFor(control) {
  if (control.type !== "radio" || !control.name) return [control];
  const scope = control.form || document;
  return Array.from(scope.querySelectorAll(`input[type="radio"][name="${CSS.escape(control.name)}"]`));
}

function validationAnchor(control) {
  if (control.type === "radio") {
    const group = radioGroupFor(control);
    return group.find(item => item.required) || group[0] || control;
  }
  return control;
}

function isControlEmpty(control) {
  if (control.type === "radio") return !radioGroupFor(control).some(item => item.checked);
  if (control.type === "checkbox") return !control.checked;
  if (control.type === "file") return !control.files || control.files.length === 0;
  return String(control.value == null ? "" : control.value).trim() === "";
}

function getControlErrorMessage(control) {
  if (control.type === "radio") {
    const group = radioGroupFor(control);
    const required = group.some(item => item.required);
    if (required && !group.some(item => item.checked)) return "Please select an option.";
    return "";
  }
  if (!control.willValidate) return "";
  const empty = isControlEmpty(control);
  if (empty) {
    if (!control.required) return "";
    if (control.tagName === "SELECT") return "Please select an option.";
    if (control.type === "checkbox") return "Please check this box to continue.";
    return "Please fill out this field.";
  }
  const validity = control.validity;
  if (validity.typeMismatch) {
    if (control.type === "email") return "Please enter a valid email address.";
    if (control.type === "url") return "Please enter a valid URL.";
    return "Please enter a valid value.";
  }
  if (validity.badInput) return "Please enter a valid number.";
  if (validity.patternMismatch) return "Please match the requested format.";
  if (validity.tooShort) return "Please use at least " + control.minLength + " characters.";
  if (validity.tooLong) return "Please use no more than " + control.maxLength + " characters.";
  if (validity.rangeUnderflow) return "Please enter a value of at least " + control.min + ".";
  if (validity.rangeOverflow) return "Please enter a value no more than " + control.max + ".";
  if (validity.stepMismatch) return "Please enter a valid value.";
  if (!validity.valid) return "Please enter a valid value.";
  return "";
}

function fieldErrorContainer(control) {
  if (control.type === "radio") {
    const group = control.closest(".radio-group") || control.closest(".profession-grid");
    if (group) return group;
  }
  if (control.type === "checkbox") {
    const group = control.closest(".checkbox-group");
    if (group) return group;
  }
  return control.closest(".form-group") || control.closest(".method-panel") || control.parentElement;
}

function showFieldError(control, message) {
  const container = fieldErrorContainer(control);
  if (!container) return;
  const controls = control.type === "radio" ? radioGroupFor(control) : [control];
  container.classList.add("has-error");
  let errorEl = container.querySelector(":scope > .field-error");
  if (!errorEl) {
    errorEl = document.createElement("p");
    errorEl.className = "field-error";
    errorEl.id = "field-error-" + (++generatedFieldId);
    errorEl.setAttribute("role", "alert");
    container.appendChild(errorEl);
  }
  errorEl.textContent = message;
  controls.forEach(item => {
    item.classList.add("field-invalid");
    item.setAttribute("aria-invalid", "true");
    const ids = (item.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
    if (!ids.includes(errorEl.id)) ids.push(errorEl.id);
    item.setAttribute("aria-describedby", ids.join(" "));
  });
}

function clearFieldError(control) {
  const container = fieldErrorContainer(control);
  if (!container) return;
  container.classList.remove("has-error");
  container.querySelectorAll(":scope > .field-error").forEach(el => el.remove());
  const controls = control.type === "radio" ? radioGroupFor(control) : [control];
  controls.forEach(item => {
    item.classList.remove("field-invalid");
    item.removeAttribute("aria-invalid");
    const ids = (item.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean)
      .filter(id => !/^field-error-\d+$/.test(id));
    if (ids.length) item.setAttribute("aria-describedby", ids.join(" "));
    else item.removeAttribute("aria-describedby");
  });
}

function focusInvalidField(control) {
  const container = fieldErrorContainer(control) || control;
  const target = control.type === "radio"
    ? (container.querySelector('input[type="radio"]:not([disabled])') || container)
    : control;
  try {
    container.scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (_) {
    container.scrollIntoView();
  }
  if (target && typeof target.focus === "function") {
    try {
      target.focus({ preventScroll: true });
    } catch (_) {
      target.focus();
    }
  }
}

function validateFormFields(controls, options = {}) {
  const seen = new Set();
  let firstInvalid = null;
  controls.forEach(control => {
    if (!control || !control.matches || !control.matches("input, select, textarea")) return;
    if (control.type === "hidden" || control.disabled) return;
    const anchor = validationAnchor(control);
    if (seen.has(anchor)) return;
    seen.add(anchor);
    const message = getControlErrorMessage(control);
    if (message) {
      showFieldError(control, message);
      if (!firstInvalid) firstInvalid = control;
    } else {
      clearFieldError(control);
    }
  });
  if (firstInvalid && options.focus !== false) focusInvalidField(firstInvalid);
  return { valid: !firstInvalid, firstInvalid };
}

function validateFormElement(form) {
  return validateFormFields(Array.from(form.querySelectorAll("input, select, textarea")));
}

function handleGlobalFormValidation(e) {
  const form = e.target;
  if (!form || form.tagName !== "FORM") return;
  if (!validateFormElement(form).valid) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}

function handleFieldCorrection(e) {
  const control = e.target;
  if (!control || !control.matches || !control.matches("input, select, textarea")) return;
  if (control.type === "hidden") return;
  const container = fieldErrorContainer(control);
  if (!container || !container.classList.contains("has-error")) return;
  const message = getControlErrorMessage(control);
  if (message) showFieldError(control, message);
  else clearFieldError(control);
}

function handleFormReset(e) {
  const form = e.target;
  if (!form || form.tagName !== "FORM") return;
  setTimeout(() => {
    form.querySelectorAll("input, select, textarea").forEach(clearFieldError);
  }, 0);
}

function prepareFormValidation(root = document) {
  const scope = root instanceof Element ? root : document;
  if (scope.tagName === "FORM") scope.noValidate = true;
  scope.querySelectorAll("form").forEach(form => { form.noValidate = true; });
}

function initGlobalValidation() {
  prepareFormValidation(document);
  document.addEventListener("submit", handleGlobalFormValidation, true);
  document.addEventListener("input", handleFieldCorrection, true);
  document.addEventListener("change", handleFieldCorrection, true);
  document.addEventListener("reset", handleFormReset, true);
}

function handleDelegatedClick(e) {
  const target = e.target;

  // The checkbox/label inside a result card must not also toggle the card.
  if (!closestEl(target, ".select-cb, label.select-label")) {
    const card = closestEl(target, ".result-card[data-id]");
    if (card) {
      toggleSelect(card.dataset.id);
      return;
    }
  }

  const el = closestEl(target, "[data-action]");
  if (!el) return;
  if (el.tagName === "A" && el.dataset.preventDefault !== "false") e.preventDefault();

  const id = el.dataset.id;
  switch (el.dataset.action) {
    case "page": showPage(el.dataset.page || "home"); break;
    case "dismiss-ad": {
      const ad = document.getElementById("topAd");
      if (ad) ad.classList.add("js-hidden");
      break;
    }
    case "toggle-notifications": toggleNotifications(e); break;
    case "notifications-read-all": markAllNotificationsRead(); break;
    case "notification-read": markNotificationRead(id); break;
    case "show-auth": showAuth(el.dataset.mode); break;
    case "auth-tab": switchAuthTab(el.dataset.mode); break;
    case "dashboard": goToDashboard(); break;
    case "logout": logout(); break;
    case "close-modal": closeModal(el.dataset.modal); break;
    case "scroll-category": scrollToEmpCategory(el.dataset.target); break;
    case "save-employee-draft": saveEmployeeProfile(null, { draft: true }); break;
    case "proceed-payment": proceedToPayment(); break;
    case "submit-payment": submitCardPayment(); break;
    case "invite": openInviteModal(id, el.dataset.channel); break;
    case "export-ats": exportCandidateATS(id); break;
    case "ats-note": promptAtsNote(id); break;
    case "like-blog": likeBlogPost(id); break;
    case "admin-refresh": adminRefresh(); break;
    case "admin-tab": adminSetTab(el.dataset.tab); break;
    case "admin-goto-notifications": adminSetTab("notifications"); closeAdminModal(); break;
    case "admin-view-employer": adminViewEmployer(id); break;
    case "admin-view-employee": adminViewEmployee(id); break;
    case "admin-filter-payments": adminLoadPayments(el.dataset.filter); break;
    case "admin-view-payment": adminViewPayment(id); break;
    case "admin-notification-read": adminMarkNotificationRead(id); break;
    case "admin-notifications-read-all": adminMarkNotificationRead(null, true); break;
    case "admin-login": adminLogin(); break;
    case "admin-logout": adminLogout(); break;
    case "admin-toggle-notifications": toggleAdminNotifications(e); break;
    case "close-admin-modal": closeAdminModal(); break;
    // language/currency/country/filters are handled on change/input.
    default: break;
  }
}

function handleDelegatedChange(e) {
  const target = e.target;
  const checkbox = closestEl(target, ".select-cb[data-id]");
  if (checkbox) {
    toggleSelect(checkbox.dataset.id, checkbox.checked);
    return;
  }
  const el = closestEl(target, "[data-action]");
  if (!el) return;
  switch (el.dataset.action) {
    case "language": changeLanguage(el.value); break;
    case "currency": changeCurrency(el.value); break;
    case "employee-country-change": onEmployeeCountryChange(); break;
    case "employer-country-change": onEmployerCountryChange(); break;
    case "ats-stage": moveAtsStage(el.dataset.id, el.value); break;
    default: break;
  }
}

function handleDelegatedInput(e) {
  const el = closestEl(e.target, "[data-action]");
  if (!el) return;
  switch (el.dataset.action) {
    case "admin-filter-employers": adminFilterEmployers(el.value); break;
    case "admin-filter-employees": adminFilterEmployees(el.value); break;
    default: break;
  }
}

function handleDelegatedSubmit(e) {
  const form = closestEl(e.target, "form[data-form]");
  if (!form) return;
  e.preventDefault();
  switch (form.dataset.form) {
    case "login": handleLogin(e); break;
    case "register": handleRegister(e); break;
    case "employee": saveEmployeeProfile(e); break;
    case "employer": runSearch(e); break;
    case "blog": submitBlogPost(e); break;
    case "rating": submitRating(e); break;
    case "invite": sendInterviewInvite(e); break;
    case "admin-pricing": adminSavePricing(e); break;
    case "admin-notification": adminSendNotificationForm(e); break;
    default: break;
  }
}

function handleDelegatedKeydown(e) {
  if (e.key === "Enter" && e.target && e.target.id === "adminPass") {
    e.preventDefault();
    adminLogin();
    return;
  }
  if (e.key === "Escape") {
    const modal = topModal();
    if (modal) {
      e.preventDefault();
      if (modal.id === "adminModal") closeAdminModal();
      else closeModal(modal.id);
      return;
    }
    const panel = document.getElementById("notifPanel");
    if (panel && !panel.hidden) {
      closeNotifications();
      return;
    }
    const adminPanel = document.getElementById("adminNotifPanel");
    if (adminPanel && !adminPanel.hidden) {
      adminPanel.hidden = true;
      const adminBtn = document.getElementById("adminNotifBtn");
      if (adminBtn) adminBtn.setAttribute("aria-expanded", "false");
      return;
    }
    setMenuState(false);
    return;
  }
  if (e.key === "Tab") trapModalFocus(e);
}

function updateNav() {
  const loginBtn = document.getElementById("loginBtn");
  const registerBtn = document.getElementById("registerBtn");
  const dashBtn = document.getElementById("dashboardBtn");
  const logoutBtn = document.getElementById("logoutBtn");
  const notifWrap = document.getElementById("notifWrap");
  if (currentUser) {
    if (loginBtn) loginBtn.classList.add("js-hidden");
    if (registerBtn) registerBtn.classList.add("js-hidden");
    if (dashBtn) dashBtn.classList.remove("js-hidden");
    if (logoutBtn) logoutBtn.classList.remove("js-hidden");
    if (notifWrap) notifWrap.classList.remove("js-hidden");
  } else {
    if (loginBtn) loginBtn.classList.remove("js-hidden");
    if (registerBtn) registerBtn.classList.remove("js-hidden");
    if (dashBtn) dashBtn.classList.add("js-hidden");
    if (logoutBtn) logoutBtn.classList.add("js-hidden");
    if (notifWrap) notifWrap.classList.add("js-hidden");
    userNotifications = [];
    userUnreadCount = 0;
    updateNotificationBadge();
  }
}

// ---------- Notifications (employer / employee inbox) ----------
function notificationIcon(type) {
  const name = ({
    payment: "credit-card",
    unlock: "key",
    account: "boy",
    announcement: "megaphone",
    alert: "fire",
    system: "bell"
  })[type] || "bell";
  return icon3d(name, "icon3d--notif");
}

function notificationWhen(value) {
  if (!value) return "";
  const date = new Date(value);
  if (isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60000) return "Just now";
  if (diff < 3600000) return Math.floor(diff / 60000) + "m ago";
  if (diff < 86400000) return Math.floor(diff / 3600000) + "h ago";
  if (diff < 604800000) return Math.floor(diff / 86400000) + "d ago";
  return date.toLocaleDateString();
}

function notificationItemHtml(n, compact) {
  const unread = !n.is_read;
  return `
    <div class="notif-item ${unread ? "unread" : ""} ${compact ? "compact" : ""}">
      <div class="notif-item-icon">${notificationIcon(n.type)}</div>
      <div class="notif-item-body">
        <div class="notif-item-top">
          <strong>${escapeHtml(n.title || "Notification")}</strong>
          <span class="notif-time">${escapeHtml(notificationWhen(n.created_at))}</span>
        </div>
        <p>${escapeHtml(n.body || "")}</p>
      </div>
      ${unread ? `<button type="button" class="notif-read-btn" title="Mark as read" aria-label="Mark as read" data-action="notification-read" data-id="${escapeHtml(n.id)}">${icon3d("tick", "icon3d--tiny")}</button>` : `<span class="notif-read-done" aria-label="Read">${icon3d("tick", "icon3d--tiny")}</span>`}
    </div>`;
}

function renderNotificationSection(containerId, countId) {
  const box = document.getElementById(containerId);
  if (!box) return;
  const countEl = document.getElementById(countId);
  if (countEl) {
    countEl.textContent = userUnreadCount > 0 ? userUnreadCount + " unread" : "All read";
    countEl.classList.toggle("has-unread", userUnreadCount > 0);
  }
  if (!userNotifications.length) {
    box.innerHTML = '<p class="empty">No notifications yet. Announcements from the Jobcityjob team will appear here.</p>';
    return;
  }
  box.innerHTML = userNotifications.slice(0, 30).map(n => notificationItemHtml(n, false)).join("");
}

function renderNotificationPanel() {
  const list = document.getElementById("notifPanelList");
  if (!list) return;
  if (!currentUser) {
    list.innerHTML = '<p class="notif-empty">Sign in to see your notifications.</p>';
    return;
  }
  if (!userNotifications.length) {
    list.innerHTML = '<p class="notif-empty">No notifications yet.</p>';
    return;
  }
  list.innerHTML = userNotifications.slice(0, 12).map(n => notificationItemHtml(n, true)).join("");
}

function updateNotificationBadge() {
  const badge = document.getElementById("notifBadge");
  if (badge) {
    const count = Number(userUnreadCount) || 0;
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.hidden = count === 0;
  }
  const emp = document.getElementById("empNotifCount");
  if (emp) {
    emp.textContent = userUnreadCount > 0 ? userUnreadCount + " unread" : "All read";
    emp.classList.toggle("has-unread", userUnreadCount > 0);
  }
  const empr = document.getElementById("emprNotifCount");
  if (empr) {
    empr.textContent = userUnreadCount > 0 ? userUnreadCount + " unread" : "All read";
    empr.classList.toggle("has-unread", userUnreadCount > 0);
  }
}

async function refreshNotifications(opts = {}) {
  if (!currentUser || typeof JCDB === "undefined" || typeof apiReady !== "function" || !apiReady()) {
    userNotifications = [];
    userUnreadCount = 0;
    updateNotificationBadge();
    renderNotificationPanel();
    renderNotificationSection("empNotifications", "empNotifCount");
    renderNotificationSection("emprNotifications", "emprNotifCount");
    return;
  }
  try {
    const data = await JCDB.listNotifications();
    userNotifications = data.notifications || [];
    userUnreadCount = Number(data.unread) || 0;
  } catch (_) {
    // Notifications are optional UI state; never block the rest of the page.
    return;
  }
  updateNotificationBadge();
  renderNotificationPanel();
  renderNotificationSection("empNotifications", "empNotifCount");
  renderNotificationSection("emprNotifications", "emprNotifCount");
}

function toggleNotifications(e) {
  if (e) { e.preventDefault(); e.stopPropagation(); }
  const panel = document.getElementById("notifPanel");
  const btn = document.getElementById("notifBtn");
  if (!panel) return;
  const opening = panel.hidden;
  panel.hidden = !opening;
  if (btn) btn.setAttribute("aria-expanded", String(opening));
  if (opening) {
    renderNotificationPanel();
    refreshNotifications({ silent: true });
  }
}

function closeNotifications() {
  const panel = document.getElementById("notifPanel");
  const btn = document.getElementById("notifBtn");
  if (panel) panel.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

async function markNotificationRead(id) {
  if (!id || !currentUser || !apiReady()) return;
  try {
    const res = await JCDB.markNotificationRead(id, false);
    const item = userNotifications.find(n => n.id === id);
    if (item) item.is_read = true;
    userUnreadCount = typeof res.unread === "number" ? res.unread : Math.max(0, userUnreadCount - 1);
    updateNotificationBadge();
    renderNotificationPanel();
    renderNotificationSection("empNotifications", "empNotifCount");
    renderNotificationSection("emprNotifications", "emprNotifCount");
  } catch (err) {
    toast((err && err.message) || "Could not update the notification.", "error");
  }
}

async function markAllNotificationsRead() {
  if (!currentUser || !apiReady()) return;
  try {
    const res = await JCDB.markNotificationRead(null, true);
    userNotifications.forEach(n => { n.is_read = true; });
    userUnreadCount = typeof res.unread === "number" ? res.unread : 0;
    updateNotificationBadge();
    renderNotificationPanel();
    renderNotificationSection("empNotifications", "empNotifCount");
    renderNotificationSection("emprNotifications", "emprNotifCount");
    toast("All notifications marked as read.", "success");
  } catch (err) {
    toast((err && err.message) || "Could not update notifications.", "error");
  }
}

document.addEventListener("click", (e) => {
  const wrap = document.getElementById("notifWrap");
  const panel = document.getElementById("notifPanel");
  if (wrap && panel && !panel.hidden && !wrap.contains(e.target)) {
    closeNotifications();
  }
  const adminWrap = document.querySelector(".admin-bell-wrap");
  const adminPanel = document.getElementById("adminNotifPanel");
  if (adminWrap && adminPanel && !adminPanel.hidden && !adminWrap.contains(e.target)) {
    adminPanel.hidden = true;
    const adminBtn = document.getElementById("adminNotifBtn");
    if (adminBtn) adminBtn.setAttribute("aria-expanded", "false");
  }
});

// ---------- Language & Currency ----------
function changeLanguage(lang) {
  currentLang = lang;
  localStorage.setItem("jobcityjob_lang", lang);
  applyTranslations();
}

function changeCurrency(cur) {
  currentCurrency = cur;
  localStorage.setItem(CURRENCY_STORAGE_KEY, cur);
  updatePriceDisplay();
}

function getUnlockPriceNGN() {
  const value = Number(unlockPriceNGN);
  return value > 0 ? value : 100;
}

async function loadPricingSettings() {
  if (typeof JCDB === "undefined" || typeof apiReady !== "function" || !apiReady()) return;
  try {
    const stored = await JCDB.getSetting("unlock_price_ngn");
    const amount = Number(stored && typeof stored === "object" ? (stored.amount ?? stored.value) : stored);
    if (Number.isFinite(amount) && amount > 0) {
      unlockPriceNGN = amount;
      priceReviewNote = "Fee is ₦" + amount.toLocaleString() + " (or the equivalent in your currency). Exchange rates update automatically and may be reviewed from time to time.";
      updatePriceDisplay();
    }
  } catch (_) {}
}

/** Same NGN value converted to the visitor's selected currency */
function getUnlockPriceInCurrency(code) {
  const curCode = code || currentCurrency || "USD";
  const cur = (typeof CURRENCIES !== "undefined" && CURRENCIES[curCode]) ? CURRENCIES[curCode] : CURRENCIES.USD;
  const ngn = getUnlockPriceNGN();
  const per = cur.ngnPerUnit || 1;
  const value = ngn / per;
  return {
    code: curCode,
    symbol: cur.symbol || "",
    value: value,
    text: (cur.symbol || curCode + " ") + (per >= 50 ? Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : Math.round(value).toLocaleString()),
    ngnText: "₦" + ngn.toLocaleString(),
    note: priceReviewNote || ("Equivalent of ₦" + ngn.toLocaleString() + "; rates may be reviewed from time to time.")
  };
}

function updatePriceDisplay() {
  const p = getUnlockPriceInCurrency(currentCurrency);
  const el = document.getElementById("priceDisplay");
  if (el) el.textContent = p.text;
  document.querySelectorAll("[data-price-ngn]").forEach(n => { n.textContent = p.text; });
  document.querySelectorAll("[data-price-note]").forEach(n => { n.textContent = p.note; });
  const dual = document.getElementById("priceDual");
  if (dual) {
    dual.textContent = p.code === "NGN"
      ? "Base fee in Nigerian Naira (reference for all countries)"
      : "Equivalent of " + p.ngnText + " NGN · same fee worldwide";
  }
}

function formatPrice(amountOrNgn) {
  if (typeof amountOrNgn === "number" && amountOrNgn > 0 && amountOrNgn !== getUnlockPriceNGN()) {
    const cur = CURRENCIES[currentCurrency] || CURRENCIES.USD;
    const value = amountOrNgn / (cur.ngnPerUnit || 1);
    const text = cur.ngnPerUnit >= 50
      ? cur.symbol + value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : cur.symbol + Math.round(value).toLocaleString();
    return text;
  }
  return getUnlockPriceInCurrency(currentCurrency).text;
}

// ---------- Countries selects ----------

// ---------- Country-specific form fields ----------
function renderExtraFields(containerId, fields, values) {
  const box = document.getElementById(containerId);
  if (!box) return;
  values = values || {};
  if (!fields || !fields.length) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML = fields.map(f => {
    const req = f.required ? "required" : "";
    const star = f.required ? " *" : "";
    const rawVal = values[f.name] != null ? String(values[f.name]) : "";
    const val = escapeHtml(rawVal);
    if (f.type === "select") {
      const opts = (f.options || []).map(o => {
        const esc = escapeHtml(o);
        const sel = rawVal === o ? " selected" : "";
        return `<option value="${esc}"${sel}>${esc}</option>`;
      }).join("");
      return `<div class="form-group">
        <label>${escapeHtml(f.label)}${star}</label>
        <select name="${f.name}" ${req}>
          <option value="">Select</option>
          ${opts}
        </select>
      </div>`;
    }
    return `<div class="form-group">
      <label>${escapeHtml(f.label)}${star}</label>
      <input type="text" name="${f.name}" ${req}
        placeholder="${escapeHtml(f.placeholder || "")}"
        value="${val}" />
    </div>`;
  }).join("");
  associateFormLabels(box);
}

function applyEmployeeCountryRules(country, profile) {
  const code = (typeof getCountryCodeFromName === "function" ? getCountryCodeFromName(country) : country) || country;
  const displayName = (typeof getCountryNameFromCode === "function" ? getCountryNameFromCode(code || country) : country) || country;
  const rules = typeof getCountryFormRules === "function"
    ? getCountryFormRules(code || country)
    : (COUNTRY_FORM_RULES && COUNTRY_FORM_RULES.default) || { idTypes: [], employeeExtra: [] };
  profile = profile || {};
  // Country-specific extra answers are stored under profile.extra; flatten
  // them onto the profile so renderExtraFields can prefill each control.
  profile = { ...profile, ...(profile.extra || {}) };
  country = displayName;

  const idType = document.getElementById("empIdType");
  if (idType) {
    const current = idType.value || profile.id_type || profile.idType || "";
    idType.innerHTML = '<option value="">Select</option>' +
      (rules.idTypes || []).map(t =>
        `<option value="${escapeHtml(t)}"${current === t ? " selected" : ""}>${escapeHtml(t)}</option>`
      ).join("");
  }
  const idLabel = document.getElementById("empIdNumberLabel");
  if (idLabel) idLabel.textContent = (rules.idLabel || "ID Number") + " *";
  const idNum = document.getElementById("empIdNumber");
  if (idNum) idNum.placeholder = rules.idPlaceholder || "Enter ID number";

  const hint = document.getElementById("empAddressHint");
  if (hint) hint.textContent = rules.addressHint || "City and region / state";

  const note = document.getElementById("empCountryRulesNote");
  if (note && country) {
    note.innerHTML = `Fields required for <strong>${escapeHtml(country)}</strong> employment standards are shown below. ID options and extra checks update automatically.`;
  }

  const idCountry = document.getElementById("empIdCountry");
  if (idCountry && code && !idCountry.value) {
    idCountry.value = code;
  }

  renderExtraFields("empCountryExtraFields", rules.employeeExtra || [], profile);
}

function applyEmployerCountryRules(country, preset) {
  const code = (typeof getCountryCodeFromName === "function" ? getCountryCodeFromName(country) : country) || country;
  const displayName = (typeof getCountryNameFromCode === "function" ? getCountryNameFromCode(code || country) : country) || country;
  const rules = typeof getCountryFormRules === "function"
    ? getCountryFormRules(code || country)
    : (COUNTRY_FORM_RULES && COUNTRY_FORM_RULES.default) || { employerExtra: [] };
  preset = preset || {};
  const note = document.getElementById("emprCountryRulesNote");
  if (note) {
    note.innerHTML = (code || country)
      ? `Hiring requirements for <strong>${escapeHtml(displayName)} (${escapeHtml(code || "")})</strong> — ISO 3166-1. Work authorization and local ID fields update for this country.`
      : "Select a preferred country (ISO code) to load local hiring requirement fields.";
  }
  renderExtraFields("emprCountryExtraFields", rules.employerExtra || [], preset);
}

function onEmployeeCountryChange() {
  const country = document.getElementById("empCountry")?.value || "";
  applyEmployeeCountryRules(country, {});
}

function onEmployerCountryChange() {
  const country = document.getElementById("emprCountry")?.value || "";
  applyEmployerCountryRules(country, {});
}

function populateCountrySelects() {
  const selects = ["regCountry", "empNationality", "empCountry", "empIdCountry", "emprCountry"];
  selects.forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '<option value="">Select country</option>';
    COUNTRIES.forEach(c => {
      const opt = document.createElement("option");
      opt.value = c.code;
      opt.textContent = c.name + " (" + c.code + ")";
      opt.dataset.name = c.name;
      sel.appendChild(opt);
    });
    if (prev) {
      const byCode = [...sel.options].find(o => o.value === prev);
      const byName = [...sel.options].find(o => o.dataset.name === prev);
      if (byCode) sel.value = byCode.value;
      else if (byName) sel.value = byName.value;
    }
  });
}

function populateCurrencySelects() {
  const sel = document.getElementById("empSalaryCurrency");
  if (!sel) return;
  sel.innerHTML = "";
  Object.keys(CURRENCIES).forEach(code => {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = code + " (" + CURRENCIES[code].symbol + ")";
    sel.appendChild(opt);
  });
  sel.value = "USD";
}

// ---------- Auth (PHP API) ----------
function showAuth(tab) {
  const mode = tab === "register" ? "register" : "login";
  switchAuthTab(mode);
  openModal("authModal", mode === "register" ? "#regEmail" : "#loginEmail");
}

function switchAuthTab(tab) {
  const mode = tab === "register" ? "register" : "login";
  const panels = [
    { tab: document.getElementById("tabLogin"), form: document.getElementById("loginForm") },
    { tab: document.getElementById("tabRegister"), form: document.getElementById("registerForm") }
  ];
  panels.forEach(({ tab: tabEl, form }) => {
    const active = (mode === "register") === (tabEl && tabEl.id === "tabRegister");
    if (tabEl) {
      tabEl.classList.toggle("active", active);
      tabEl.setAttribute("aria-selected", String(active));
      tabEl.tabIndex = active ? 0 : -1;
    }
    if (form) {
      form.classList.toggle("js-hidden", !active);
      form.setAttribute("aria-hidden", String(!active));
    }
  });
}

async function handleRegister(e) {
  e.preventDefault();
  const type = document.querySelector('input[name="userType"]:checked').value;
  const name = document.getElementById("regName").value.trim();
  const email = document.getElementById("regEmail").value.trim().toLowerCase();
  const password = document.getElementById("regPassword").value;
  const country = document.getElementById("regCountry").value;

  if (!apiReady()) {
    toast("API not configured. Check js/config/runtime-config.js (JOBCITYJOB_API_URL).", "error");
    return;
  }
  try {
    const authRes = await JCDB.signUp(email, password, { type, name, country });
    if (!authRes || !authRes.user) { toast("Registration failed.", "error"); return; }
    // No session on the sign-up response means the server has email
    // confirmation enabled (or the account already existed) — the user
    // must confirm before they can log in.
    if (!authRes.session) {
      toast("Check your email to confirm your account, then log in.", "success");
      closeModal("authModal");
      return;
    }
    await JCDB.createProfileRow(authRes.user, { type, name, country });
    const profile = await JCDB.currentProfile();
    currentUser = profile;
    saveUser();
    closeModal("authModal");
    updateNav();
    refreshNotifications({ silent: true });
    toast("Account created successfully!", "success");
    showPage(type === "employee" ? "employee-form" : "employer-form");
  } catch (err) {
    const msg = (err && err.message) || "Registration failed. Please check your email is not already registered.";
    if (msg.toLowerCase().indexOf("user already") >= 0) {
      toast("Email already registered", "error");
    } else {
      toast(msg, "error");
    }
  }
}

async function handleLogin(e) {
  e.preventDefault();
  const email = document.getElementById("loginEmail").value.trim().toLowerCase();
  const password = document.getElementById("loginPassword").value;
  if (!apiReady()) {
    toast("API not configured. Check js/config/runtime-config.js (JOBCITYJOB_API_URL).", "error");
    return;
  }
  try {
    await JCDB.signIn(email, password);
    let profile = await JCDB.currentProfile();

    // Recover accounts that registered while "Confirm email" was enabled on
    // the server: no session existed at sign-up time so no jc_users row was
    // created yet. Re-create it now from the auth metadata.
    if (!profile) {
      const session = await JCDB.getSession();
      const user = session && session.user;
      if (user) {
        const meta = user.user_metadata || {};
        try {
          await JCDB.createProfileRow(user, {
            type: meta.type || "employee",
            name: meta.name || user.email || "Member",
            country: meta.country || ""
          });
          profile = await JCDB.currentProfile();
        } catch (_) {
          // Profile row creation is retried on the next profile save.
        }
      }
    }

    if (!profile) {
      toast("Account profile not found. Please contact support.", "error");
      return;
    }
    currentUser = profile;
    saveUser();
    closeModal("authModal");
    updateNav();
    refreshNotifications({ silent: true });
    toast("Welcome back, " + profile.name + "!", "success");
    goToDashboard();
  } catch (err) {
    toast((err && err.message) || "Invalid email or password", "error");
  }
}

async function logout() {
  currentUser = null;
  if (apiReady()) {
    try { await JCDB.signOut(); } catch (_) {}
  }
  closeNotifications();
  updateNav();
  showPage("home");
  toast("Logged out", "success");
}

// ---------- Employee Profile ----------

/* DB columns are snake_case; the form fields are camelCase. Without this
 * map an existing profile cannot be loaded back into the edit form. */
const EMP_FORM_FIELD_MAP = {
  full_name: "fullName",
  preferred_name: "preferredName",
  job_title: "jobTitle",
  experience_years: "experienceYears",
  field_of_study: "fieldOfStudy",
  grad_year: "gradYear",
  work_type: "workType",
  preferred_locations: "preferredLocations",
  salary_min: "salaryMin",
  salary_currency: "salaryCurrency",
  salary_period: "salaryPeriod",
  resume_text: "resumeText",
  id_type: "idType",
  id_number: "idNumber",
  ref_name: "refName",
  ref_relation: "refRelation",
  ref_phone: "refPhone",
  ref_email: "refEmail",
  ref_org: "refOrg"
};

function setCountrySelect(selectId, value) {
  const sel = document.getElementById(selectId);
  if (!sel || !value) return;
  const code = getCountryCodeFromName(value) || value;
  if ([...sel.options].some(o => o.value === code)) sel.value = code;
}

async function prefillEmployeeForm() {
  const user = currentUser;
  if (!user || user.type !== "employee") return;
  const form = document.getElementById("employeeForm");
  if (!form) return;
  let profile = null;
  if (apiReady()) {
    try { profile = await JCDB.getEmployeeByUser(user.id); } catch (_) {}
  }
  // The session may change while the profile lookup is in flight.
  if (!profile) {
    if (form.fullName) form.fullName.value = user.name || "";
    if (form.email) form.email.value = user.email || "";
    return;
  }
  Object.keys(profile).forEach(key => {
    const field = form.elements[EMP_FORM_FIELD_MAP[key] || key];
    if (!field || profile[key] == null) return;
    if (typeof field.type === "undefined") return; // radio group — handled below
    if (field.type === "checkbox") { field.checked = !!profile[key]; return; }
    if (field.type === "radio" || field.type === "file") return;
    let value = profile[key];
    if (Array.isArray(value)) value = value.join(", "); // e.g. skills jsonb
    try { field.value = value; } catch (_) {}
  });
  const cat = profile.job_category || profile.jobCategory || profile.industry;
  if (cat) {
    const radio = form.querySelector(`input[name="jobCategory"][value="${CSS.escape(cat)}"]`);
    if (radio) radio.checked = true;
  }
  setCountrySelect("empCountry", profile.country_code || profile.countryName || profile.country);
  setCountrySelect("empNationality", profile.nationality_code || profile.nationality);
  setCountrySelect("empIdCountry", profile.id_country_code || profile.idCountry || profile.id_country);
  const empC = document.getElementById("empCountry");
  applyEmployeeCountryRules(profile.country_code || profile.countryName || profile.country || empC?.value || "", profile);
}

async function saveEmployeeProfile(e, options = {}) {
  if (e && typeof e.preventDefault === "function") e.preventDefault();
  const isDraft = options.draft === true;
  if (!currentUser || currentUser.type !== "employee") {
    toast("Please login as employee", "error");
    return;
  }
  const form = (e && e.target) || document.getElementById("employeeForm");
  if (!form) return;
  const data = {};
  new FormData(form).forEach((v, k) => { data[k] = v; });
  if (data.jobCategory) data.industry = data.jobCategory;
  if (data.country) {
    data.countryCode = getCountryCodeFromName(data.country) || data.country;
    data.countryName = getCountryNameFromCode(data.countryCode) || data.country;
    data.country = data.countryName;
  }
  if (data.nationality) {
    data.nationalityCode = getCountryCodeFromName(data.nationality) || data.nationality;
    data.nationality = getCountryNameFromCode(data.nationalityCode) || data.nationality;
  }
  if (data.idCountry) {
    data.idCountryCode = getCountryCodeFromName(data.idCountry) || data.idCountry;
    data.idCountry = getCountryNameFromCode(data.idCountryCode) || data.idCountry;
  }
  data.age = data.dob ? Math.floor((Date.now() - new Date(data.dob).getTime()) / 3.15576e10) : null;
  data.skills = (data.skills || "").split(",").map(s => s.trim()).filter(Boolean);
  data.experienceYears = parseInt(data.experienceYears) || 0;
  data.idVerified = true;
  // Map form camelCase → DB snake_case
  const payload = {
    user_id: currentUser.id,
    full_name: data.fullName,
    preferred_name: data.preferredName,
    dob: data.dob,
    gender: data.gender,
    nationality: data.nationality,
    country: data.country,
    country_code: data.countryCode,
    country_name: data.countryName,
    city: data.city,
    state: data.state,
    phone: data.phone,
    whatsapp: data.whatsapp,
    phone2: data.phone2,
    email: data.email,
    address: data.address,
    postal: data.postal,
    marital: data.marital,
    education: data.education,
    field_of_study: data.fieldOfStudy,
    institution: data.institution,
    grad_year: data.gradYear,
    certifications: data.certifications,
    experience_years: data.experienceYears,
    job_title: data.jobTitle,
    industry: data.industry || data.jobCategory,
    job_category: data.jobCategory,
    skills: data.skills,
    availability: data.availability,
    work_type: data.workType,
    relocate: data.relocate,
    preferred_locations: data.preferredLocations,
    salary_min: data.salaryMin ? parseFloat(data.salaryMin) : null,
    salary_currency: data.salaryCurrency,
    salary_period: data.salaryPeriod,
    summary: data.summary,
    resume_text: data.resumeText,
    id_type: data.idType,
    id_number: data.idNumber,
    id_country: data.idCountry,
    ref_name: data.refName,
    ref_relation: data.refRelation,
    ref_phone: data.refPhone,
    ref_email: data.refEmail,
    ref_org: data.refOrg,
    age: data.age,
    extra: {}
  };
  // collect country-specific extra fields
  const extraFields = document.querySelectorAll('#employeeForm .country-extra-fields [name]');
  extraFields.forEach(f => { payload.extra[f.name] = f.value; });
  let existingProfile = null;
  if (apiReady()) {
    try { existingProfile = await JCDB.getEmployeeByUser(currentUser.id); } catch (_) {}
  }
  if (!data.id) payload.id = (existingProfile && existingProfile.id) || "emp" + Date.now();

  try {
    await JCDB.saveEmployee(payload);
    if (isDraft) {
      // A draft is never marked complete, so employers cannot treat a
      // half-finished profile as a finished one.
      const patch = { profile_complete: false };
      if (data.fullName) patch.name = data.fullName;
      await JCDB.updateUserProfile(currentUser.id, patch);
      if (currentUser) {
        currentUser.profile_complete = false;
        if (data.fullName) currentUser.name = data.fullName;
      }
      toast("Draft saved. Your profile is marked “In progress” — complete it whenever you are ready.", "success");
      showPage("employee-dash");
      return;
    }
    await JCDB.updateUserProfile(currentUser.id, {
      profile_complete: true,
      name: data.fullName || currentUser.name
    });
    if (currentUser) currentUser.profile_complete = true;
    toast("Profile completed successfully!", "success");
    showPage("employee-dash");
  } catch (err) {
    toast("Could not save profile: " + ((err && err.message) || err), "error");
  }
}

async function renderEmployeeDash() {
  if (!currentUser) return;
  const empWelcome = document.getElementById("empWelcome");
  if (empWelcome) empWelcome.textContent = "Welcome, " + currentUser.name;
  let profile = null;
  if (apiReady()) {
    try { profile = await JCDB.getEmployeeByUser(currentUser.id); } catch (_) {}
  }
  const status = document.getElementById("profileStatus");
  if (profile && currentUser && currentUser.profile_complete) {
    status.innerHTML = "Complete" + icon3d("tick", "icon3d--status");
    status.className = "status-badge complete";
  } else if (profile) {
    status.textContent = "In progress – complete your profile to appear in employer searches";
    status.className = "status-badge in-progress";
  } else {
    status.textContent = "Incomplete – please complete your profile";
    status.className = "status-badge incomplete";
  }
  const msgBox = document.getElementById("empMessages");
  const msgs = (currentUser && currentUser.messages) || [];
  if (msgs.length === 0) {
    msgBox.innerHTML = '<p class="empty">No messages yet. When an employer unlocks your contact you will see it here.</p>';
  } else {
    msgBox.innerHTML = msgs.map(m => `
      <div class="message-item">
        <h4>${escapeHtml(m.from || "Employer")}</h4>
        <p>${escapeHtml(m.text)}</p>
        <small>${escapeHtml(new Date(m.at).toLocaleString())}</small>
      </div>
    `).join("");
  }
  renderNotificationSection("empNotifications", "empNotifCount");
  refreshNotifications({ silent: true });
}

// ---------- Employer Search ----------

function countriesMatch(empCountry, empCode, criteriaCountry) {
  if (!criteriaCountry) return true;
  const cCode = typeof getCountryCodeFromName === "function" ? getCountryCodeFromName(criteriaCountry) : criteriaCountry;
  const cName = typeof getCountryNameFromCode === "function" ? getCountryNameFromCode(cCode || criteriaCountry) : criteriaCountry;
  const eCode = empCode || (typeof getCountryCodeFromName === "function" ? getCountryCodeFromName(empCountry) : "") || "";
  const eName = empCountry || (typeof getCountryNameFromCode === "function" ? getCountryNameFromCode(eCode) : "") || "";
  return (
    criteriaCountry === empCountry ||
    criteriaCountry === empCode ||
    cCode === eCode ||
    cName === eName ||
    cCode === empCountry ||
    criteriaCountry === eName
  );
}

function setSearchLoading(loading) {
  const searchResults = document.getElementById("searchResults");
  const list = document.getElementById("resultsList");
  const count = document.getElementById("resultCount");
  const unlockBar = document.getElementById("unlockBar");
  const btn = document.querySelector('#employerForm button[type="submit"]');
  if (loading) {
    if (searchResults) {
      searchResults.classList.remove("js-hidden");
      searchResults.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    if (list) {
      list.innerHTML = '<div class="search-loading" role="status" aria-live="polite"><span class="search-spinner" aria-hidden="true"></span><span>Searching verified candidates…</span></div>';
    }
    if (count) count.textContent = "";
    if (unlockBar) unlockBar.classList.add("js-hidden");
    if (btn) {
      btn.disabled = true;
      btn.setAttribute("aria-busy", "true");
    }
  } else if (btn) {
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
  }
}

async function runSearch(e) {
  if (e && typeof e.preventDefault === "function") e.preventDefault();
  if (!currentUser || currentUser.type !== "employer") {
    toast("Please login as employer", "error");
    return;
  }
  if (searchRunning) return;
  const form = (e && e.target) || document.getElementById("employerForm");
  if (!form) return;
  const criteria = {};
  new FormData(form).forEach((v, k) => { criteria[k] = v; });
  criteria.minExperience = parseInt(criteria.minExperience) || 0;
  criteria.ageMin = parseInt(criteria.ageMin) || 0;
  criteria.ageMax = parseInt(criteria.ageMax) || 99;
  criteria.skills = (criteria.skills || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
  if (criteria.country) {
    criteria.countryCode = getCountryCodeFromName(criteria.country) || criteria.country;
    criteria.countryName = getCountryNameFromCode(criteria.countryCode) || criteria.country;
  }

  searchRunning = true;
  setSearchLoading(true);
  let employees = [];
  let loadError = null;
  try {
    if (apiReady()) employees = await JCDB.listEmployees();
  } catch (err) {
    loadError = err;
  } finally {
    setSearchLoading(false);
    searchRunning = false;
  }
  if (loadError) {
    toast("Could not load candidates. Please check your connection and try again.", "error");
  }

  window._lastSearchCriteria = criteria;

  const results = employees
    .filter(emp => {
      if (criteria.minEducation && criteria.minEducation !== "Any") {
        const req = EDU_RANK[criteria.minEducation] || 0;
        const has = EDU_RANK[emp.education] || 0;
        if (has < req) return false;
      }
      if ((emp.experienceYears || 0) < criteria.minExperience) return false;
      if (criteria.gender && emp.gender !== criteria.gender) return false;
      if (emp.age && (emp.age < criteria.ageMin || emp.age > criteria.ageMax)) return false;
      if (criteria.country && criteria.proximity === "same-country") {
        if (!countriesMatch(emp.country, emp.country_code || emp.countryCode, criteria.country)) return false;
      }
      if (criteria.city && criteria.proximity === "same-city") {
        if ((emp.city || "").toLowerCase() !== criteria.city.toLowerCase()) return false;
      }
      if (criteria.skills.length) {
        const empSkills = (emp.skills || []).map(s => String(s).toLowerCase());
        const match = criteria.skills.some(s => empSkills.some(es => es.includes(s) || s.includes(es)));
        if (!match) return false;
      }
      if (criteria.industry && criteria.industry !== "Any" && criteria.industry !== "") {
        const empCat = emp.jobCategory || emp.job_category || emp.industry || "";
        if (empCat && empCat !== criteria.industry) return false;
      }
      return true;
    })
    .map(emp => {
      // Normalize snake_case DB row → camelCase for rendering
      const n = normalizeEmp(emp);
      return { ...emp, ...n, matchScore: computeMatchScore(n, criteria) };
    })
    .sort((a, b) => b.matchScore - a.matchScore);

  selectedCandidates = [];
  renderResults(results);
  const searchResults = document.getElementById("searchResults");
  if (searchResults) {
    searchResults.classList.remove("js-hidden");
    searchResults.scrollIntoView({ behavior: "smooth" });
  }
}

function normalizeEmp(emp) {
  return {
    id: emp.id,
    fullName: emp.full_name || emp.fullName,
    preferredName: emp.preferred_name || emp.preferredName,
    jobTitle: emp.job_title || emp.jobTitle,
    industry: emp.industry || emp.job_category || emp.jobCategory,
    country: emp.country_name || emp.country,
    countryCode: emp.country_code || emp.countryCode,
    city: emp.city,
    gender: emp.gender,
    education: emp.education,
    experienceYears: emp.experience_years || emp.experienceYears || 0,
    skills: Array.isArray(emp.skills) ? emp.skills : [],
    age: emp.age,
    full_name: emp.full_name,
    preferred_name: emp.preferred_name,
    job_title: emp.job_title,
    job_category: emp.job_category,
    experience_years: emp.experience_years
  };
}

function renderResults(results) {
  const list = document.getElementById("resultsList");
  document.getElementById("resultCount").textContent = `(${results.length})`;
  if (results.length === 0) {
    list.innerHTML = '<p class="empty">No matching candidates found. Try broadening your criteria.</p>';
    document.getElementById("unlockBar").classList.add("js-hidden");
    return;
  }
  list.innerHTML = results.map(emp => {
    const skillsHtml = (emp.skills || []).slice(0, 5).map(s => `<span class="skill-tag">${escapeHtml(s)}</span>`).join("");
    const score = emp.matchScore != null ? emp.matchScore : 70;
    const scoreClass = score >= 85 ? "score-high" : score >= 70 ? "score-mid" : "score-low";
    return `
      <div class="result-card" data-id="${escapeHtml(emp.id)}">
        <div class="result-header">
          <div class="result-avatar">${icon3d(emp.gender === "Female" ? "girl" : "boy", "icon3d--result-avatar")}</div>
          <div class="flex-1">
            <h4>${escapeHtml(emp.preferredName || (emp.fullName || "").split(" ")[0] || "Candidate")} •••</h4>
            <div class="meta">${escapeHtml(emp.jobTitle || "Professional")} • ${escapeHtml(emp.city)}, ${escapeHtml(emp.country)}</div>
          </div>
          <div class="match-score ${scoreClass}" title="ATS match score">${score}%</div>
        </div>
        <div class="meta">${escapeHtml(emp.education || "—")} • ${escapeHtml(emp.experienceYears || 0)}+ yrs exp • Age ~${escapeHtml(emp.age || "N/A")}</div>
        <div class="skills">${skillsHtml}</div>
        <div class="contact-hidden">${icon3d("lock", "icon3d--contact")} Phone & Email hidden until payment confirmed</div>
        <div class="mt-sm">
          <label class="select-label">
            <input type="checkbox" class="select-cb" data-id="${escapeHtml(emp.id)}" /> Select to unlock
          </label>
        </div>
      </div>
    `;
  }).join("");
  document.getElementById("unlockBar").classList.remove("js-hidden");
  updateSelectedCount();
}

function toggleSelect(id, force) {
  const idx = selectedCandidates.indexOf(id);
  if (typeof force === "boolean") {
    if (force && idx < 0) selectedCandidates.push(id);
    else if (!force && idx >= 0) selectedCandidates.splice(idx, 1);
  } else {
    if (idx >= 0) selectedCandidates.splice(idx, 1);
    else selectedCandidates.push(id);
  }
  document.querySelectorAll(`.result-card[data-id="${id}"]`).forEach(card => {
    card.classList.toggle("selected", selectedCandidates.includes(id));
  });
  document.querySelectorAll(`.select-cb[data-id="${id}"]`).forEach(cb => {
    cb.checked = selectedCandidates.includes(id);
  });
  updateSelectedCount();
}

function updateSelectedCount() {
  document.getElementById("selectedCount").textContent = selectedCandidates.length + " selected";
}

function proceedToPayment() {
  if (selectedCandidates.length === 0) {
    toast("Please select at least one candidate", "error");
    return;
  }
  pendingUnlock = {
    id: "pay" + Date.now(),
    employerId: currentUser.id,
    candidateIds: [...selectedCandidates],
    amountUSD: BASE_PRICE_USD,
    amountNGN: getUnlockPriceNGN(),
    amountLabel: getUnlockPriceInCurrency(currentCurrency).text + " per job (equiv. ₦" + getUnlockPriceNGN().toLocaleString() + ")",
    createdAt: new Date().toISOString(),
    currency: "NGN",
    status: "pending"
  };
  document.getElementById("payCount").textContent = selectedCandidates.length;
  const priceInfo = getUnlockPriceInCurrency(currentCurrency);
  document.getElementById("payAmount").textContent = priceInfo.text;
  const payNgn = document.getElementById("payAmountNgn");
  if (payNgn) payNgn.textContent = priceInfo.code === "NGN" ? "" : ("Reference: " + priceInfo.ngnText + " NGN");
  const noteEl = document.getElementById("payReleaseNote");
  if (noteEl) noteEl.classList.remove("js-hidden");
  const rateNote = document.getElementById("payRateNote");
  if (rateNote) rateNote.textContent = priceInfo.note;
  showPage("payment");
}

// ---------- Payment (Paystack only) ----------
async function submitCardPayment() {
  if (!pendingUnlock) {
    toast("No pending order. Select candidates first.", "error");
    return;
  }
  if (!currentUser || !currentUser.id) {
    toast("Please log in before paying.", "error");
    return;
  }
  if (!apiReady()) {
    toast("API not configured. Check js/config/runtime-config.js (JOBCITYJOB_API_URL).", "error");
    return;
  }
  if (!paystackReady()) {
    toast("Paystack is not configured yet. Set PAYSTACK_PUBLIC_KEY in .env (or Vercel) and rebuild.", "error");
    return;
  }
  const email = (currentUser && (currentUser.email || currentUser.email2)) || "";
  if (!email || email.indexOf("@") < 0) {
    toast("A valid email is required for Paystack checkout.", "error");
    return;
  }

  pendingUnlock.method = "paystack";
  pendingUnlock.status = "pending";
  pendingUnlock.email = email;
  pendingUnlock.amountKobo = Math.round((pendingUnlock.amountNGN || getUnlockPriceNGN()) * 100);

  // Snapshot the order so retries use the same candidate set but a fresh reference.
  const order = { ...pendingUnlock };

  // Persist the order BEFORE opening checkout so the verification step
  // (edge function or client fallback) always has a row to confirm.
  const saved = await savePayment(order);
  if (!saved || !saved.ok) {
    const why = (saved && saved.error) || "";
    toast("Could not record your order" + (why ? ": " + why : ". Please try again."), "error");
    return;
  }
  // The server is the only source of payment references. Use the exact
  // reference it stored so verification can match the Paystack transaction.
  order.ref = saved.ref;

  const handler = PaystackPop.setup({
    key: JOBCITYJOB_PAYSTACK_PUBLIC_KEY,
    email,
    amount: order.amountKobo,
    currency: "NGN",
    ref: order.ref,
    callback: (response) => {
      void (async () => {
        await verifyPaystackOnServer(order, response.reference);
      })();
    },
    onClose: () => {
      toast("Payment window closed. You can retry when ready.", "");
    }
  });
  handler.openIframe();
}

/* Paystack returned a transaction reference. Verify it ENTIRELY server-side:
 * payments.verify asks the PHP backend to confirm the reference with Paystack
 * (the secret key never leaves the server), check the charged amount, then —
 * only on a verified match — mark the order confirmed and deliver the candidate
 * contacts. The browser never marks an order paid by itself. */
async function verifyPaystackOnServer(order, reference) {
  let data = null;
  let msg = "";
  try {
    data = await JCDB.verifyPayment({ reference, orderId: order.id });
  } catch (err) {
    msg = (err && err.message) || String(err);
  }

  if (msg) {
    toast(msg, "error");
  } else if (data && data.alreadyPaid) {
    toast("This transaction was already confirmed! Contacts are in your Message Centre.", "success");
  } else if (data && data.verified) {
    toast("Payment verified! Contacts unlocked in your Message Centre.", "success");
  } else {
    toast((data && data.message) || "Payment received. Contacts are delivered automatically once verified.", "warning");
  }

  showPage("employer-dash");
  clearPendingUnlock();
}

function clearPendingUnlock() {
  pendingUnlock = null;
  selectedCandidates = [];
}

async function savePayment(p) {
  const base = {
    id: p.id || ("pay" + Date.now()),
    employer_id: p.employerId,
    employer_email: p.email || null,
    candidate_ids: p.candidateIds,
    method: p.method,
    status: p.status,
    amount_label: p.amountLabel,
    amount_ngn: p.amountNGN,
    amount_usd: p.amountUSD
  };
  if (p.amountKobo) base.amount_kobo = p.amountKobo;
  if (p.currency) base.currency = p.currency;
  try {
    const row = await JCDB.createPayment(base);
    return { ok: !!row, row, ref: row && row.ref ? row.ref : null };
  } catch (err) {
    const msg = (err && err.message) || String(err);
    // Schema drift fallback: if the live jc_payments table predates the
    // newer optional columns, retry with only the core guaranteed fields.
    if (/column|PGRST|does not exist|syntax/i.test(msg)) {
      const reduced = {
        id: base.id,
        employer_id: base.employer_id,
        candidate_ids: base.candidate_ids,
        method: base.method,
        status: base.status,
        ref: base.ref
      };
      try {
        const row = await JCDB.createPayment(reduced);
        return { ok: !!row, row, reduced: true };
      } catch (err2) {
        return { ok: false, error: (err2 && err2.message) || String(err2) };
      }
    }
    return { ok: false, error: msg };
  }
}

/* Full candidate credentials are delivered ONLY by the server: payments.verify
 * (PHP) confirms the reference with Paystack, marks the order confirmed flag,
 * and writes the contacts + pipeline + jc_unlocks in one transaction. The
 * frontend never delivers contacts or records unlocks by itself. */


// ---------- Employer Dashboard ----------
async function renderEmployerDash() {
  if (!currentUser) return;
  const emprWelcome = document.getElementById("emprWelcome");
  if (emprWelcome) emprWelcome.textContent = "Welcome, " + currentUser.name;

  // refresh current user profile (pipeline/messages may have changed)
  if (apiReady()) {
    try {
      const fresh = await JCDB.currentProfile();
      if (fresh) {
        currentUser = { ...currentUser, ...fresh };
        saveUser();
      }
    } catch (_) {}
  }

  let myPending = [];
  if (apiReady()) {
    try {
      const all = await JCDB.listPayments(currentUser.id);
      myPending = all.filter(p => p.status === "pending_confirmation" && String(p.employer_id) === String(currentUser.id));
    } catch (_) {}
  }
  const pendBox = document.getElementById("pendingPayments");
  if (myPending.length === 0) {
    pendBox.innerHTML = '<p class="empty">None</p>';
  } else {
    pendBox.innerHTML = myPending.map(p => `
      <div class="message-item">
        <h4>${(p.candidate_ids || []).length} candidate(s) – ${formatPrice(p.amount_ngn)}</h4>
        <p>Status: Awaiting Paystack confirmation • ${escapeHtml(p.method || "paystack")}</p>
        <small>${new Date(p.created_at).toLocaleString()}</small>
      </div>
    `).join("");
  }

  const msgBox = document.getElementById("emprMessages");
  const msgs = (currentUser && currentUser.messages) || [];
  if (msgs.length === 0) {
    msgBox.innerHTML = '<p class="empty">No unlocked contacts yet. Complete a search and payment to receive candidate details here.</p>';
  } else {
    msgBox.innerHTML = msgs.map(m => `
      <div class="message-item">
        <h4>${escapeHtml(m.candidateName || "Candidate")}</h4>
        <p><strong>Phone:</strong> ${escapeHtml(m.phone || "—")}</p>
        <p><strong>WhatsApp:</strong> ${escapeHtml(m.whatsapp || m.phone || "—")}</p>
        <p><strong>Email:</strong> ${escapeHtml(m.email || "—")}</p>
        <p>${escapeHtml(m.jobTitle || "")} • ${escapeHtml(m.city || "")}, ${escapeHtml(m.country || "")}</p>
        <div class="invite-actions">
          <button type="button" class="btn btn-sm btn-whatsapp" data-action="invite" data-id="${escapeHtml(m.candidateId)}" data-channel="whatsapp">WhatsApp</button>
          <button type="button" class="btn btn-sm btn-sms" data-action="invite" data-id="${escapeHtml(m.candidateId)}" data-channel="sms">SMS</button>
          <button type="button" class="btn btn-sm btn-email" data-action="invite" data-id="${escapeHtml(m.candidateId)}" data-channel="email">Email</button>
          <button type="button" class="btn btn-sm btn-outline" data-action="export-ats" data-id="${escapeHtml(m.candidateId)}">Export ATS</button>
        </div>
        <small>Unlocked ${new Date(m.at).toLocaleString()}</small>
      </div>
    `).join("");
  }

  renderAtsPipeline();
  renderNotificationSection("emprNotifications", "emprNotifCount");
  refreshNotifications({ silent: true });
}

const ATS_STAGES = ["new", "screening", "interview", "offer", "hired", "rejected"];

function renderAtsPipeline() {
  const pipeline = (currentUser && currentUser.pipeline) || [];
  ATS_STAGES.forEach(stage => {
    const col = document.getElementById("atsCol-" + stage);
    const countEl = document.getElementById("atsCount-" + stage);
    if (!col) return;
    const items = pipeline.filter(p => p.stage === stage);
    if (countEl) countEl.textContent = items.length;
    if (items.length === 0) {
      col.innerHTML = '<p class="ats-empty">—</p>';
      return;
    }
    col.innerHTML = items.map(p => `
      <div class="ats-card">
        <strong>${escapeHtml(p.candidateName)}</strong>
        <div class="meta">${escapeHtml(p.jobTitle || "")} · ${escapeHtml(p.city || "")}, ${escapeHtml(p.country || "")}</div>
        <div class="meta">${escapeHtml(p.phone || "")} · ${escapeHtml(p.email || "")}</div>
        <div class="ats-actions">
          <select data-action="ats-stage" data-id="${escapeHtml(p.candidateId)}" title="Move stage">
            ${ATS_STAGES.map(s => `<option value="${s}" ${s === p.stage ? "selected" : ""}>${s}</option>`).join("")}
          </select>
          <button type="button" class="btn btn-sm btn-whatsapp" data-action="invite" data-id="${escapeHtml(p.candidateId)}" data-channel="whatsapp">WhatsApp</button>
          <button type="button" class="btn btn-sm btn-sms" data-action="invite" data-id="${escapeHtml(p.candidateId)}" data-channel="sms">SMS</button>
          <button type="button" class="btn btn-sm btn-email" data-action="invite" data-id="${escapeHtml(p.candidateId)}" data-channel="email">Email</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="ats-note" data-id="${escapeHtml(p.candidateId)}">Note</button>
          <button type="button" class="btn btn-sm btn-outline" data-action="export-ats" data-id="${escapeHtml(p.candidateId)}">ATS</button>
        </div>
        ${p.notes ? `<div class="ats-note">${escapeHtml(p.notes)}</div>` : ""}
      </div>
    `).join("");
  });
}

async function moveAtsStage(candidateId, stage) {
  if (!currentUser || !ATS_STAGES.includes(stage)) return;
  const current = (currentUser.pipeline) || [];
  const item = current.find(p => p.candidateId === candidateId);
  if (!item) return;
  item.stage = stage;
  if (!item.history) item.history = [];
  item.history.push({ stage, at: new Date().toISOString() });
  currentUser.pipeline = current;
  try {
    await JCDB.updateUserProfile(currentUser.id, { pipeline: current });
    renderAtsPipeline();
    toast("Moved to " + stage, "success");
  } catch (err) {
    toast("Could not update pipeline", "error");
  }
}

async function promptAtsNote(candidateId) {
  const note = window.prompt("Recruiter note (saved on candidate):", "");
  if (note == null) return;
  const current = (currentUser.pipeline) || [];
  const item = current.find(p => p.candidateId === candidateId);
  if (!item) return;
  item.notes = note;
  currentUser.pipeline = current;
  try {
    await JCDB.updateUserProfile(currentUser.id, { pipeline: current });
    renderAtsPipeline();
    toast("Note saved", "success");
  } catch (err) {
    toast("Could not save note", "error");
  }
}

function exportCandidateATS(candidateId) {
  const c = getCandidateContact(candidateId);
  if (!c) {
    toast("Candidate not found", "error");
    return;
  }
  const skills = Array.isArray(c.skills) ? c.skills.join(", ") : (c.skills || "");
  const text = [
    "CANDIDATE PROFILE — Jobcityjob ATS Export",
    "=====================================",
    "Full Name: " + (c.candidateName || ""),
    "Email: " + (c.email || ""),
    "Phone: " + (c.phone || ""),
    "WhatsApp: " + (c.whatsapp || c.phone || ""),
    "Job Title: " + (c.jobTitle || ""),
    "Category / Industry: " + (c.industry || ""),
    "Location: " + [c.city, c.country].filter(Boolean).join(", "),
    "Education: " + (c.education || ""),
    "Experience (years): " + (c.experienceYears != null ? c.experienceYears : ""),
    "Skills: " + skills,
    "Stage: " + (c.stage || "unlocked"),
    "Notes: " + (c.notes || ""),
    "",
    "RESUME / SUMMARY",
    "----------------",
    (c.resumeText || ""),
    "",
    "Exported: " + new Date().toISOString(),
    "Source: Jobcityjob"
  ].join("\n");

  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "Jobcityjob_ATS_" + (c.candidateName || "candidate").replace(/\s+/g, "_") + ".txt";
  a.click();
  URL.revokeObjectURL(url);
  toast("ATS profile downloaded", "success");
}

function computeMatchScore(emp, criteria) {
  let score = 55;
  const exp = emp.experienceYears || 0;
  const need = criteria.minExperience || 0;
  if (exp >= need + 3) score += 15;
  else if (exp >= need) score += 10;
  if (criteria.minEducation && criteria.minEducation !== "Any") {
    const req = EDU_RANK[criteria.minEducation] || 0;
    const has = EDU_RANK[emp.education] || 0;
    if (has > req) score += 10;
    else if (has === req) score += 8;
  } else score += 5;
  const want = criteria.skills || [];
  if (want.length) {
    const have = (emp.skills || []).map(s => String(s).toLowerCase());
    const hits = want.filter(s => have.some(h => h.includes(s) || s.includes(h))).length;
    score += Math.min(20, Math.round((hits / want.length) * 20));
  } else score += 8;
  const cat = emp.jobCategory || emp.industry || emp.job_category || "";
  if (criteria.industry && criteria.industry !== "Any" && cat === criteria.industry) score += 8;
  if (criteria.country && countriesMatch(emp.country, emp.countryCode || emp.country_code, criteria.country)) score += 5;
  if (emp.resumeText && want.length) {
    const rt = emp.resumeText.toLowerCase();
    if (want.some(s => rt.includes(s))) score += 4;
  }
  return Math.max(40, Math.min(99, score));
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------- Admin console ----------
const ADMIN_TAB_META = {
  overview:      { title: "Overview", subtitle: "Platform health, growth and revenue at a glance" },
  employers:     { title: "Employers", subtitle: "Registered companies and their hiring activity" },
  employees:     { title: "Job seekers", subtitle: "Registered employees and their complete profiles" },
  payments:      { title: "Payments & transactions", subtitle: "Every transaction — successful, failed and pending" },
  pricing:       { title: "Pricing", subtitle: "Set the fixed fee employers pay to unlock candidate contacts" },
  notifications: { title: "Notifications", subtitle: "Send announcements to employers, job seekers or everyone" }
};

async function adminLogin() {
  const input = document.getElementById("adminPass");
  const pass = input ? input.value : "";
  if (!pass.trim()) {
    if (input) {
      showFieldError(input, "Please fill out this field.");
      focusInvalidField(input);
    } else {
      toast("Please enter the admin password", "error");
    }
    return;
  }
  if (input) clearFieldError(input);
  if (!apiReady()) {
    toast("API not configured. Check js/config/runtime-config.js (JOBCITYJOB_API_URL).", "error");
    return;
  }
  const btn = document.getElementById("adminLoginBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Signing in…"; }
  try {
    const res = await JCDB.adminLogin(pass);
    if (res && res.ok) {
      if (input) input.value = "";
      adminShowConsole(true);
      adminSetTab("overview");
      toast("Welcome to the admin console.", "success");
      refreshAdminNotifications();
    } else {
      toast(((res && res.message) || "Wrong password."), "error");
    }
  } catch (err) {
    toast(((err && err.message) || "Wrong password."), "error");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Sign in to console"; }
  }
}

async function adminLogout() {
  try {
    if (apiReady()) await JCDB.adminLogout();
  } catch (_) {}
  adminState.stats = null;
  adminState.employers = [];
  adminState.employees = [];
  adminState.payments = [];
  adminState.sent = [];
  adminState.notifications = [];
  adminState.unread = 0;
  adminState.employersLoaded = false;
  adminState.employeesLoaded = false;
  adminState.tab = "overview";
  adminShowConsole(false);
  closeAdminModal();
  toast("Signed out of the admin console.", "success");
}

async function renderAdmin() {
  const login = document.getElementById("adminLoginBox");
  const panel = document.getElementById("adminPanel");
  if (!login || !panel) return;
  if (typeof JCDB === "undefined" || typeof apiReady !== "function" || !apiReady()) {
    adminShowConsole(false);
    return;
  }
  let isAdmin = false;
  try { isAdmin = await JCDB.isAdmin(); } catch (_) { isAdmin = false; }
  adminShowConsole(isAdmin);
  if (isAdmin) {
    adminSetTab(adminState.tab || "overview");
    refreshAdminNotifications();
  }
}

function adminShowConsole(show) {
  const login = document.getElementById("adminLoginBox");
  const panel = document.getElementById("adminPanel");
  if (login) login.classList.toggle("js-hidden", show);
  if (panel) panel.hidden = !show;
  if (!show) {
    const pass = document.getElementById("adminPass");
    if (pass) pass.value = "";
  }
}

function adminSetTab(tab) {
  if (!ADMIN_TAB_META[tab]) tab = "overview";
  adminState.tab = tab;
  document.querySelectorAll("#adminNav .admin-nav-btn").forEach(btn => {
    const active = btn.getAttribute("data-tab") === tab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-current", active ? "page" : "false");
  });
  const meta = ADMIN_TAB_META[tab];
  const titleEl = document.getElementById("adminTitle");
  const subEl = document.getElementById("adminSubtitle");
  if (titleEl) titleEl.textContent = meta.title;
  if (subEl) subEl.textContent = meta.subtitle;
  const loaders = {
    overview: adminLoadOverview,
    employers: adminLoadEmployers,
    employees: adminLoadEmployees,
    payments: adminLoadPayments,
    pricing: adminLoadPricing,
    notifications: adminLoadNotifications
  };
  (loaders[tab] || adminLoadOverview)();
}

function adminRefresh() {
  adminSetTab(adminState.tab || "overview");
  refreshAdminNotifications();
}

function adminSetContent(html) {
  const box = document.getElementById("adminContent");
  if (!box) return;
  box.innerHTML = html;
  associateFormLabels(box);
  prepareFormValidation(box);
}

function adminLoading(label) {
  adminSetContent(`<div class="admin-loading"><span class="admin-spinner"></span>${escapeHtml(label || "Loading…")}</div>`);
}

function adminError(err) {
  const message = (err && err.message) || "Something went wrong. Please try again.";
  adminSetContent(`
    <div class="admin-error-card">
      <strong>Could not load this section</strong>
      <p>${escapeHtml(message)}</p>
      <button class="btn btn-primary" data-action="admin-refresh">Try again</button>
    </div>`);
}

function adminMoney(value) {
  const n = Number(value) || 0;
  return "₦" + n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function adminDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  return isNaN(d.getTime()) ? "—" : d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function adminInitials(name, email) {
  const source = String(name || email || "?").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

function adminStatCard(icon, label, value, sub) {
  return `
    <div class="admin-stat-card">
      <div class="admin-stat-icon">${icon}</div>
      <div class="admin-stat-info">
        <span>${escapeHtml(label)}</span>
        <strong>${escapeHtml(String(value))}</strong>
        <small>${escapeHtml(sub || "")}</small>
      </div>
    </div>`;
}

function adminKpi(label, value) {
  return `<div class="admin-kpi"><span>${escapeHtml(label)}</span><strong>${escapeHtml(String(value))}</strong></div>`;
}

/* ---------- Overview ---------- */
async function adminLoadOverview() {
  adminLoading("Loading platform overview…");
  try {
    const s = await JCDB.adminStats();
    adminState.stats = s;
    const totalUsers = (Number(s.employers) || 0) + (Number(s.employees) || 0);
    adminSetContent(`
      <div class="admin-stat-grid">
        ${adminStatCard(icon3d("bag", "icon3d--admin-stat"), "Registered companies", (s.employers || 0).toLocaleString(), "Employer accounts")}
        ${adminStatCard(icon3d("boy", "icon3d--admin-stat"), "Job seekers", (s.employees || 0).toLocaleString(), "Employee accounts")}
        ${adminStatCard(icon3d("file-text", "icon3d--admin-stat"), "Job listings", (s.jobListings || 0).toLocaleString(), "Roles posted by employers")}
        ${adminStatCard(icon3d("mail", "icon3d--admin-stat"), "Applications", (s.applications || 0).toLocaleString(), "Applications received")}
        ${adminStatCard(icon3d("tick", "icon3d--admin-stat"), "Active companies", (s.activeCompanies || 0).toLocaleString(), "Complete profiles or paid")}
        ${adminStatCard(icon3d("credit-card", "icon3d--admin-stat"), "Confirmed revenue", adminMoney(s.total), (s.paidCount || 0) + " successful payments")}
      </div>

      <div class="admin-two-col">
        <section class="admin-panel-card">
          <div class="admin-panel-head">
            <div><h2>Website statistics</h2><p>Content, engagement and platform activity.</p></div>
            <span class="admin-chip">NGN</span>
          </div>
          <div class="admin-kpi-grid">
            ${adminKpi("Total users", (s.users || totalUsers).toLocaleString())}
            ${adminKpi("Contacts unlocked", (s.unlocks || 0).toLocaleString())}
            ${adminKpi("Blog posts", (s.blogPosts || 0).toLocaleString())}
            ${adminKpi("Ratings", (s.ratings || 0).toLocaleString())}
            ${adminKpi("Average rating", (Number(s.averageRating) || 0).toFixed(2) + " / 5")}
            ${adminKpi("Unlock price", adminMoney(s.unlockPriceNgn))}
          </div>
        </section>

        <section class="admin-panel-card">
          <div class="admin-panel-head">
            <div><h2>Transactions</h2><p>Paystack payment health.</p></div>
            <span class="admin-chip">Live</span>
          </div>
          <div class="admin-kpi-grid">
            ${adminKpi("All transactions", (s.totalTransactions || 0).toLocaleString())}
            ${adminKpi("Successful", (s.successfulPayments || 0).toLocaleString())}
            ${adminKpi("Pending", (s.pendingPayments || 0).toLocaleString())}
            ${adminKpi("Failed", (s.failedPayments || 0).toLocaleString())}
            ${adminKpi("Revenue (NGN)", adminMoney(s.total))}
            ${adminKpi("Avg. payment", s.paidCount ? adminMoney((Number(s.total) || 0) / s.paidCount) : adminMoney(0))}
          </div>
        </section>
      </div>

      <div class="admin-two-col">
        <section class="admin-panel-card">
          <div class="admin-panel-head">
            <div><h2>Growth — last 30 days</h2><p>New signups across both sides of the marketplace.</p></div>
          </div>
          <div class="admin-kpi-grid three">
            ${adminKpi("New signups", (s.recentSignups || 0).toLocaleString())}
            ${adminKpi("New companies", (s.newCompanies || 0).toLocaleString())}
            ${adminKpi("New job seekers", (s.newJobSeekers || 0).toLocaleString())}
          </div>
        </section>
        <section class="admin-panel-card">
          <div class="admin-panel-head">
            <div><h2>Quick actions</h2><p>Common admin tasks.</p></div>
          </div>
          <div class="admin-quick-actions">
            <button class="admin-action" data-action="admin-tab" data-tab="employers"><span><img class="icon3d icon3d--admin-action" src="assets/icons/3d/bag.png" alt="" aria-hidden="true" /></span> Review employers</button>
            <button class="admin-action" data-action="admin-tab" data-tab="employees"><span><img class="icon3d icon3d--admin-action" src="assets/icons/3d/boy.png" alt="" aria-hidden="true" /></span> Review job seekers</button>
            <button class="admin-action" data-action="admin-tab" data-tab="payments"><span><img class="icon3d icon3d--admin-action" src="assets/icons/3d/credit-card.png" alt="" aria-hidden="true" /></span> View payments</button>
            <button class="admin-action" data-action="admin-tab" data-tab="notifications"><span><img class="icon3d icon3d--admin-action" src="assets/icons/3d/megaphone.png" alt="" aria-hidden="true" /></span> Send notification</button>
          </div>
        </section>
      </div>
    `);
  } catch (err) {
    adminError(err);
  }
}

/* ---------- Employers ---------- */
async function adminLoadEmployers(force) {
  if (!force && adminState.employersLoaded) {
    renderAdminEmployers();
    return;
  }
  adminLoading("Loading employers…");
  try {
    adminState.employers = await JCDB.adminEmployers();
    adminState.employersLoaded = true;
    renderAdminEmployers();
  } catch (err) {
    adminError(err);
  }
}

function renderAdminEmployers() {
  const list = adminState.employers || [];
  adminSetContent(`
    <div class="admin-toolbar">
      <input type="search" id="adminEmployerSearch" class="admin-search" placeholder="Search company, contact or country…" data-action="admin-filter-employers" autocomplete="off" />
      <span class="admin-count" id="adminEmployerCount">${list.length} ${list.length === 1 ? "company" : "companies"}</span>
    </div>
    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead><tr><th>Company</th><th>Country</th><th>Status</th><th>Spend</th><th>Joined</th><th></th></tr></thead>
        <tbody id="adminEmployersBody">${adminEmployerRows(list)}</tbody>
      </table>
    </div>
  `);
}

function adminEmployerRows(list) {
  if (!list.length) {
    return `<tr><td colspan="6"><div class="admin-empty">No employers have registered yet.</div></td></tr>`;
  }
  return list.map(e => `
    <tr>
      <td>
        <div class="admin-entity">
          <span class="admin-avatar">${escapeHtml(adminInitials(e.name, e.email))}</span>
          <div><strong>${escapeHtml(e.name || "Unnamed company")}</strong><small>${escapeHtml(e.email || "")}</small></div>
        </div>
      </td>
      <td>${escapeHtml(e.country || "—")}</td>
      <td><span class="admin-badge ${e.profile_complete ? "ok" : "warn"}">${e.profile_complete ? "Profile complete" : "Incomplete"}</span></td>
      <td><strong>${adminMoney(e.total_spent)}</strong><small class="admin-cell-note">${e.successful_payments || 0} paid · ${e.unlock_count || 0} unlocks</small></td>
      <td>${adminDate(e.created_at)}</td>
      <td><button type="button" class="admin-btn-sm" data-action="admin-view-employer" data-id="${escapeHtml(e.id)}">View</button></td>
    </tr>`).join("");
}

function adminFilterEmployers(value) {
  const q = String(value || "").trim().toLowerCase();
  const list = (adminState.employers || []).filter(e => {
    if (!q) return true;
    return [e.name, e.email, e.country, e.id].join(" ").toLowerCase().includes(q);
  });
  const body = document.getElementById("adminEmployersBody");
  const count = document.getElementById("adminEmployerCount");
  if (body) body.innerHTML = adminEmployerRows(list);
  if (count) count.textContent = list.length + " " + (list.length === 1 ? "company" : "companies");
}

function adminViewEmployer(id) {
  const e = (adminState.employers || []).find(x => String(x.id) === String(id));
  if (!e) return;
  openAdminModal(`
    <div class="admin-modal-head">
      <div class="admin-entity">
        <span class="admin-avatar large">${escapeHtml(adminInitials(e.name, e.email))}</span>
        <div><h2>${escapeHtml(e.name || "Unnamed company")}</h2><p>${escapeHtml(e.email || "")}</p></div>
      </div>
      <span class="admin-badge ${e.profile_complete ? "ok" : "warn"}">${e.profile_complete ? "Profile complete" : "Incomplete profile"}</span>
    </div>
    ${adminDetailSection("Company profile", [
      ["Country", e.country || "—"],
      ["Account type", "Employer"],
      ["Joined", adminDate(e.created_at)],
      ["Account ID", e.id]
    ])}
    ${adminDetailSection("Activity", [
      ["Total spend", adminMoney(e.total_spent)],
      ["Successful payments", String(e.successful_payments || 0)],
      ["All transactions", String(e.payment_count || 0)],
      ["Contacts unlocked", String(e.unlock_count || 0)],
      ["Pipeline candidates", String(e.pipeline_count || 0)],
      ["Messages", String(e.messages_count || 0)],
      ["Unread notifications", String(e.unread_notifications || 0)]
    ])}
    <div class="admin-modal-actions">
      <button type="button" class="btn btn-outline" data-action="close-admin-modal">Close</button>
      <button type="button" class="btn btn-primary" data-action="admin-goto-notifications">Send notification</button>
    </div>
  `);
}

/* ---------- Employees ---------- */
async function adminLoadEmployees(force) {
  if (!force && adminState.employeesLoaded) {
    renderAdminEmployees();
    return;
  }
  adminLoading("Loading job seekers…");
  try {
    adminState.employees = await JCDB.adminEmployees();
    adminState.employeesLoaded = true;
    renderAdminEmployees();
  } catch (err) {
    adminError(err);
  }
}

function renderAdminEmployees() {
  const list = adminState.employees || [];
  adminSetContent(`
    <div class="admin-toolbar">
      <input type="search" id="adminEmployeeSearch" class="admin-search" placeholder="Search name, job title, skill or country…" data-action="admin-filter-employees" autocomplete="off" />
      <span class="admin-count" id="adminEmployeeCount">${list.length} ${list.length === 1 ? "job seeker" : "job seekers"}</span>
    </div>
    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead><tr><th>Job seeker</th><th>Current role</th><th>Location</th><th>Profile</th><th>Joined</th><th></th></tr></thead>
        <tbody id="adminEmployeesBody">${adminEmployeeRows(list)}</tbody>
      </table>
    </div>
  `);
}

function adminEmployeeRows(list) {
  if (!list.length) {
    return `<tr><td colspan="6"><div class="admin-empty">No job seekers have registered yet.</div></td></tr>`;
  }
  return list.map(e => {
    const name = e.full_name || e.account_name || e.account_email || "Job seeker";
    return `
      <tr>
        <td>
          <div class="admin-entity">
            <span class="admin-avatar">${escapeHtml(adminInitials(name, e.account_email))}</span>
            <div><strong>${escapeHtml(name)}</strong><small>${escapeHtml(e.email || e.account_email || "")}</small></div>
          </div>
        </td>
        <td>${escapeHtml(e.job_title || "—")}<small class="admin-cell-note">${escapeHtml(e.industry || e.job_category || "")}</small></td>
        <td>${escapeHtml([e.city, e.country].filter(Boolean).join(", ") || "—")}</td>
        <td><span class="admin-badge ${e.has_profile ? "ok" : "warn"}">${e.has_profile ? "Profile complete" : "No profile yet"}</span></td>
        <td>${adminDate(e.joined_at)}</td>
        <td><button type="button" class="admin-btn-sm" data-action="admin-view-employee" data-id="${escapeHtml(e.account_id)}">View</button></td>
      </tr>`;
  }).join("");
}

function adminFilterEmployees(value) {
  const q = String(value || "").trim().toLowerCase();
  const list = (adminState.employees || []).filter(e => {
    if (!q) return true;
    const skills = Array.isArray(e.skills) ? e.skills.join(" ") : "";
    return [e.full_name, e.account_name, e.account_email, e.email, e.job_title, e.industry,
      e.job_category, e.country, e.city, skills].join(" ").toLowerCase().includes(q);
  });
  const body = document.getElementById("adminEmployeesBody");
  const count = document.getElementById("adminEmployeeCount");
  if (body) body.innerHTML = adminEmployeeRows(list);
  if (count) count.textContent = list.length + " " + (list.length === 1 ? "job seeker" : "job seekers");
}

function adminViewEmployee(accountId) {
  const e = (adminState.employees || []).find(x => String(x.account_id) === String(accountId));
  if (!e) return;
  const name = e.full_name || e.account_name || e.account_email || "Job seeker";
  const skills = Array.isArray(e.skills) && e.skills.length ? e.skills.join(", ") : "—";
  const extras = (e.extra && typeof e.extra === "object") ? Object.entries(e.extra).map(([k, v]) => `${k}: ${v}`).join(", ") : "";
  openAdminModal(`
    <div class="admin-modal-head">
      <div class="admin-entity">
        <span class="admin-avatar large">${escapeHtml(adminInitials(name, e.account_email))}</span>
        <div><h2>${escapeHtml(name)}</h2><p>${escapeHtml(e.job_title || "Job seeker")}${e.account_email ? " · " + escapeHtml(e.account_email) : ""}</p></div>
      </div>
      <span class="admin-badge ${e.has_profile ? "ok" : "warn"}">${e.has_profile ? "Profile complete" : "No profile yet"}</span>
    </div>
    ${adminDetailSection("Contact", [
      ["Account email", e.account_email || "—"],
      ["Profile email", e.email || "—"],
      ["Phone", e.phone || "—"],
      ["WhatsApp", e.whatsapp || "—"],
      ["Alt. phone", e.phone2 || "—"],
      ["Address", [e.address, e.city, e.state, e.country].filter(Boolean).join(", ") || "—"]
    ])}
    ${adminDetailSection("Personal", [
      ["Gender", e.gender || "—"],
      ["Age", e.age != null ? String(e.age) : "—"],
      ["Date of birth", e.dob || "—"],
      ["Marital status", e.marital || "—"],
      ["Nationality", e.nationality || "—"]
    ])}
    ${adminDetailSection("Professional", [
      ["Job title", e.job_title || "—"],
      ["Industry", e.industry || "—"],
      ["Category", e.job_category || "—"],
      ["Experience", (Number(e.experience_years) || 0) + " years"],
      ["Education", e.education || "—"],
      ["Institution", e.institution || "—"],
      ["Skills", skills],
      ["Availability", e.availability || "—"],
      ["Work type", e.work_type || "—"],
      ["Expected salary", e.salary_min != null ? (e.salary_currency || "USD") + " " + Number(e.salary_min).toLocaleString() : "—"]
    ])}
    ${adminDetailSection("Account", [
      ["Joined", adminDate(e.joined_at)],
      ["Profile updated", adminDate(e.updated_at)],
      ["Unread notifications", String(e.unread_notifications || 0)],
      ["ID verified", e.id_verified ? "Yes" : "No"],
      ["References", [e.ref_name, e.ref_org, e.ref_phone].filter(Boolean).join(" · ") || "—"]
    ])}
    ${e.summary ? `<div class="admin-detail-section"><h3>Summary</h3><p class="admin-prose">${escapeHtml(e.summary)}</p></div>` : ""}
    ${extras ? `<div class="admin-detail-section"><h3>Additional details</h3><p class="admin-prose">${escapeHtml(extras)}</p></div>` : ""}
    <div class="admin-modal-actions">
      <button type="button" class="btn btn-outline" data-action="close-admin-modal">Close</button>
      <button type="button" class="btn btn-primary" data-action="admin-goto-notifications">Send notification</button>
    </div>
  `);
}

/* ---------- Payments ---------- */
async function adminLoadPayments(filter) {
  const selected = filter || adminState.paymentFilter || "all";
  adminState.paymentFilter = selected;
  adminLoading("Loading transactions…");
  try {
    const data = await JCDB.adminPayments(selected);
    adminState.payments = data.payments || [];
    adminState.paymentsSummary = data.summary || {};
    renderAdminPayments();
  } catch (err) {
    adminError(err);
  }
}

function renderAdminPayments() {
  const list = adminState.payments || [];
  const s = adminState.paymentsSummary || {};
  const filters = [
    ["all", "All transactions", s.all || 0],
    ["confirmed", "Successful", s.confirmed || 0],
    ["pending", "Pending", s.pending || 0],
    ["failed", "Failed", s.failed || 0],
    ["refunded", "Refunded", s.refunded || 0]
  ];
  adminSetContent(`
    <div class="admin-stat-grid compact">
      ${adminStatCard(icon3d("credit-card", "icon3d--admin-stat"), "All transactions", (s.all || 0).toLocaleString(), "Payment history")}
      ${adminStatCard(icon3d("tick", "icon3d--admin-stat"), "Successful", (s.confirmed || 0).toLocaleString(), adminMoney(s.confirmed_ngn))}
      ${adminStatCard(icon3d("clock", "icon3d--admin-stat"), "Pending", (s.pending || 0).toLocaleString(), "Awaiting confirmation")}
      ${adminStatCard(icon3d("fire", "icon3d--admin-stat"), "Failed", (s.failed || 0).toLocaleString(), "Unsuccessful attempts")}
    </div>
    <div class="admin-filter-row" role="tablist" aria-label="Payment filters">
      ${filters.map(([key, label, count]) => `
        <button type="button" class="admin-filter-btn ${adminState.paymentFilter === key ? "active" : ""}" data-action="admin-filter-payments" data-filter="${escapeHtml(key)}">
          ${label}<span>${count}</span>
        </button>`).join("")}
    </div>
    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead><tr><th>Reference</th><th>Employer</th><th>Candidates</th><th>Amount</th><th>Status</th><th>Date</th><th></th></tr></thead>
        <tbody id="adminPaymentsBody">${adminPaymentRows(list)}</tbody>
      </table>
    </div>
  `);
}

function adminPaymentRows(list) {
  if (!list.length) {
    return `<tr><td colspan="7"><div class="admin-empty">No transactions match this filter.</div></td></tr>`;
  }
  return list.map(p => `
    <tr>
      <td><strong class="admin-mono">${escapeHtml(p.ref || p.id)}</strong><small class="admin-cell-note">${escapeHtml(p.method || "—")}</small></td>
      <td><strong>${escapeHtml(p.employer_name || "Employer")}</strong><small class="admin-cell-note">${escapeHtml(p.employer_email || "")}</small></td>
      <td>${(p.candidate_ids || []).length}</td>
      <td><strong>${adminMoney(p.amount_ngn)}</strong><small class="admin-cell-note">${escapeHtml(p.currency || "NGN")}</small></td>
      <td>${adminStatusBadge(p.status)}</td>
      <td>${adminDate(p.created_at)}</td>
      <td><button type="button" class="admin-btn-sm" data-action="admin-view-payment" data-id="${escapeHtml(p.id)}">View</button></td>
    </tr>`).join("");
}

function adminStatusBadge(status) {
  const s = String(status || "pending").toLowerCase();
  let cls = "warn";
  let label = s.replace(/_/g, " ");
  if (s === "confirmed" || s === "success") { cls = "ok"; label = "Confirmed"; }
  else if (["failed", "declined", "cancelled", "abandoned", "reversed"].includes(s)) { cls = "danger"; label = "Failed"; }
  else if (s === "refunded") { cls = "info"; label = "Refunded"; }
  else if (["pending", "pending_confirmation", "pending_payment"].includes(s)) { cls = "warn"; label = "Pending"; }
  return `<span class="admin-badge ${cls}">${escapeHtml(label)}</span>`;
}

function adminViewPayment(id) {
  const p = (adminState.payments || []).find(x => String(x.id) === String(id));
  if (!p) return;
  const candidates = (p.candidate_ids || []).map(c => `<code>${escapeHtml(c)}</code>`).join(" ") || "—";
  openAdminModal(`
    <div class="admin-modal-head">
      <div><h2>Transaction</h2><p class="admin-mono">${escapeHtml(p.id)}</p></div>
      ${adminStatusBadge(p.status)}
    </div>
    ${adminDetailSection("Payment", [
      ["Reference", p.ref || "—"],
      ["Amount", adminMoney(p.amount_ngn)],
      ["Currency", p.currency || "NGN"],
      ["Method", p.method || "—"],
      ["Created", p.created_at ? new Date(p.created_at).toLocaleString() : "—"],
      ["Confirmed", p.confirmed_at ? new Date(p.confirmed_at).toLocaleString() : "—"]
    ])}
    ${adminDetailSection("Employer", [
      ["Name", p.employer_name || "—"],
      ["Email", p.employer_email || "—"],
      ["Country", p.employer_country || "—"],
      ["Employer ID", p.employer_id || "—"]
    ])}
    <div class="admin-detail-section"><h3>Candidate contacts purchased (${(p.candidate_ids || []).length})</h3><div class="admin-candidate-list">${candidates}</div></div>
    <div class="admin-modal-actions">
      <button type="button" class="btn btn-outline" data-action="close-admin-modal">Close</button>
    </div>
  `);
}

/* ---------- Pricing ---------- */
async function adminLoadPricing() {
  adminLoading("Loading pricing…");
  let amount = getUnlockPriceNGN();
  try {
    const stored = await JCDB.getSetting("unlock_price_ngn");
    const parsed = Number(stored && typeof stored === "object" ? (stored.amount ?? stored.value) : stored);
    if (Number.isFinite(parsed) && parsed > 0) amount = parsed;
  } catch (_) {}
  adminSetContent(`
    <div class="admin-two-col pricing">
      <section class="admin-panel-card">
        <div class="admin-panel-head">
          <div><h2>Employer unlock fee</h2><p>This is the fixed amount an employer pays to unlock candidate contact details.</p></div>
          <span class="admin-chip">NGN</span>
        </div>
        <div class="admin-price-current">
          <span>Current price</span>
          <strong>${adminMoney(amount)}</strong>
          <small>Per candidate contact unlock</small>
        </div>
        <form class="admin-form" data-form="admin-pricing">
          <div class="form-group">
            <label for="adminPriceInput">New price (NGN)</label>
            <div class="admin-price-input">
              <span>₦</span>
              <input type="number" id="adminPriceInput" min="1" step="1" value="${Number(amount)}" required />
            </div>
            <p class="admin-hint">The server applies this price to every new payment immediately. Existing confirmed payments are not changed.</p>
          </div>
          <button type="submit" class="btn btn-primary" id="adminPriceSaveBtn">Save new price</button>
        </form>
      </section>
      <section class="admin-panel-card">
        <div class="admin-panel-head"><div><h2>How pricing works</h2><p>Transparent, automatic, no approvals.</p></div></div>
        <ul class="admin-list-check">
          <li>The price is stored securely in the database.</li>
          <li>Employers see the updated price on the pricing page and at checkout.</li>
          <li>Future payments are created with the new amount server-side.</li>
          <li>Payments remain fully automatic through Paystack — no manual approval.</li>
        </ul>
      </section>
    </div>
  `);
}

async function adminSavePricing(e) {
  if (e) e.preventDefault();
  const input = document.getElementById("adminPriceInput");
  const value = Number(input ? input.value : 0);
  if (!Number.isFinite(value) || value <= 0) {
    toast("Enter a price greater than zero.", "error");
    return;
  }
  const btn = document.getElementById("adminPriceSaveBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
  try {
    await JCDB.setSetting("unlock_price_ngn", value);
    unlockPriceNGN = value;
    updatePriceDisplay();
    toast("Price updated to " + adminMoney(value) + ". Future payments will use it.", "success");
    adminState.stats = null;
    adminLoadPricing();
  } catch (err) {
    toast((err && err.message) || "Could not update the price.", "error");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Save new price"; }
  }
}

/* ---------- Notifications management ---------- */
async function adminLoadNotifications() {
  adminLoading("Loading notifications…");
  try {
    const results = await Promise.all([
      JCDB.adminSentNotifications(),
      adminState.stats ? Promise.resolve(adminState.stats) : JCDB.adminStats()
    ]);
    adminState.sent = results[0] || [];
    adminState.stats = results[1] || adminState.stats;
    const s = adminState.stats || {};
    adminSetContent(`
      <div class="admin-notif-layout">
        <section class="admin-panel-card">
          <div class="admin-panel-head">
            <div><h2>Send a notification</h2><p>It appears instantly in the recipient's notification section after login.</p></div>
          </div>
          <form class="admin-form" data-form="admin-notification">
            <div class="form-group">
              <label for="adminNotifAudience">Audience</label>
              <select id="adminNotifAudience">
                <option value="all">Everyone (employers + job seekers)</option>
                <option value="employer">Employers only</option>
                <option value="employee">Job seekers only</option>
              </select>
              <p class="admin-hint">${(s.employers || 0).toLocaleString()} employers · ${(s.employees || 0).toLocaleString()} job seekers</p>
            </div>
            <div class="form-group">
              <label for="adminNotifType">Type</label>
              <select id="adminNotifType">
                <option value="announcement">Announcement</option>
                <option value="system">System notice</option>
                <option value="alert">Important alert</option>
              </select>
            </div>
            <div class="form-group">
              <label for="adminNotifTitle">Title</label>
              <input type="text" id="adminNotifTitle" maxlength="255" placeholder="e.g. New talent available this week" required />
            </div>
            <div class="form-group">
              <label for="adminNotifBody">Message</label>
              <textarea id="adminNotifBody" rows="5" maxlength="2000" placeholder="Write your announcement…" required></textarea>
            </div>
            <button type="submit" class="btn btn-primary" id="adminNotifSendBtn">Send notification</button>
          </form>
        </section>

        <section class="admin-panel-card">
          <div class="admin-panel-head">
            <div><h2>Recent broadcasts</h2><p>Delivery and read counts for sent announcements.</p></div>
          </div>
          ${adminSentRows(adminState.sent)}
        </section>
      </div>
    `);
  } catch (err) {
    adminError(err);
  }
}

function adminSentRows(sent) {
  if (!sent || !sent.length) {
    return `<div class="admin-empty">No broadcast notifications sent yet.</div>`;
  }
  return `
    <div class="admin-sent-list">
      ${sent.map(item => {
        const audience = item.audience === "all" ? "Everyone" : item.audience === "employer" ? "Employers" : item.audience === "employee" ? "Job seekers" : "Specific user";
        const recipients = Number(item.recipients) || 0;
        const reads = Number(item.read_count) || 0;
        const pct = recipients ? Math.round((reads / recipients) * 100) : 0;
        return `
          <div class="admin-sent-item">
            <div class="admin-sent-top">
              <strong>${escapeHtml(item.title || "Notification")}</strong>
              <span class="admin-badge info">${escapeHtml(audience)}</span>
            </div>
            <p>${escapeHtml(item.body || "")}</p>
            <div class="admin-sent-meta">
              <span>${adminDate(item.created_at)}</span>
              <span>${recipients} recipient${recipients === 1 ? "" : "s"}</span>
              <span>${reads} read (${pct}%)</span>
            </div>
            <progress class="admin-progress" value="${pct}" max="100"></progress>
          </div>`;
      }).join("")}
    </div>`;
}

async function adminSendNotificationForm(e) {
  if (e) e.preventDefault();
  const audience = document.getElementById("adminNotifAudience")?.value || "all";
  const type = document.getElementById("adminNotifType")?.value || "announcement";
  const title = (document.getElementById("adminNotifTitle")?.value || "").trim();
  const body = (document.getElementById("adminNotifBody")?.value || "").trim();
  if (!title || !body) {
    toast("Enter both a title and a message.", "error");
    return;
  }
  const btn = document.getElementById("adminNotifSendBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Sending…"; }
  try {
    const res = await JCDB.adminSendNotification({ audience, type, title, body });
    if (!res.sent) {
      toast(res.message || "No recipients matched this audience.", "error");
    } else {
      toast("Notification sent to " + res.sent + " recipient" + (res.sent === 1 ? "" : "s") + ".", "success");
      await adminLoadNotifications();
      refreshAdminNotifications();
    }
  } catch (err) {
    toast((err && err.message) || "Could not send the notification.", "error");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Send notification"; }
  }
}

/* ---------- Admin inbox ---------- */
function adminNotificationItemHtml(n) {
  return `
    <div class="notif-item ${n.is_read ? "" : "unread"} compact">
      <div class="notif-item-icon">${notificationIcon(n.type)}</div>
      <div class="notif-item-body">
        <div class="notif-item-top">
          <strong>${escapeHtml(n.title || "Notification")}</strong>
          <span class="notif-time">${escapeHtml(notificationWhen(n.created_at))}</span>
        </div>
        <p>${escapeHtml(n.body || "")}</p>
      </div>
      ${n.is_read ? `<span class="notif-read-done">${icon3d("tick", "icon3d--tiny")}</span>` : `<button type="button" class="notif-read-btn" title="Mark as read" aria-label="Mark as read" data-action="admin-notification-read" data-id="${escapeHtml(n.id)}">${icon3d("tick", "icon3d--tiny")}</button>`}
    </div>`;
}

function renderAdminNotificationPanel() {
  const panel = document.getElementById("adminNotifPanel");
  if (!panel) return;
  const list = adminState.notifications || [];
  panel.innerHTML = `
    <div class="notif-panel-head">
      <strong>Admin notifications</strong>
      <button type="button" class="notif-mark-all" data-action="admin-notifications-read-all">Mark all read</button>
    </div>
    <div class="notif-panel-list">
      ${list.length ? list.slice(0, 12).map(adminNotificationItemHtml).join("") : '<p class="notif-empty">No admin notifications yet.</p>'}
    </div>`;
}

async function refreshAdminNotifications() {
  if (!apiReady()) return;
  try {
    const data = await JCDB.adminNotifications();
    adminState.notifications = data.notifications || [];
    adminState.unread = Number(data.unread) || 0;
  } catch (_) {
    adminState.notifications = [];
    adminState.unread = 0;
  }
  const badge = document.getElementById("adminNotifBadge");
  if (badge) {
    badge.textContent = adminState.unread > 99 ? "99+" : String(adminState.unread);
    badge.hidden = adminState.unread === 0;
  }
  renderAdminNotificationPanel();
}

function toggleAdminNotifications(e) {
  if (e) { e.preventDefault(); e.stopPropagation(); }
  const panel = document.getElementById("adminNotifPanel");
  const btn = document.getElementById("adminNotifBtn");
  if (!panel) return;
  const opening = panel.hidden;
  panel.hidden = !opening;
  if (btn) btn.setAttribute("aria-expanded", String(opening));
  if (opening) {
    renderAdminNotificationPanel();
    refreshAdminNotifications();
  }
}

async function adminMarkNotificationRead(id, all) {
  if (!apiReady()) return;
  try {
    const res = await JCDB.adminMarkNotificationRead(all ? null : id, !!all);
    if (all) {
      adminState.notifications.forEach(n => { n.is_read = true; });
    } else {
      const item = adminState.notifications.find(n => n.id === id);
      if (item) item.is_read = true;
    }
    adminState.unread = typeof res.unread === "number" ? res.unread : 0;
    const badge = document.getElementById("adminNotifBadge");
    if (badge) {
      badge.textContent = adminState.unread > 99 ? "99+" : String(adminState.unread);
      badge.hidden = adminState.unread === 0;
    }
    renderAdminNotificationPanel();
  } catch (err) {
    toast((err && err.message) || "Could not update the notification.", "error");
  }
}

/* ---------- Admin detail dialog ---------- */
function openAdminModal(html) {
  const overlay = document.getElementById("adminModal");
  const body = document.getElementById("adminModalBody");
  if (!overlay || !body) return;
  if (overlay.hidden) {
    modalReturnFocus.set(overlay, document.activeElement);
    overlay.hidden = false;
    document.body.classList.add("admin-modal-open");
  }
  body.innerHTML = html;
  associateFormLabels(body);
  prepareFormValidation(body);
  focusModal(overlay);
}

function closeAdminModal() {
  const overlay = document.getElementById("adminModal");
  if (!overlay || overlay.hidden) return;
  overlay.hidden = true;
  restoreModalFocus(overlay);
  document.body.classList.remove("admin-modal-open");
}

function adminDetailRow(label, value) {
  return `<div class="admin-detail-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value == null || value === "" ? "—" : String(value))}</strong></div>`;
}

function adminDetailSection(title, rows) {
  return `
    <div class="admin-detail-section">
      <h3>${escapeHtml(title)}</h3>
      <div class="admin-detail-grid">${rows.map(([label, value]) => adminDetailRow(label, value)).join("")}</div>
    </div>`;
}

function injectAdminPage() {
  if (document.getElementById("page-admin")) return;
  const html = `
    <section id="page-admin" class="page admin-page">
      <div class="admin-login-shell" id="adminLoginBox">
        <div class="admin-login-card">
          <div class="admin-login-brand">
            <span class="admin-login-logo"><img class="icon3d icon3d--admin-logo" src="assets/icons/3d/tools.png" alt="" aria-hidden="true" /></span>
            <div><strong>Jobcityjob</strong><span>Administration console</span></div>
          </div>
          <h1>Welcome back, admin</h1>
          <p>Sign in to manage employers, job seekers, payments, pricing and notifications.</p>
          <div class="form-group">
            <label for="adminPass">Admin password</label>
            <input type="password" id="adminPass" placeholder="Enter admin password" autocomplete="current-password" required />
          </div>
          <button class="btn btn-primary btn-block" id="adminLoginBtn" data-action="admin-login">Sign in to console</button>
          <a href="/" class="admin-back-link" data-action="page" data-page="home" data-prevent-default="true"><img class="icon3d icon3d--admin-back" src="assets/icons/3d/back.png" alt="" aria-hidden="true" /> Back to the website</a>
        </div>
      </div>

      <div class="admin-console" id="adminPanel" hidden>
        <aside class="admin-sidebar">
          <div class="admin-sidebar-brand">
            <span class="admin-sidebar-logo"><img class="icon3d icon3d--admin-logo" src="assets/icons/3d/tools.png" alt="" aria-hidden="true" /></span>
            <div><strong>Jobcityjob</strong><span>Admin console</span></div>
          </div>
          <nav class="admin-nav" id="adminNav" aria-label="Admin sections">
            <button type="button" class="admin-nav-btn active" data-action="admin-tab" data-tab="overview"><span><img class="icon3d icon3d--admin-nav" src="assets/icons/3d/chart.png" alt="" aria-hidden="true" /></span> Overview</button>
            <button type="button" class="admin-nav-btn" data-action="admin-tab" data-tab="employers"><span><img class="icon3d icon3d--admin-nav" src="assets/icons/3d/bag.png" alt="" aria-hidden="true" /></span> Employers</button>
            <button type="button" class="admin-nav-btn" data-action="admin-tab" data-tab="employees"><span><img class="icon3d icon3d--admin-nav" src="assets/icons/3d/boy.png" alt="" aria-hidden="true" /></span> Job seekers</button>
            <button type="button" class="admin-nav-btn" data-action="admin-tab" data-tab="payments"><span><img class="icon3d icon3d--admin-nav" src="assets/icons/3d/credit-card.png" alt="" aria-hidden="true" /></span> Payments</button>
            <button type="button" class="admin-nav-btn" data-action="admin-tab" data-tab="pricing"><span><img class="icon3d icon3d--admin-nav" src="assets/icons/3d/money.png" alt="" aria-hidden="true" /></span> Pricing</button>
            <button type="button" class="admin-nav-btn" data-action="admin-tab" data-tab="notifications"><span><img class="icon3d icon3d--admin-nav" src="assets/icons/3d/megaphone.png" alt="" aria-hidden="true" /></span> Notifications</button>
          </nav>
          <div class="admin-sidebar-foot">
            <button type="button" class="admin-side-btn" data-action="admin-logout"><span><img class="icon3d icon3d--admin-side" src="assets/icons/3d/signout.png" alt="" aria-hidden="true" /></span> Sign out</button>
            <a href="/" class="admin-side-link" data-action="page" data-page="home" data-prevent-default="true"><span><img class="icon3d icon3d--admin-side" src="assets/icons/3d/globe.png" alt="" aria-hidden="true" /></span> View website</a>
          </div>
        </aside>

        <div class="admin-main">
          <header class="admin-topbar">
            <div class="admin-topbar-title">
              <h1 id="adminTitle">Overview</h1>
              <p id="adminSubtitle">Platform health, growth and revenue at a glance</p>
            </div>
            <div class="admin-top-actions">
              <div class="admin-bell-wrap">
                <button type="button" class="admin-icon-btn" id="adminNotifBtn" data-action="admin-toggle-notifications" aria-label="Admin notifications" aria-expanded="false">
                  <span aria-hidden="true"><img class="icon3d icon3d--admin-icon" src="assets/icons/3d/bell.png" alt="" aria-hidden="true" /></span>
                  <span class="notif-badge" id="adminNotifBadge" hidden>0</span>
                </button>
                <div class="notif-panel admin-notif-panel" id="adminNotifPanel" hidden></div>
              </div>
              <button type="button" class="admin-icon-btn" data-action="admin-refresh" title="Refresh data" aria-label="Refresh data"><img class="icon3d icon3d--admin-icon" src="assets/icons/3d/setting.png" alt="" aria-hidden="true" /></button>
            </div>
          </header>
          <div id="adminContent" class="admin-content">
            <div class="admin-loading"><span class="admin-spinner"></span>Loading…</div>
          </div>
        </div>
      </div>

      <div class="admin-modal-overlay" id="adminModal" hidden>
        <div class="admin-modal" role="dialog" aria-modal="true" aria-label="Details" tabindex="-1">
          <button type="button" class="admin-modal-close" data-action="close-admin-modal" aria-label="Close"><img class="icon3d icon3d--close" src="assets/icons/3d/close.png" alt="" aria-hidden="true" /></button>
          <div id="adminModalBody"></div>
        </div>
      </div>
    </section>
  `;
  const main = document.querySelector("main");
  if (!main) return;
  main.insertAdjacentHTML("beforeend", html);
  const adminPage = document.getElementById("page-admin");
  associateFormLabels(adminPage);
  prepareFormValidation(adminPage);
}

/* Legacy entry point kept for compatibility with the original dashboard. */
async function renderAdminStats() {
  const panel = document.getElementById("adminPanel");
  if (panel && !panel.hidden) {
    adminLoadOverview();
  }
}

// ---------- Interview invite: WhatsApp / SMS / Email ----------
function getCandidateContact(candidateId) {
  if (!currentUser) return null;
  const fromPipe = ((currentUser.pipeline) || []).find(p => p.candidateId === candidateId);
  const fromMsg = ((currentUser.messages) || []).find(m => m.candidateId === candidateId);
  return fromPipe || fromMsg || null;
}

function digitsOnlyPhone(num) {
  return String(num || "").replace(/[^\d]/g, "");
}

function buildInterviewMessage(c, dateStr, timeStr, venue, note) {
  const employer = (currentUser && currentUser.name) || "Employer";
  const name = (c && c.candidateName) || "Candidate";
  const role = (c && c.jobTitle) || "the role";
  let msg = "Hello " + name + ",\n\n";
  msg += "You are invited for an interview regarding " + role + " with " + employer + ".\n\n";
  msg += "Date: " + dateStr + "\n";
  msg += "Time: " + timeStr + "\n";
  msg += "Venue: " + venue + "\n";
  if (note && String(note).trim()) msg += "\nNote: " + String(note).trim() + "\n";
  msg += "\nPlease confirm if you can attend.\n\nSent via Jobcityjob";
  return msg;
}

function refreshInvitePreview() {
  const id = document.getElementById("inviteCandidateId")?.value;
  const c = getCandidateContact(id);
  const date = document.getElementById("inviteDate")?.value || "[date]";
  const time = document.getElementById("inviteTime")?.value || "[time]";
  const venue = document.getElementById("inviteVenue")?.value || "[venue]";
  const note = document.getElementById("inviteNote")?.value || "";
  const preview = document.getElementById("invitePreview");
  if (preview) preview.value = buildInterviewMessage(c, date, time, venue, note);
}

function openInviteModal(candidateId, channel) {
  if (!currentUser || currentUser.type !== "employer") {
    toast("Employer login required", "error");
    return;
  }
  const c = getCandidateContact(candidateId);
  if (!c) {
    toast("Candidate contact not found. Confirm payment first.", "error");
    return;
  }

  let contactLabel = "";
  if (channel === "email") {
    if (!c.email) {
      toast("No email on file for this candidate", "error");
      return;
    }
    contactLabel = c.email;
  } else if (channel === "whatsapp") {
    contactLabel = c.whatsapp || c.phone;
    if (!contactLabel) {
      if (c.email) {
        toast("No WhatsApp number — use Email instead", "error");
        channel = "email";
        contactLabel = c.email;
      } else {
        toast("No WhatsApp/phone number on file", "error");
        return;
      }
    }
  } else {
    contactLabel = c.phone || c.whatsapp;
    if (!contactLabel) {
      if (c.email) {
        toast("No phone number — use Email instead", "error");
        channel = "email";
        contactLabel = c.email;
      } else {
        toast("No phone number on file", "error");
        return;
      }
    }
  }

  document.getElementById("inviteCandidateId").value = candidateId;
  document.getElementById("inviteChannel").value = channel;
  document.getElementById("inviteCandidateLabel").textContent =
    (c.candidateName || "Candidate") + " · " + contactLabel + " · via " + channel.toUpperCase();

  const labels = {
    whatsapp: "Open WhatsApp & Send",
    sms: "Open SMS & Send",
    email: "Open Email & Send"
  };
  document.getElementById("inviteSendBtn").textContent = labels[channel] || "Send invitation";

  const d = new Date();
  d.setDate(d.getDate() + 1);
  document.getElementById("inviteDate").value = d.toISOString().slice(0, 10);
  document.getElementById("inviteTime").value = "10:00";
  document.getElementById("inviteVenue").value = "";
  document.getElementById("inviteNote").value = "";
  refreshInvitePreview();
  openModal("inviteModal", "#inviteDate");
}

async function recordInviteOnPipeline(candidateId, channel, dateStr, timeStr, venue) {
  try {
    const current = (currentUser.pipeline) || [];
    const item = current.find(p => p.candidateId === candidateId);
    if (item) {
      item.notes = (item.notes ? item.notes + " | " : "") +
        "Invite via " + channel + " on " + dateStr + " " + timeStr + " @ " + venue;
      if (!item.history) item.history = [];
      item.history.push({ stage: item.stage, event: "invite_" + channel, at: new Date().toISOString() });
      if (item.stage === "new" || item.stage === "screening") {
        item.stage = "interview";
        item.history.push({ stage: "interview", at: new Date().toISOString() });
      }
      currentUser.pipeline = current;
      if (apiReady()) {
        await JCDB.updateUserProfile(currentUser.id, { pipeline: current });
      }
    }
  } catch (_) {
    // Pipeline bookkeeping must never block sending the invitation.
  }
}

async function sendInterviewInvite(e) {
  e.preventDefault();
  const candidateId = document.getElementById("inviteCandidateId").value;
  let channel = document.getElementById("inviteChannel").value;
  const c = getCandidateContact(candidateId);
  if (!c) {
    toast("Candidate not found", "error");
    return;
  }
  const dateStr = document.getElementById("inviteDate").value;
  const timeStr = document.getElementById("inviteTime").value;
  const venue = document.getElementById("inviteVenue").value.trim();
  const note = document.getElementById("inviteNote").value;
  if (!dateStr || !timeStr || !venue) {
    toast("Date, time and venue are required", "error");
    return;
  }
  const msg = buildInterviewMessage(c, dateStr, timeStr, venue, note);
  const waNum = digitsOnlyPhone(c.whatsapp || c.phone);
  const smsNum = digitsOnlyPhone(c.phone || c.whatsapp);

  function finish(channelUsed) {
    recordInviteOnPipeline(candidateId, channelUsed, dateStr, timeStr, venue);
    closeModal("inviteModal");
    if (typeof renderAtsPipeline === "function") renderAtsPipeline();
    if (typeof renderEmployerDash === "function") renderEmployerDash();
  }

  function openEmailFallback(reason) {
    const email = (c.email || "").trim();
    if (!email || email.indexOf("@") < 0) {
      toast((reason ? reason + " " : "") + "No valid email for fallback.", "error");
      return false;
    }
    const subject = "Interview invitation – " + (c.jobTitle || "position") + " – Jobcityjob";
    const url = "mailto:" + encodeURIComponent(email)
      + "?subject=" + encodeURIComponent(subject)
      + "&body=" + encodeURIComponent(msg);
    window.location.href = url;
    if (typeof JCDB !== "undefined" && apiReady()) {
      JCDB.recordEmailEvent({
        status: "queued_client",
        email: email,
        reason: "Opened mail client (mailto). Delivery not tracked until SMTP webhooks are connected.",
        candidate_id: candidateId,
        employer_id: currentUser && currentUser.id
      }).catch(() => {});
    }
    toast((reason ? reason + " " : "") + "Email app opened. Review and press Send.", "success");
    finish("email");
    return true;
  }

  if (channel === "email") {
    if (!openEmailFallback("")) return;
    return;
  }

  if (channel === "whatsapp") {
    if (!waNum) {
      if (openEmailFallback("WhatsApp unavailable.")) return;
      toast("WhatsApp number missing", "error");
      return;
    }
    window.open("https://wa.me/" + waNum + "?text=" + encodeURIComponent(msg), "_blank", "noopener,noreferrer");
    toast("WhatsApp opened with interview invitation. Tap Send in WhatsApp.", "success");
    finish("whatsapp");
    return;
  }

  if (!smsNum) {
    if (openEmailFallback("SMS unavailable.")) return;
    toast("Phone number missing for SMS", "error");
    return;
  }
  window.location.href = "sms:" + smsNum + "?body=" + encodeURIComponent(msg);
  toast("SMS app opened with interview invitation. Tap Send.", "success");
  finish("sms");
}

// ---------- Community blog (positive experiences) ----------
async function getBlogPosts() {
  if (apiReady()) {
    try { return await JCDB.listBlog(); } catch (_) {}
  }
  return [];
}

async function submitBlogPost(e) {
  e.preventDefault();
  const name = document.getElementById("blogAuthor").value.trim();
  const role = document.getElementById("blogRole").value;
  const title = document.getElementById("blogTitle").value.trim();
  const body = document.getElementById("blogBody").value.trim();
  if (!name || !title || !body) {
    toast("Please fill name, title and your experience", "error");
    return;
  }
  try {
    await JCDB.saveBlog({
      id: "post_" + Date.now(),
      author: name,
      role,
      title,
      body,
      likes: 0
    });
    e.target.reset();
    toast("Thank you! Your experience was published.", "success");
    renderBlog();
  } catch (err) {
    toast("Could not publish: " + ((err && err.message) || err), "error");
  }
}

async function likeBlogPost(id) {
  if (!apiReady()) return;
  try {
    // The API increments the counter server-side and returns the new total.
    await JCDB.likeBlog(id);
    renderBlog();
  } catch (_) {}
}

async function renderBlog() {
  const list = document.getElementById("blogList");
  if (!list) return;
  const posts = await getBlogPosts();
  if (!posts.length) {
    list.innerHTML = "<p class='empty'>No stories yet. Be the first to share a positive experience with Jobcityjob.</p>";
    return;
  }
  list.innerHTML = posts.map(p => `
    <article class="blog-card">
      <h3>${escapeHtml(p.title)}</h3>
      <div class="blog-meta">${escapeHtml(p.author)} · ${escapeHtml(p.role || "")} · ${new Date(p.created_at).toLocaleDateString()}</div>
      <p>${escapeHtml(p.body)}</p>
      <button type="button" class="btn btn-sm btn-ghost" data-action="like-blog" data-id="${escapeHtml(p.id)}">${icon3d("thumb-up", "icon3d--thumb")} ${p.likes || 0}</button>
    </article>
  `).join("");
}

// ---------- Ratings & recommendations ----------
async function getRatings() {
  if (apiReady()) {
    try { return await JCDB.listRatings(); } catch (_) {}
  }
  return [];
}

async function submitRating(e) {
  e.preventDefault();
  const name = document.getElementById("rateName").value.trim();
  const role = document.getElementById("rateRole").value;
  const stars = Number(document.getElementById("rateStars").value);
  const feel = document.getElementById("rateFeel").value;
  const recommend = document.getElementById("rateRecommend").value;
  const comment = document.getElementById("rateComment").value.trim();
  if (!name || !stars || !recommend) {
    toast("Name, star rating and recommendation are required", "error");
    return;
  }
  try {
    await JCDB.saveRating({
      id: "rate_" + Date.now(),
      name, role, stars, feel, recommend, comment
    });
    e.target.reset();
    toast("Thank you for rating Jobcityjob!", "success");
    renderRatings();
  } catch (err) {
    toast("Could not submit rating: " + ((err && err.message) || err), "error");
  }
}

async function renderRatings() {
  const summary = document.getElementById("ratingSummary");
  const list = document.getElementById("ratingsList");
  if (!list) return;
  const all = await getRatings();
  if (summary) {
    if (!all.length) {
      summary.innerHTML = "<p class='note'>No ratings yet. Share how you feel about Jobcityjob.</p>";
    } else {
      const avg = all.reduce((s, r) => s + (r.stars || 0), 0) / all.length;
      const recYes = all.filter(r => r.recommend === "yes").length;
      const pct = Math.round((recYes / all.length) * 100);
      summary.innerHTML = `
        <div class="rating-summary-grid">
          <div><div class="stat-num">${avg.toFixed(1)}${icon3d("star", "icon3d--rating")}</div><div class="stat-label">Average rating</div></div>
          <div><div class="stat-num">${all.length}</div><div class="stat-label">Reviews</div></div>
          <div><div class="stat-num">${pct}%</div><div class="stat-label">Would recommend</div></div>
        </div>`;
    }
  }
  if (!all.length) {
    list.innerHTML = "";
    return;
  }
  list.innerHTML = all.map(r => `
    <div class="rating-card">
      <div class="rating-stars">${Array.from({ length: 5 }, (_, i) => icon3d("star", "icon3d--star" + (i < r.stars ? "" : " icon3d--star-empty"))).join("")}</div>
      <strong>${escapeHtml(r.name)}</strong> <span class="blog-meta">· ${escapeHtml(r.role || "")}</span>
      <p class="meta">Feels: ${escapeHtml(r.feel || "—")} · Recommends: <strong>${r.recommend === "yes" ? "Yes" : "No"}</strong></p>
      ${r.comment ? `<p>${escapeHtml(r.comment)}</p>` : ""}
      <div class="blog-meta">${new Date(r.created_at).toLocaleDateString()}</div>
    </div>
  `).join("");
}

// ---------- Toast ----------
function toast(msg, type = "") {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.className = "toast show " + type;
  setTimeout(() => el.classList.remove("show"), 4200);
}
