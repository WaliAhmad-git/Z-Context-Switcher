/**
 * Z Context Switcher — Release ZIP Script (M11)
 *
 * Creates a versioned .zip of the dist/ folder ready for Chrome Web Store
 * submission and GitHub releases.
 *
 * Output: releases/z-context-switcher-v{version}.zip
 *
 * Usage (after `node build.js`):
 *   node scripts/zip.js
 */

import fs       from 'fs';
import path     from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT      = path.join(__dirname, '..');
const DIST      = path.join(ROOT, 'dist');
const RELEASES  = path.join(ROOT, 'releases');

// Read version from manifest in dist (already written by build.js)
const manifest  = JSON.parse(fs.readFileSync(path.join(DIST, 'manifest.json'), 'utf8'));
const version   = manifest.version;
const zipName   = `z-context-switcher-v${version}.zip`;
const zipPath   = path.join(RELEASES, zipName);

if (!fs.existsSync(DIST)) {
  console.error('❌ dist/ not found — run `node build.js` first');
  process.exit(1);
}

fs.mkdirSync(RELEASES, { recursive: true });

// Remove old zip for this version if it exists
if (fs.existsSync(zipPath)) {
  fs.unlinkSync(zipPath);
}

try {
  execSync(`cd "${DIST}" && zip -r "${zipPath}" .`, { stdio: 'pipe' });
  const size = fs.statSync(zipPath).size;
  console.log(`\n📦 Release ZIP: releases/${zipName} (${(size / 1024).toFixed(1)} KB)`);
  console.log('\nUpload to Chrome Web Store:');
  console.log('  https://chrome.google.com/webstore/devconsole\n');
} catch (err) {
  console.error('❌ ZIP failed:', err.message);
  process.exit(1);
}
