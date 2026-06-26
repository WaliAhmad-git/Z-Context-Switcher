# Z Context Switcher — Module 11 Progress Log
**Publishing & Distribution**

---

## Status: ✅ Complete

---

## New Files (M11)

| File | Purpose |
|------|---------|
| `build.js` | esbuild production + dev build script (entry points, asset copy, manifest patch) |
| `scripts/zip.js` | Packages `dist/` into `releases/z-context-switcher-v{version}.zip` |
| `PRIVACY_POLICY.md` | Required for Chrome Web Store — covers all permissions and data handling |
| `CHANGELOG.md` | Full version history from M1 → v1.0.0 |
| `STORE_LISTING.md` | Chrome Web Store listing copy (name, description, tags, screenshot captions) |
| `.gitignore` | Excludes `node_modules/`, `dist/`, `releases/` |

---

## Modified Files (M11)

| File | Change |
|------|--------|
| `manifest.json` | Version bumped to `1.0.0` |
| `package.json` | Added `build`, `build:dev`, `build:watch`, `zip` scripts; version `1.0.0`; esbuild as devDep |
| `README.md` | Full production README with install, features, dev setup, build table |

---

## Build System

### Entry points → formats

| Source | Format | Why |
|--------|--------|-----|
| `content/content-main.js` | IIFE | Chrome injects content scripts as classic scripts — IIFE makes them self-contained |
| `background/service-worker.js` | ESM | Chrome MV3 supports ESM service workers natively |
| `popup/popup.js` | IIFE | Loaded by HTML page, not as module |
| `popup/options.js` | IIFE | Same as popup |

### Production build output (dist/)

```
dist/
├── manifest.json                 ← "type": "module" removed from content_scripts
├── content/
│   ├── content-main.js           ← 32 KB minified (was ~8 source files)
│   ├── content.css
│   ├── warning.css
│   └── preview.css
├── background/
│   └── service-worker.js         ← 20 KB minified
├── popup/
│   ├── popup.html                ← script src patched to bundled file
│   ├── popup.js                  ← 8.5 KB minified
│   ├── popup.css
│   ├── options.html
│   ├── options.js
│   └── options.css
└── assets/icons/
    ├── icon-16.png
    ├── icon-32.png
    ├── icon-48.png
    └── icon-128.png
```

### Release ZIP
`releases/z-context-switcher-v1.0.0.zip` — **39.7 KB** (Chrome Web Store accepts up to 10 MB)

---

## npm Scripts

| Command | What it does |
|---------|-------------|
| `npm run build` | Production build → `dist/` |
| `npm run build:dev` | Dev build with inline source maps → `dist/` |
| `npm run build:watch` | Dev build + file watcher |
| `npm run zip` | Production build → `dist/` + release zip → `releases/` |
| `npm test` | Jest + jsdom test suite |
| `npm run test:m10` | M10 platform + edge case tests only |

---

## Chrome Web Store Submission Checklist

- [x] `manifest.json` v1.0.0 with correct metadata and permissions
- [x] Icons: 16×16, 32×32, 48×48, 128×128 (terminal aesthetic)
- [x] Privacy policy written and committed (`PRIVACY_POLICY.md`)
- [x] Store listing copy written (`STORE_LISTING.md`)
- [x] Release ZIP generated (`releases/z-context-switcher-v1.0.0.zip`)
- [ ] Screenshots (5 recommended, 1280×800 or 640×400)
- [ ] Promo tile (440×280)
- [ ] Upload ZIP at chrome.google.com/webstore/devconsole ($5 one-time developer fee)
- [ ] Submit for review (typically 1–3 business days)

---

## Next: M12 — Security Audit (Red Team → Blue Team)
