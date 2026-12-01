<?php
/**
 * Jobcityjob — compatibility wrapper for the database installer.
 *
 * The canonical installer is install.php in this folder. This wrapper only
 * delegates so older command lines keep working:
 *
 *     php backend/php/install/install-wrapper.php --help
 *     php backend/php/install/install-wrapper.php --yes
 *
 * Preferred commands:
 *     php backend/php/install/install.php --help
 *     php backend/php/install/install.php --yes
 *
 * No logic lives here; all safety checks remain in install.php.
 */

require_once __DIR__ . '/install.php';
