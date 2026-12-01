# Jobcityjob — International Job Matching Platform

Jobcityjob is a static single-page front end backed by a **PHP REST API and MySQL/MariaDB database**. Employee profiles, employer accounts, payments, unlocks, notifications, blog posts, ratings and settings are stored in MySQL and reached through the stable web URL `/api/index.php`. The browser never talks to MySQL directly and never receives server secrets.

**Brand:** Jobcityjob  
**Base fee:** ₦100 (NGN) per job unlock — employer pays; employees register free  
**Front end source:** `frontend/` (built into `public/`)  
**Back end:** PHP 8+ with PDO MySQL, cURL, server-side PHP sessions  
**Payments:** Paystack server-side verification only

> The `database/legacy/supabase/` directory contains unused legacy files. Supabase is **not** part of this application: do not deploy it, do not connect to it, and do not add Supabase keys or scripts to the build.

---

## Folder structure

```text
Jobcity/
├─ backend/
│  └─ php/
│     ├─ api/
│     │  ├─ index.php          PHP front controller (web URL: /api/index.php)
│     │  ├─ endpoints/         Auth, users, employees, payments, content, admin, notifications
│     │  └─ lib/               DB, helpers, Paystack verification, upload helpers
│     ├─ config/
│     │  ├─ config.php         REAL secrets — gitignored, never public
│     │  └─ config.example.php Safe template to copy
│     └─ install/
│        ├─ install.php        CLI-only database installer
│        └─ install-wrapper.php Compatibility wrapper
├─ frontend/                   SOURCE front end (run the build before serving)
│  ├─ html/                    index.html, 404.html, desk/index.html
│  ├─ css/                     Styles
│  ├─ js/                      app.js, services, data, utils, generated config
│  ├─ assets/                  Icons, images/, fonts/
│  └─ public/                  robots.txt, sitemap.xml
├─ public/                     GENERATED deploy output — publish only this folder
├─ database/
│  ├─ schema.sql               Active MySQL schema
│  └─ legacy/supabase/         UNUSED legacy files — do not deploy
├─ docs/                       This documentation + optional server notes
├─ deployment/                 Deployment notes and Netlify redirect template
├─ scripts/                    Build, runtime config, lint, installer wrapper
├─ server/                     Optional Node helpers (webhooks, FX cron)
├─ .htaccess                   Apache hardening + /api and public/ routing
├─ vercel.json                 Vercel config (must remain at repo root)
├─ netlify.toml                Netlify config (must remain at repo root)
└─ package.json                Build/preview scripts
```

Source front-end files are **not** the deployed files. Run `node scripts/build.js` to flatten `frontend/` and `deployment/netlify/_redirects` into the browser-facing layout inside `public/`. The deployed paths remain `index.html`, `css/`, `js/`, `assets/`, `desk/`, `robots.txt`, `sitemap.xml` and `_redirects`, so the design and existing deployment URLs are unchanged.

---

## 1. Configure the PHP API

1. Copy `backend/php/config/config.example.php` to `backend/php/config/config.php`.
2. Fill in the real values:
   - `db`: MySQL host, database name, user and password. Use a dedicated least-privilege account, not `root`.
   - `app.allowed_origins`: exact front-end origins only, e.g. `['https://jobcityjob.app']`. Never use `*`.
   - `app.debug`: keep `false`.
   - `app.session_idle_timeout` / `app.session_absolute_timeout`: keep positive values.
   - `app.trust_proxy`: keep `false` unless the API is behind a known reverse proxy/CDN. If enabled, list the exact proxy `REMOTE_ADDR` values in `app.trusted_proxies`.
   - `payments.supported_currencies`: currently `['NGN']`.
   - `paystack.secret_key`: server-side secret only. Never put this in `public/` or JavaScript.
   - `admin.password_hash`: a `password_hash()` value generated locally, never plaintext.
3. Keep `backend/php/config/config.php`, `.env`, `server/.env`, `server/email-events.json`, `backend/php/api/uploads/` and all real keys out of Git and out of the static build. `.gitignore` already covers these paths.

Generate an admin hash locally:

```bash
php -r "echo password_hash('YOUR_STRONG_PASSWORD', PASSWORD_DEFAULT);"
```

Paste only the resulting hash into `backend/php/config/config.php`. Do not reuse the example value and do not deploy a predictable password.

---

## 2. Create or update the database

The installer is CLI-only and refuses to write without `--yes`:

```bash
php backend/php/install/install.php            # help only, no database access
php backend/php/install/install.php --yes      # create/verify schema (idempotent)
```

Short alternatives:

```bash
node scripts/install.js --yes
php backend/php/install/install-wrapper.php --yes
```

For an existing database, apply the current `database/schema.sql` so `jc_content_owners` exists. Legacy blog/rating rows without an owner record remain administrator-only until ownership is deliberately assigned.

---

## 3. Build and deploy the static front end

Set these build-time environment variables in your host (Vercel/Netlify) or shell:

```env
JOBCITYJOB_API_URL=https://api.yourdomain.com/api/index.php
PAYSTACK_PUBLIC_KEY=pk_live_...        # PUBLIC key only
```

Build:

