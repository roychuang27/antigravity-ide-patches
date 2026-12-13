# Antigravity IDE Patches

Native, reversible patches for `/opt/antigravity-ide/resources/app/` (`extensions/agy/` + `out/vs/workbench/workbench.desktop.main.js` with automatic `product.json` SHA-256 checksum update) that transform Antigravity IDE's built-in agent sidebar into a **frameless, multi-tab JupyterLab-style workspace** while keeping VS Code's Secondary Side Bar working cleanly for other plugins.

## Features

- **Native Multi-Tab Conversations & Strict 1:1 Session Binding**:
  - Wraps `extensions/agy/dist/extension.js` (backing up the original to `dist/extension.orig.js`) to run each conversation in its own `WebviewPanel` editor tab using Google's native `WebviewRenderer` and `bridge.js` (native file/line-range chips, inline diffs preserved across multi-tab opens, file drag-and-drop onto tabs, auth, theme sync, live status icons `⚠` / `✦` / `✓`, and accurate per-tab native Antigravity notifications).
  - Enforces a strict 1:1 tab ↔ session link: untitled tabs immediately bind when `/c/<id>` is created, cross-session and root `/` navigation never hijacks an existing tab, calling a closed session reopens it in its own tab, and backend crash auto-recovery reloads all open tabs onto the new server port while keeping Settings and Artifact custom editors 100% native.
- **Startup & Runtime Restoration**:
  - Disables automatic agent/sidepanel launch on fresh startup (`antigravity.openOnStartup: false`) and removes workbench's hardcoded forced Secondary Side Bar open on startup (clearing stale legacy `Vpe` state while preserving Secondary Side Bar restore for other plugins).
  - Embeds WebviewPanel serializer state synchronously in HTML (zero race / no blank or duplicate tabs), debounces shutdown state writes so IDE quit never wipes saved tabs, registers serializers before language server startup, and enables persistent terminal runtime revival (`terminal.integrated.persistentSessionReviveProcess: "onExitAndWindowClose"`).
- **Complete Legacy Side Panel Removal & Workbench Redirects**:
  - Patches `out/vs/workbench/workbench.desktop.main.js` (with `.orig` backup and automatic unpadded SHA-256 base64 checksum update in `product.json`) to remove `View: Toggle Agent`, the legacy `Agent` view/container, the titlebar `Toggle Agent` icon, and duplicate `weight:300` workbench handlers (`toggleChatFocus`, `startNewConversation`, `addContext`, `explainAndFixProblem`), while redirecting `antigravity.openAgent`, `antigravity.sendTerminalToSidePanel`, `antigravity.sendPromptToAgentPanel`, `AntigravityCascadeService`, and `MainThreadAntigravityExtensibility.$sendToAgentPanel` directly into conversation tabs.
  - Leaves generic VS Code `Secondary Side Bar` commands untouched so other extensions using the Secondary Side Bar continue to work normally.
  - Removes `antigravity.panel` and `antigravity-sidebar` from `extensions/agy/package.json`, hides superseded/internal Command Palette entries, and adds `onCommand:` activation events so cold-start shortcuts work immediately.
- **Frameless Edge-to-Edge UI (Chat + Aux Pane)**:
  - Pre-starts a lightweight loopback proxy (`AgyLocalProxy`) before rendering to inject live `--vscode-*` theme tokens, hide the redundant inner left sidebar and titlebar, flatten the dark rounded outer shell frame on both the chat pane and the Aux Pane (including its empty top strip), and disable the seasonal frost overlay.
- **Dedicated Floating Conversations Overlay (`Ctrl+K` / `Ctrl+Shift+A`)**:
  - Theme-matched modal rendered in the outer WebviewPanel shell with live full-text chat search (`apiImpl.searchConversations`), `Group By` (`None`/`Workspace`/`Date`), `Sort By` (`Last Updated`/`Title`), `Archived Only`, `Mark All Read`, inline `Rename` / `Pin` / `Archive` / `Delete`, `+ New` / `Plugins` / `Settings` buttons, keyboard navigation (`↑`/`↓`/`Enter`/`Esc`), and jump-to-tab or open-new-tab routing.
- **OpenCode / `agy-cli` Keyboard Flow & Top-Level Tab Switching**:
  - Inside chat tabs: auto-focuses permission/question cards (`1–9`, arrows, `Enter`, `Esc`), `Shift+Tab` mode/permissions selector, `Ctrl+X` leader chord HUD, `Escape` cancel/blur, `PageUp`/`PageDown`/`Home`/`End`, and `j`/`k`/`i` normal-mode navigation.
  - Top-level `Alt+1`–`9` tab switching intercepted across terminals (`commandsToSkipShell`), chat tabs, and code editors.
