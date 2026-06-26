/**
 * Z Context Switcher — esbuild Production Build Script (M11)
 *
 * Bundles all JS entry points into dist/ with:
 *   - ES2020 target (Chrome 88+ — covers all MV3-capable Chrome versions)
 *   - Tree shaking
 *   - Minification (production) or source maps (development)
 *   - Module format: IIFE for content scripts (no import() at runtime),
 *     ESM for service worker (Chrome supports ESM service workers natively)
 *
 * Usage:
 *   node build.js              → production build (minified, no source maps)
 *   node build.js --dev        → development build (source maps, no minify)
 *   node build.js --watch      → dev build + watch mode
 */

import esbuild from 'esbuild';
import fs       from 'fs';
import path     from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─── Args ──────────────────────────────────────────────────────────────────────

const args    = process.argv.slice(2);
const isDev   = args.includes('--dev') || args.includes('--watch');
const isWatch = args.includes('--watch');

// ─── Paths ────────────────────────────────────────────────────────────────────

const SRC  = __dirname;
const DIST = path.join(__dirname, 'dist');

// ─── Shared esbuild options ───────────────────────────────────────────────────

/** @type {import('esbuild').BuildOptions} */
const sharedOptions = {
  bundle:            true,
  target:            ['chrome88'],
  minify:            !isDev,
  sourcemap:         isDev ? 'inline' : false,
  legalComments:     'none',
  logLevel:          'info',
};

// ─── Entry points ─────────────────────────────────────────────────────────────

/**
 * Content scripts → IIFE format.
 * Chrome injects content scripts as classic scripts (no module support at
 * the top level), so we bundle each entry into a self-contained IIFE.
 * This also means we can remove `"type": "module"` from the manifest's
 * content_scripts entry in production.
 */
const contentEntries = {
  'content/content-main': path.join(SRC, 'content/content-main.js'),
};

/**
 * Service worker → ESM format.
 * Chrome supports ES module service workers when `"type": "module"` is
 * set in manifest.json background config. We keep ESM here so async
 * dynamic imports (if any) work correctly in the SW context.
 */
const serviceWorkerEntry = {
  'background/service-worker': path.join(SRC, 'background/service-worker.js'),
};

/**
 * Popup + options pages → IIFE.
 * These are loaded in extension pages (HTML), not as modules, so IIFE is safer.
 */
const popupEntries = {
  'popup/popup':   path.join(SRC, 'popup/popup.js'),
  'popup/options': path.join(SRC, 'popup/options.js'),
};

// ─── Build ────────────────────────────────────────────────────────────────────

async function build() {
  // Clean dist directory
  if (fs.existsSync(DIST)) {
    fs.rmSync(DIST, { recursive: true });
  }
  fs.mkdirSync(DIST, { recursive: true });

  console.log(`\n🔨 Z Context Switcher — ${isDev ? 'Development' : 'Production'} Build\n`);

  // ── Content scripts (IIFE) ─────────────────────────────────────────────────
  const contentCtx = await esbuild.context({
    ...sharedOptions,
    entryPoints: contentEntries,
    outdir:      DIST,
    format:      'iife',
    globalName:  'ZCS',
  });

  // ── Service worker (ESM) ───────────────────────────────────────────────────
  const swCtx = await esbuild.context({
    ...sharedOptions,
    entryPoints: serviceWorkerEntry,
    outdir:      DIST,
    format:      'esm',
  });

  // ── Popup + options (IIFE) ─────────────────────────────────────────────────
  const popupCtx = await esbuild.context({
    ...sharedOptions,
    entryPoints: popupEntries,
    outdir:      DIST,
    format:      'iife',
  });

  const contexts = [contentCtx, swCtx, popupCtx];

  if (isWatch) {
    await Promise.all(contexts.map(ctx => ctx.watch()));
    console.log('👁  Watching for changes...\n');
  } else {
    await Promise.all(contexts.map(ctx => ctx.rebuild()));
    await Promise.all(contexts.map(ctx => ctx.dispose()));

    // Copy static assets into dist
    _copyStaticAssets();

    // Write production manifest (removes "type": "module" from content_scripts)
    _writeProductionManifest();

    const distSize = _getDirSize(DIST);
    console.log(`\n✅ Build complete → dist/ (${_fmtBytes(distSize)})\n`);
  }
}