```bash
node scripts/build.js
# or: npm run build
```

`scripts/generate-runtime-config.js` writes `frontend/js/config/runtime-config.js`; `scripts/build.js` copies it to `public/js/config/runtime-config.js` along with the rest of the SPA. Deploy **only the contents of `public/`** to Vercel, Netlify, or a static web root. `vercel.json` and `netlify.toml` set `outputDirectory`/`publish` to `public`.

Never publish the repository root on a static host: doing so would expose `backend/php/config/config.php`, `server/`, `scripts/` and legacy files.

Local PHP built-in server: PHP's development server does not read `.htaccess`, so use the included router from the project root:

```bash
php -S 127.0.0.1:8000 router.php
# or: npm run serve
```

`router.php` maps `/api/index.php` to `backend/php/api/index.php`, serves only the generated `public/` tree, denies private source folders, and provides the same SPA fallback as production. Without this router, `/api/index.php` returns 404 because there is no physical file at that old path.

Apache note: `.htaccess` maps the stable browser URL `/api/index.php` to `backend/php/api/index.php`, serves the generated `public/` assets when Apache uses the repository root as its docroot, and denies every other private tree. On Vercel/Netlify, the root config files stay in place because those platforms require them at the repository root; see `deployment/README.md`.

---

## 4. Authentication and sessions

- Registration and login are handled by `backend/php/api/endpoints/auth.php` using PHP sessions.
- New passwords must be at least **12 characters** and at most **4096 bytes**. Existing accounts are not forced to change their passwords.
- Passwords are stored only as `password_hash()` values. A successful sign-in may trigger `password_needs_rehash()` to upgrade the algorithm; it does not change password strength.
- Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` when the request is detected as HTTPS.
- Idle and absolute session timeouts are enforced.
- State-changing routes require `POST`, a valid same-site/allowed origin and a CSRF token. Method overrides are rejected.
- Admin access is at `/desk` (or `/#desk` on a plain static preview). The password is verified server-side against `admin.password_hash`; every admin endpoint checks the admin session.

---

## 5. Payments

Paystack inline checkout uses the **public** key from `frontend/js/config/runtime-config.js` (deployed as `public/js/config/runtime-config.js`). The **secret** key stays only in `backend/php/config/config.php`.

After checkout, the browser calls `payments.verify` with the server-generated reference. The PHP API verifies the transaction with Paystack, checks status, reference, currency and amount, then atomically marks the order confirmed and writes `jc_unlocks`. There is no client-side `confirmPayment`, `writeUnlock`, `manualConfirm` or admin-confirm route.

Do not change `payments.supported_currencies` or Paystack LIVE MODE settings without a separate reviewed change.

---

## 6. Optional Node helpers

`server/email-webhooks.js` can be mounted behind your own HTTPS API host. If exposed publicly, it fails closed unless the required configuration is present:

```env
RESEND_WEBHOOK_SECRET        # Resend/Svix signing secret
SENDGRID_WEBHOOK_PUBLIC_KEY  # SendGrid signed-event ECDSA public key (PEM)
JOBCITYJOB_API_SECRET        # protects /events, /suppressed and the generic test route
```

- Resend signatures are verified with Svix HMAC-SHA256 over the raw body.
- SendGrid signatures are verified with ECDSA over the raw body and timestamp.
- Amazon SES/SNS messages are verified against their signed AWS certificate URL.
- `/webhooks/email/events`, `/webhooks/email/suppressed` and `/webhooks/email` require `X-Jobcityjob-Key`.

See `docs/server-webhooks.md`. Do not run these helpers until the secrets are configured.

`server/exchange-rates-cron.js` optionally writes `fx-rates.json`; the browser falls back to public FX APIs if that file is unavailable.

---

## Production checklist

- [ ] HTTPS/HSTS enabled on both static host and PHP API host.
- [ ] `backend/php/config/config.php` protected, gitignored, and not in any public directory.
- [ ] Real `allowed_origins`; no wildcard; `trust_proxy` correctly configured.
- [ ] Dedicated least-privilege MySQL user.
- [ ] `database/schema.sql` applied, including `jc_content_owners`.
- [ ] Strong `admin.password_hash`; no plaintext admin password anywhere.
- [ ] Paystack secret server-side only; public key in generated runtime config only.
- [ ] Webhook secrets configured before exposing `server/email-webhooks.js`.
- [ ] Upload endpoints remain unregistered unless separately reviewed and enabled.
- [ ] Legacy `database/legacy/supabase/` files not deployed or referenced.
- [ ] Error logging reviewed; no raw exception messages returned to clients.

No deployment can be called “100% secure”; verify your own host, network and access controls before launch.

---

## Script load order

The built `public/index.html` loads:

```text
Paystack inline.js → data/reference-data.js → data/translations.js
→ config/runtime-config.js → services/database.js
→ utils/preferences.js → services/exchange-rates.js → app.js
```

---

## Standards

- Brand name: **Jobcityjob**
- Countries: ISO 3166-1 alpha-2 (`NG`, `US`, `GB`, …)
- Currencies: ISO 4217-style codes (`NGN`, `USD`, …)
- Phones: encourage E.164 (`+234…`) for WhatsApp/SMS
