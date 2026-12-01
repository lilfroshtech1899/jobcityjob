# Jobcityjob

Full setup, architecture, folder map, build and deployment instructions live in [`docs/README.md`](docs/README.md).

Quick start: `npm run build` → publish only `public/`; configure `backend/php/config/config.php` for the PHP/MySQL API.

Local test: `npm run serve` (or `php -S 127.0.0.1:8000 router.php`). The router maps `/api/index.php` to `backend/php/api/index.php`; PHP's built-in server does not read `.htaccess`.
