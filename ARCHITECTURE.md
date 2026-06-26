# Z Context Switcher — Architecture

> Module 1 deliverable. Documents all architectural decisions before feature code is written.

---

## Extension Type

**Chrome Manifest V3** — required for all new Chrome extensions as of 2023. Key differences from MV2:
- Background pages replaced by **service workers** (ephemeral, not persistent)
- `chrome.scripting` replaces `chrome.tabs.executeScript`
- Remote code execution is blocked (no `eval`, no CDN JS at runtime)
- Stricter CSP by default

---

## Directory Structure

```
z-context-switcher/
│
├── manifest.json              # Extension entry point
│
├── background/
│   └── service-worker.js      # Central message router + tab state manager
│
├── content/
│   ├── content-main.js        # Content script entry (injected into AI pages)
│   └── content.css            # Shared CSS vars + scoped resets for injected UI
│
├── popup/
│   ├── popup.html             # Extension popup (320px)
│   ├── popup.js               # Popup controller
│   ├── popup.css              # Popup styles
│   ├── options.html           # Settings page (full tab)
│   ├── options.js             # Settings controller
│   └── options.css            # Settings styles
│
├── utils/
│   ├── constants.js           # Shared constants (messages, platforms, limits)
│   ├── helpers.js             # Pure utility functions
│   └── storage.js             # Chrome storage abstraction layer
│
└── assets/
    └── icons/                 # 16, 32, 48, 128px extension icons
```

Future modules will add:
```
content/
├── extractor.js      # M2 — Conversation scraping per platform
├── warning.js        # M5 — Warning banner + MutationObserver
├── warning.css
├── preview.js        # M6 — Preview + edit modal
├── preview.css
└── injector.js       # M7 — Auto inject engine

utils/
├── tokenCounter.js   # M3 — Offline token estimation
└── summarizer.js     # M4 — Offline + Gemini summarization
```

---

## Message Passing Architecture

All cross-context communication routes through the background service worker.

```
┌──────────────┐   chrome.runtime.sendMessage   ┌─────────────────────┐
│  Popup UI    │ ──────────────────────────────► │  Service Worker     │
│  (popup.js)  │ ◄────────────────── response ── │  (message router)   │
└──────────────┘                                 └────────┬────────────┘
                                                          │ chrome.tabs.sendMessage(tabId)
                                                          ▼
                                                 ┌─────────────────────┐
                                                 │  Content Script     │
                                                 │  (content-main.js)  │
                                                 └─────────────────────┘
```

### Message Types

| Direction              | Type                  | Payload                            |
|------------------------|-----------------------|------------------------------------|
| content → background   | `PLATFORM_DETECTED`   | `{ platform, url }`                |
| content → background   | `TOKEN_USAGE_UPDATED` | `{ used, limit, percentage, ... }` |
| content → background   | `WARNING_DISMISSED`   | `{}`                               |
| popup → background     | `GET_TAB_STATE`       | `{ tabId }`                        |
| popup → background     | `SUMMARIZE_REQUEST`   | `{ mode, tabId }`                  |
| popup → background     | `INJECT_REQUEST`      | `{ summary, platform }`            |
| background → content   | `DO_EXTRACT`          | `{}`                               |
| background → content   | `DO_INJECT`           | `{ summary }`                      |
| background → content   | `SHOW_PREVIEW`        | `{ summary }`                      |

All messages follow `{ type: string, payload: object }`.
All responses follow `{ success: boolean, [data]: any, [error]: string }`.

---

## Storage Schema

### `chrome.storage.local` (persistent, up to 5MB)

```js
{
  settings: {
    geminiApiKey:     string,   // encrypted in M9
    warningThreshold: number,   // 50–90, default 75
    summaryStyle:     string,   // 'brief' | 'detailed' | 'technical'
    autoInject:       boolean,
    enabledPlatforms: string[], // ['claude', 'chatgpt', ...]
  },

  summaryHistory: [
    {
      id:           string,
      createdAt:    number,    // Unix timestamp
      platform:     string,
      summary:      string,
      tokensBefore: number,
      tokensAfter:  number,
      style:        string,
    }
    // max 20 entries (MAX_HISTORY_ENTRIES)
  ]
}
```

### `chrome.storage.session` (cleared on browser restart)

```js
{
  pendingInjection: {
    summary:     string,
    platform:    string,
    targetTabId: number,
    createdAt:   number,
  }
}
```

---

## Platform Support

| Platform   | URL Match                              | Context Limit |
|------------|----------------------------------------|---------------|
| Claude     | `claude.ai/*`                          | ~200K tokens  |
| ChatGPT    | `chat.openai.com/*`, `chatgpt.com/*`   | ~128K tokens  |
| Gemini     | `gemini.google.com/*`                  | ~1M tokens    |
| Perplexity | `www.perplexity.ai/*`                  | ~128K tokens  |

Platform detection runs in content scripts via URL pattern matching (`PLATFORM_URL_PATTERNS` in `constants.js`).

---

## Security Decisions

| Decision | Rationale |
|----------|-----------|
| CSP: `script-src 'self'` | Blocks inline scripts and remote code — prevents XSS via injected AI responses |
| `web_accessible_resources` scoped per platform | Assets only accessible from supported AI domains |
| No `eval()` anywhere | Required by MV3 + our own security standard |
| API key encryption (M9) | `crypto.subtle` AES-GCM before `chrome.storage.local` write |
| Message origin validation (M12) | Background will validate `sender.origin` on all content messages |
| DOMPurify sanitization (M12) | All scraped conversation text sanitized before processing |

---

## Key Constraints

- **Service workers are ephemeral** — in-memory `tabState` Map resets if the service worker goes idle. Long-term state must live in `chrome.storage`. Tab state is low-value ephemeral data, so Map is acceptable.
- **No persistent background page** — popup cannot hold a long-lived WebSocket. All state pulled on demand via `GET_TAB_STATE`.
- **Content scripts can't import ES modules directly** — all content script files must either be bundled (M11 with esbuild) or use `importScripts`. For dev we use the `"type": "module"` workaround on background only.
- **5MB local storage limit** — summary history capped at 20 entries. Long summaries (~2KB each) stay well within limit.

---

## Build Plan (Module Order)

| Module | What gets added |
|--------|----------------|
| M1 ✓  | Scaffold, manifest, message architecture, constants, storage layer, popup shell |
| M2    | `extractor.js` — DOM scraping per platform |
| M3    | `tokenCounter.js` — offline estimation + platform limits |
| M4    | `summarizer.js` — extractive offline + Gemini API |
| M5    | `warning.js` — MutationObserver + injected banner UI |
| M6    | `preview.js` — modal UI for review + edit before inject |
| M7    | `injector.js` — auto new tab + inject with retry |
| M8    | Full popup UI with history, copy, toggle |
| M9    | `options.html` full settings + API key encryption |
| M10   | Cross-platform edge case handling |
| M11   | esbuild bundle + Chrome Web Store submission |
| M12   | Red team → security audit → blue team fixes |

---

*Z Context Switcher — Built by Wali Ahmad Hotak*
*github.com/WaliAhmad-git*
