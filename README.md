# Continuity Debugger

A SillyTavern extension that acts as an inline continuity editor ("git diff for roleplay"). When a character develops a mistaken impression about their location, actions, gear, or names, you can ask what went wrong, inspect recent history (and optionally character cards), and apply targeted inline fixes without leaving your chat.

## Features

- **Wand Menu Trigger:** Opens a lightweight, draggable floating panel right inside your chat.
- **Root Cause Summary:** Briefly explains *where* the continuity drift started and *why*, before suggesting edits.
- **Inline Diffs:** Highlights offending text directly in the chat DOM with red strikethrough (`<del>`) and green replacement text (`<ins>`), paired with **Accept**, **Edit**, and **Ignore** controls.
- **Fuzzy Snippet Matching:** Handles minor punctuation or whitespace differences when locating the model's quoted snippet inside a message.
- **Character Card Auditing:** Optionally scans active character card(s)—including group chat members—for conflicting details.
- **Dry-Run / Highlight Only Mode:** Scrolls to and pulses offending passages in the chat without suggesting rewrites.
- **Scope Selector:** Choose how many recent messages to scan (`Last N messages`).
- **Clean Editor Prompt (Bypass RP Bias):** Uses `generateRaw()` with a clean analytical system prompt so the model responds objectively as an editor instead of staying in character.
- **Optional Alternate API Endpoint:** Route audits to a separate OpenAI-compatible endpoint (URL, optional API key, and model name) if you prefer not to use your active chat backend.
- **Group Chat Safe:** Uses `saveChatConditional()` so accepted edits persist safely in both single-character and group chats.

## Installation

### Via SillyTavern UI
1. Open SillyTavern and go to the **Extensions** tab.
2. Click **Install extension**.
3. Paste the repository URL:
   ```text
   [https://github.com/seriamyouna/continuity-debugger](https://github.com/seriamyouna/continuity-debugger)
   ```
4. Reload SillyTavern (`F5` or `Ctrl+Shift+R`).

### Manual Install
Clone this repo into your SillyTavern third-party extensions directory:
```bash
git clone [https://github.com/seriamyouna/continuity-debugger.git](https://github.com/seriamyouna/continuity-debugger.git) SillyTavern/public/scripts/extensions/third-party/continuity-debugger
```
Then reload SillyTavern.

## Usage

1. Open the **wand menu** (`#extensionsMenu`) inside any chat and click **Continuity Debugger**.
2. Enter your continuity question (e.g., *"Why does he say that they arrived at the cave. It's still a three day journey."*).
3. Adjust options as needed:
   - **Scan last N messages:** Limits how far back the extension inspects.
   - **Audit character card(s) for conflicts:** Includes active card fields in the analysis.
   - **Dry-run / Highlight only:** Pulses the relevant text in the chat instead of creating inline diffs.
   - **Use clean Editor prompt:** Bypasses your active RP system prompt to reduce in-character bias.
   - **Optional: Alternate API Endpoint:** Fill in an OpenAI-compatible `/v1/chat/completions` URL to offload audits to a different model/server.
4. Click **Run Audit**.
5. Review the **Root Cause** summary (and any **Card Conflicts**) in the panel, then use the inline **Accept**, **Edit**, or **Ignore** buttons on the highlighted messages.
6. Click **Clear Diffs** at any time to revert unaccepted inline highlights. Switching chats also clears pending diffs automatically.

## Troubleshooting

- **`Error: No message generated`:** Verify your active backend is responding normally. If your Text Completion template rejects raw prompts, try unchecking **Use clean Editor prompt** or check the browser console (`F12`) for backend details.
- **Snippet not highlighted:** If the model paraphrased a passage too heavily, use **Root Cause** to locate the message number or run a smaller message scope.

## File Structure

```text
continuity-debugger/
├── manifest.json   # Extension metadata
├── index.js        # Prompting, fuzzy matching, inline diff & save logic
├── panel.html      # Floating drawer UI
└── style.css       # Panel, diff, and highlight pulse styling
```

## License

MIT