- **JupyterLab-Style Terminal Tabs**:
  - Sets `terminal.integrated.defaultLocation: "editor"` and binds `Ctrl+\`` (`antigravity.toggleTerminalTab`) and `Ctrl+Shift+\`` (`antigravity.newTerminalTab`) to open/toggle editor-tab shell terminals while closing the bottom panel.
- **Minimal, Deduplicated Controls**:
  - Chat Tab header: `Plugins`, `Toggle Aux Pane`, `Settings` + single VS Code `⋯` overflow menu.
  - Bottom Status Bar: `Chats` (Conversations Overlay) and `+ Chat` (New Conversation Tab).

## Files

- `patch.nu` — Idempotent Nushell patcher (`apply` / `restore`) with automatic `.orig` backups for `extensions/agy/package.json`, `extensions/agy/dist/extension.js`, `out/vs/workbench/workbench.desktop.main.js`, and `product.json` (plus automatic SHA-256 checksum update and strict anchor assertions).
- `wrapper.js` — Clean entrypoint installed to `extensions/agy/dist/extension.js`.
- `overlay.js` — Dedicated floating Conversations Overlay UI installed to `extensions/agy/dist/overlay.js`.
- `icons/` — Tab status SVG icons (`chat-idle.svg`, `chat-running.svg`, `chat-permission.svg`, `chat-done.svg`).

## Usage (Nushell)

### Apply patch
```nu
pkexec nu patch.nu apply
```
Then **fully quit and reopen Antigravity IDE** so Electron reloads the patched `workbench.desktop.main.js`, `product.json`, and built-in `package.json` manifest.

### Re-apply after an Antigravity IDE update
```nu
pkexec nu patch.nu apply
```

### Restore to stock
```nu
pkexec nu patch.nu restore
```

## Configuration (`settings.json`)

Add or adjust these settings in `~/.config/Antigravity IDE/User/settings.json` to customize the patch and ensure terminal tabs, runtime revival, and `Alt+1`–`9` work cleanly:

```json
{
  "antigravity.keybindingScheme": "agy",
  "antigravity.hideTopBar": true,
  "antigravity.disableSeasonalTheme": true,
  "antigravity.enableCliKeyboardFlow": true,
  "antigravity.openOnStartup": false,
  "antigravity.showStatusBarButtons": true,
  "antigravity.statusBarAlignment": "right",

  "terminal.integrated.defaultLocation": "editor",
  "terminal.integrated.enablePersistentSessions": true,
  "terminal.integrated.persistentSessionReviveProcess": "onExitAndWindowClose",
  "terminal.integrated.commandsToSkipShell": [
    "antigravity.toggleTerminalTab",
    "antigravity.newTerminalTab",
    "workbench.action.openEditorAtIndex1",
    "workbench.action.openEditorAtIndex2",
    "workbench.action.openEditorAtIndex3",
    "workbench.action.openEditorAtIndex4",
    "workbench.action.openEditorAtIndex5",
    "workbench.action.openEditorAtIndex6",
    "workbench.action.openEditorAtIndex7",
    "workbench.action.openEditorAtIndex8",
    "workbench.action.openEditorAtIndex9"
  ],
  "workbench.editor.autoLockGroups": {
    "terminalEditor": true
  }
}
```

| Setting | Default | Description |
|---|---|---|
| `antigravity.hideTopBar` | `true` | Hides the inner upper titlebar, left sidebar, and dark rounded outer frames on both chat and Aux panes. |
| `antigravity.disableSeasonalTheme` | `true` | Removes the seasonal holiday frost/snow overlay on the chat composer. |
| `antigravity.enableCliKeyboardFlow` | `true` | Enables OpenCode/`agy-cli`-style keyboard flow (`1–9`/arrows/Enter on cards, `Shift+Tab`, `Ctrl+X` HUD, `Esc`, `j`/`k`/`i`). |
| `antigravity.openOnStartup` | `false` | If `true`, opens the most recent conversation when starting with no previously open chat tabs. |
| `antigravity.showStatusBarButtons` | `true` | Shows `Chats` and `+ Chat` buttons in the bottom Status Bar. |
| `antigravity.statusBarAlignment` | `"right"` | Status Bar alignment (`"right"` or `"left"`). |
| `terminal.integrated.defaultLocation` | `"editor"` | Opens new integrated shell terminals as JupyterLab-style editor tabs instead of the bottom panel. |
| `terminal.integrated.persistentSessionReviveProcess` | `"onExitAndWindowClose"` | Revives open terminal shell runtimes across editor restarts. |

