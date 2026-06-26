# Privacy Policy — Z Context Switcher

**Last updated: June 2025**
**Extension:** Z Context Switcher
**Developer:** Wali Ahmad Hotak

---

## What This Extension Does

Z Context Switcher is a Chrome extension that helps you manage context in long AI conversations. It reads conversation text from supported AI platforms (Claude, ChatGPT, Gemini, Perplexity), generates summaries, and lets you carry that context into new sessions.

---

## Data Collected and How It's Used

### Conversation Text
- **What:** The text content of messages in your active AI conversation tab.
- **Why:** To generate a summary that preserves context across sessions.
- **Where it goes:** Processed locally in your browser. Not sent to any server except optionally to the Gemini API (see below).
- **Stored:** Summaries are stored locally in `chrome.storage.local` on your device only. Up to 20 summaries are kept; older ones are automatically deleted.

### Gemini API Key (Optional)
- **What:** An API key you optionally provide to enable AI-powered summarization.
- **Why:** To send conversation content to Google's Gemini API for higher-quality summaries.
- **Storage:** Encrypted using AES-GCM via the browser's native `crypto.subtle` API before being written to `chrome.storage.local`. The key never leaves your device in plaintext.
- **If you don't set a Gemini API key:** The extension operates entirely offline using its built-in extractive summarization algorithm. No data leaves your device.

### Extension Settings
- **What:** Your preferences (warning threshold, summary style, enabled platforms, auto-inject toggle).
- **Where:** Stored locally in `chrome.storage.local`. Never transmitted anywhere.

---

## Data NOT Collected

Z Context Switcher does **not**:
- Collect personally identifiable information (name, email, location, etc.)
- Track browsing history across sites
- Transmit conversation content to any server controlled by the developer
- Use analytics, telemetry, or crash reporting services
- Share any data with third parties (other than Gemini API if you opt in)

---

## Third-Party Services

### Google Gemini API (Optional)
If you enable online summarization by entering a Gemini API key in Settings, conversation text is sent to Google's Gemini API for summarization. This is subject to [Google's Privacy Policy](https://policies.google.com/privacy) and [Gemini API Terms of Service](https://ai.google.dev/terms). You can disable this at any time by removing your API key or switching to Offline mode in Settings.

---

## Data Retention and Deletion

- All locally stored data (summaries, settings, API key) can be deleted at any time via the **Settings → Clear All Data** button.
- Uninstalling the extension removes all stored data automatically.

---

## Permissions Explained

| Permission | Why It's Needed |
|------------|----------------|
| `activeTab` | Read the conversation from the current AI platform tab |
| `storage` | Save summaries and settings locally on your device |
| `scripting` | Inject the context banner and modal UI into AI platform pages |
| `alarms` | Schedule background token usage checks |
| `tabs` | Open a new AI session tab when injecting context |

Host permissions for `claude.ai`, `chatgpt.com`, `chat.openai.com`, `gemini.google.com`, and `perplexity.ai` are required to run the content script on those pages. The extension does **not** run on any other websites.

---

## Contact

Questions or concerns: open an issue at [github.com/WaliAhmad-git/z-context-switcher](https://github.com/WaliAhmad-git/z-context-switcher)

---

*Z Context Switcher is open source. You can review all code at the GitHub repository above.*