// ─── Static asset copy ────────────────────────────────────────────────────────

function _copyStaticAssets() {
  const staticFiles = [
    // HTML
    ['popup/popup.html',   'popup/popup.html'],
    ['popup/options.html', 'popup/options.html'],
    // CSS (not bundled by esbuild — kept as separate files)
    ['popup/popup.css',    'popup/popup.css'],
    ['popup/options.css',  'popup/options.css'],
    ['content/content.css','content/content.css'],
    ['content/warning.css','content/warning.css'],
    ['content/preview.css','content/preview.css'],
    // Icons
    ['assets/icons/icon-16.png',  'assets/icons/icon-16.png'],
    ['assets/icons/icon-32.png',  'assets/icons/icon-32.png'],
    ['assets/icons/icon-48.png',  'assets/icons/icon-48.png'],
    ['assets/icons/icon-128.png', 'assets/icons/icon-128.png'],
  ];

  for (const [src, dest] of staticFiles) {
    const srcPath  = path.join(SRC, src);
    const destPath = path.join(DIST, dest);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    if (fs.existsSync(srcPath)) {
      fs.copyFileSync(srcPath, destPath);
    } else {
      console.warn(`  ⚠ Missing static asset: ${src}`);
    }
  }

  // Update popup HTML script src to point to bundled file
  _patchHtmlScriptSrc(path.join(DIST, 'popup/popup.html'),   'popup.js');
  _patchHtmlScriptSrc(path.join(DIST, 'popup/options.html'), 'options.js');

  console.log('  📦 Static assets copied');
}

/**
 * Rewrite the <script src="..."> in popup HTML files to point to the
 * bundled JS file in the same directory (no module type needed for IIFE).
 *
 * @param {string} htmlPath
 * @param {string} bundledJsName
 */
function _patchHtmlScriptSrc(htmlPath, bundledJsName) {
  if (!fs.existsSync(htmlPath)) return;
  let html = fs.readFileSync(htmlPath, 'utf8');
  // Replace any <script ... src="*.js" ...> with the bundled file name
  // and remove type="module" since IIFE doesn't need it.
  html = html
    .replace(/<script([^>]*)\stype="module"([^>]*)>/gi, '<script$1$2>')
    .replace(/<script([^>]*)\ssrc="[^"]*\.js"([^>]*)>/gi,
             `<script$1 src="${bundledJsName}"$2>`);
  fs.writeFileSync(htmlPath, html);
}

// ─── Production manifest ──────────────────────────────────────────────────────

function _writeProductionManifest() {
  const src = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));

  // Production manifest differences:
  //  1. Remove "type": "module" from content_scripts (IIFE doesn't need it)
  //  2. Point CSS to dist paths (already relative, so no change needed)
  //  3. Version already bumped in M10/M11
  const prod = structuredClone(src);

  if (prod.content_scripts) {
    prod.content_scripts = prod.content_scripts.map(cs => {
      const { type: _removed, ...rest } = cs;  // drop "type": "module"
      return rest;
    });
  }

  fs.writeFileSync(
    path.join(DIST, 'manifest.json'),
    JSON.stringify(prod, null, 2)
  );
  console.log('  📋 Production manifest written');
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function _getDirSize(dirPath) {
  let size = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) size += _getDirSize(full);
    else size += fs.statSync(full).size;
  }
  return size;
}

function _fmtBytes(bytes) {
  if (bytes < 1024)       return `${bytes} B`;
  if (bytes < 1024 ** 2)  return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
}

// ─── Run ──────────────────────────────────────────────────────────────────────

build().catch(err => {
  console.error('Build failed:', err);
  process.exit(1);
});
