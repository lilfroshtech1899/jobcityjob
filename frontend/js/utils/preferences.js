/* ========== Jobcityjob storage helpers ==========
 * Persistent business data now lives in MySQL via the PHP API (see js/services/database.js).
 * This module only handles lightweight, non-durable browser prefs
 * (language, currency) that are specific to the local visitor and need
 * not be synced across devices.
 */
const JOBCITYJOB_APP_VERSION = "2.0.0";

const PREFS_KEYS = {
  lang: "jobcityjob_lang",
  currency: "jobcityjob_currency"
};

function storeRead(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null || raw === "") return fallback;
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function storeWrite(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (_) {
    return false;
  }
}

const JobcityjobStore = {
  getPref(key, fallback) {
    return storeRead(PREFS_KEYS[key] || key, fallback);
  },
  setPref(key, value) {
    return storeWrite(PREFS_KEYS[key] || key, value);
  }
};
