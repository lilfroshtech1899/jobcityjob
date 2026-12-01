/* ========== Jobcityjob runtime configuration ==========
 * GENERATED FILE — do not edit by hand.
 * Produced at build time from environment variables by
 * `node scripts/generate-runtime-config.js` (see vercel.json buildCommand).
 * Source path: frontend/js/config/runtime-config.js; deployed as js/config/runtime-config.js.
 *
 * Env vars read:
 *   JOBCITYJOB_API_URL           base URL of the PHP REST API
 *                                (defaults to "api/index.php")
 *   PAYSTACK_PUBLIC_KEY          Paystack Dashboard → Settings → API Keys → PUBLIC key
 *
 * Only the Paystack PUBLIC key ships to the browser — NEVER put your
 * PAYSTACK_SECRET_KEY or MySQL credentials in this file. Admin auth is
 * server-side (backend/php/api/endpoints/auth.php), so no admin secret belongs here.
 */
const JOBCITYJOB_API_URL = "api/index.php";
const JOBCITYJOB_PAYSTACK_PUBLIC_KEY = "pk_live_4d90b405c81b41d07190c89159c0a1daa5cf994f";

function apiReady() {
  return !!JOBCITYJOB_API_URL &&
    JOBCITYJOB_API_URL.indexOf("REPLACE") < 0 &&
    JOBCITYJOB_API_URL.indexOf("your_") < 0;
}

function paystackReady() {
  return !!window.PaystackPop &&
    typeof window.PaystackPop.setup === "function" &&
    JOBCITYJOB_PAYSTACK_PUBLIC_KEY &&
    JOBCITYJOB_PAYSTACK_PUBLIC_KEY.indexOf("REPLACE") < 0 &&
    JOBCITYJOB_PAYSTACK_PUBLIC_KEY.indexOf("your_") < 0;
}
