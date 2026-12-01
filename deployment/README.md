# Deployment files

## What stays at the repository root

These files must remain at the repository root for their platforms to detect them:

| File | Why it stays at root |
|---|---|
| `vercel.json` | Vercel only reads its project config from the repository root. |
| `netlify.toml` | Netlify only reads its project config from the repository root. |
| `.htaccess` | Apache reads it from the web root. It now maps `/api/index.php` to `backend/php/api/index.php` and serves the generated `public/` tree. |

They are the active configs; there are no duplicate copies.

## What lives here

| File | Purpose |
|---|---|
| `netlify/_redirects` | Source redirect template. `scripts/build.js` copies it to `public/_redirects` so Netlify keeps the SPA fallback in the published output. |
| `router.php` | PHP built-in-server router for local development. It maps `/api/index.php` to `backend/php/api/index.php` and serves `public/` because the built-in server ignores `.htaccess`. Run `php -S 127.0.0.1:8000 router.php`. |

## Build contract

`node scripts/build.js` flattens source files into `public/` with the browser-facing paths unchanged:

```text
frontend/html/index.html      -> public/index.html
frontend/html/404.html        -> public/404.html
frontend/html/desk/index.html -> public/desk/index.html
frontend/public/*             -> public/*
deployment/netlify/_redirects -> public/_redirects
frontend/css                  -> public/css
frontend/js                   -> public/js
frontend/assets               -> public/assets
```

Vercel and Netlify publish only `public/`. Never publish the repository root, because `backend/php/config/config.php`, `server/`, `scripts/` and legacy files are private.
