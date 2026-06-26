# Z Context Switcher

A Chrome extension that tracks your **Claude.ai token usage in real time** and lets you export your full conversation before the context window runs out.

---

## What it does

Claude.ai has a context window limit — once you hit it, the conversation stops. This extension sits in your browser toolbar and shows you exactly how many tokens you've used, using the same counter Claude itself displays. When you're getting close to the limit, it warns you. When you hit 100%, it prompts you to export the raw conversation so you don't lose anything.

**Key features:**

- **Accurate token counter** — reads the real token number directly from the Claude.ai page (matches what Tally and Claude's own footer show), not a rough estimate
- **Progress bar** — visual indicator that turns yellow at your warning threshold and red at 90%
- **Warning at 90%** — a subtle top banner tells you to export soon
- **Export at 100%** — a center card appears with one-click export buttons instead of a disruptive full-screen takeover
- **Export as `.md` or `.json`** — raw full conversation, no summarization, no AI processing
- **Configurable warning threshold** — set your own % (50–100) for when the first warning fires
- **Platform detection** — shows which AI platform the active tab is on

---

## Installation

This extension is not on the Chrome Web Store. Install it manually (developer mode):

1. Download or clone this repo
2. Open Chrome and go to `chrome://extensions`
3. Enable **Developer mode** (toggle in the top right)
4. Click **Load unpacked**
5. Select the folder containing `manifest.json`

The extension icon (⚡) will appear in your toolbar. Pin it for easy access.

---

## Usage

1. Open any conversation on [claude.ai](https://claude.ai)
2. Click the ⚡ icon in your toolbar
3. The popup shows your current token usage and a progress bar
4. When usage is high, use **Export .md** or **Export .json** to save the full conversation
5. Start a new Claude session and paste the exported file as context

### Settings (⚙ gear icon)

| Setting | Description |
|---|---|
| Warning threshold | % at which the yellow warning banner appears (default: 75) |
| Default export format | `.md` (readable) or `.json` (structured) |
| Enabled platforms | Toggle which sites the extension runs on |

---

## Export formats

**Markdown (`.md`)** — human-readable, good for pasting back into Claude or reading directly:
```
# Conversation Export
_Platform: Claude · Exported: 6/27/2026 · 22 messages_

---

**user**
your message here...

**assistant**
Claude's response here...
```

**JSON (`.json`)** — structured, good for programmatic use or archiving:
```json
{
  "exportedAt": "2026-06-27T...",
  "platform": "Claude",
  "messageCount": 22,
  "messages": [
    { "role": "user", "content": "..." },
    { "role": "assistant", "content": "..." }
  ]
}
```

---

## How the token count works

Claude shows a token counter in the conversation footer (e.g. `210,000 / 375,000 tokens`). This extension reads that number directly from the DOM — the same number you see on screen. It does not estimate from character counts.

If the page hasn't rendered the token counter yet (e.g. immediately after opening a tab), the popup shows `— / —` and retries automatically once the DOM updates.

---

## Project structure

```
├── manifest.json
├── background/
│   └── service-worker.js       # Tab state management, message routing
├── content/
│   ├── content-main.js         # Token reading, warning banners, export logic
│   ├── content.css             # Design tokens
│   ├── warning.css             # Warning banner + 100% card styles
│   └── preview.css             # Summary preview overlay styles
├── popup/
│   ├── popup.html              # Main popup UI
│   ├── popup.js                # Popup logic (token display, export, settings)
│   └── popup.css               # Popup styles
└── assets/
    └── icons/
```

---

## Tech stack

- **Manifest V3** Chrome Extension
- Vanilla JS — no frameworks, no build step
- CSS custom properties for theming
- `chrome.storage.local` for settings persistence
- Direct DOM reading for token accuracy

---

## Author

**Wali Ahmad Hotak**  
[GitHub](https://github.com/WaliAhmad-git) · [LinkedIn](https://www.linkedin.com/in/wali-ahmad-hotak-452663297/) · [Portfolio](https://personal-portfolio-mu-sand-80.vercel.app/projects)

---

## License

MIT
