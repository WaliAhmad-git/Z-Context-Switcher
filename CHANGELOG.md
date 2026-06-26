# Changelog — Z Context Switcher

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

---

## [1.0.0] — 2025-06-25

### First public release

**Core Features**
- Context warning banner at 75% token capacity (dismissable) and 90% (non-dismissable)
- Offline extractive summarization — runs entirely in-browser, no API key required
- Online Gemini API summarization — optional, higher quality, requires a free Gemini API key
- Preview modal — review and edit the summary before injecting into a new session
- Auto-inject engine — opens a new tab on the same platform and pastes the summary
- Auto-inject mode — skip preview and inject automatically when context limit hits 100%

**Popup UI**
- Real-time token usage bar per platform
- Current platform detection display
- Summarize Now / Preview Summary / Inject to New Tab buttons
- Online/Offline mode toggle
- Summary history (last 20 summaries) with timestamps, platform, and compression ratio
- One-click copy to clipboard

**Settings Page**
- Gemini API key input (AES-GCM encrypted at rest)
- Warning threshold slider (50%–90%, default 75%)
- Per-platform enable/disable toggles
- Summary style selector: Brief / Detailed / Technical
- Auto-inject toggle
- Export summaries as `.md` or `.json`
- Clear all data button

**Platform Support**
- Claude (claude.ai)
- ChatGPT (chat.openai.com, chatgpt.com)
- Gemini (gemini.google.com)
- Perplexity (perplexity.ai, www.perplexity.ai, labs.perplexity.ai)

**Edge Cases**
- Empty conversations handled gracefully (no crash, clear message)
- Media/image-only conversations: summarization skipped with notice
- Short conversations (< 4 messages): proceeds with brief summary
- Code-heavy conversations: auto-upgrades to Technical summary style
- Multilingual conversations: language detection note added to summary header
- ChatGPT virtual scroll: scrolls to load all messages before extracting
- Gemini API rate limiting: friendly error message with time-until-retry

**Security**
- Gemini API key encrypted with `crypto.subtle` AES-GCM before storage
- Strict CSP: `script-src 'self'; object-src 'none'`
- No remote code execution
- No analytics or telemetry

**Build**
- esbuild production bundle (minified, tree-shaken)
- IIFE format for content scripts and popup pages
- ESM format for service worker
- Automated release ZIP script (`node scripts/zip.js`)

---

## [0.10.0] — 2025-06-20 (pre-release)
- M10: Multi-platform support finalized, edge case handling, DOM fingerprint detection, rate limiter

## [0.9.0] — 2025-06-15 (pre-release)
- M9: Settings page, API key encryption, summary export

## [0.8.0] — 2025-06-10 (pre-release)
- M8: Full popup UI with history and copy

## [0.7.0] — 2025-06-05 (pre-release)
- M7: Auto new tab + inject engine with retry logic

## [0.6.0] — 2025-05-30 (pre-release)
- M6: Preview before inject modal

## [0.5.0] — 2025-05-25 (pre-release)
- M5: Warning system with MutationObserver

## [0.4.0] — 2025-05-20 (pre-release)
- M4: Dual summarization engine (offline + Gemini)

## [0.3.0] — 2025-05-15 (pre-release)
- M3: Token counting engine

## [0.2.0] — 2025-05-10 (pre-release)
- M2: Conversation scraping engine

## [0.1.0] — 2025-05-05 (pre-release)
- M1: Extension scaffold, architecture, manifest
