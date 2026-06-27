/**
 * Z Context Switcher — v14 Security Patches
 * ==========================================
 * This file documents all Blue Team (ZCS-001 through ZCS-010) fixes.
 * Patches are applied inline in the respective source files.
 *
 * ZCS-001  content-main.js  — DOMPurify.sanitize() in extractNodeText() + Injector._writeEditable()
 * ZCS-002  service-worker.js — PBKDF2 password = chrome.runtime.id + 'zcs-v14', iterations=310000
 * ZCS-003  service-worker.js — sender origin validation in onMessage listener
 * ZCS-004  service-worker.js — SHA-256 integrity hash stored with summary; sentence dedup cap
 * ZCS-005  manifest.json    — 'tabs' permission removed
 * ZCS-006  service-worker.js — HMAC-SHA256 on pendingInjection payload; targetTabId check
 * ZCS-007  service-worker.js — 50KB per-summary cap; pre-write quota check
 * ZCS-008  service-worker.js — x-goog-api-key header replaces ?key= query param
 * ZCS-009  manifest.json    — connect-src added to extension_pages CSP
 * ZCS-010  manifest.json    — web_accessible_resources scoped to required files only
 */
