<div align="center">

<img src="https://raw.githubusercontent.com/xCube007/agy-ssh/main/assets/banner.png" alt="agy-ssh — Antigravity SSH Manager Plugin" width="100%" />

# agy-ssh

**Manage SSH servers, full-screen interactive PTY terminals, and guarded AI operations inside Antigravity**

English · [简体中文](./README.md)

[Features](#features) · [Interface](#interface) · [Installation](#installation) · [Security](#security) · [AI Tools](#ai-tools) · [FAQ](#faq)

[![License](https://img.shields.io/badge/license-MIT-2563eb)](#license)
[![npm](https://img.shields.io/badge/npm%20package-v0.2.1-22c55e)](https://www.npmjs.com/package/agy-ssh)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933)](./package.json)
[![Antigravity](https://img.shields.io/badge/Antigravity-Plugin%20%2B%20Sidecar%20UI-0ea5e9)](./plugin.json)
[![MCP](https://img.shields.io/badge/MCP-SSH2%20%2B%20SFTP%20%2B%20PTY-6366f1)](#ai-tools)

</div>

---

`agy-ssh` is a self-contained Antigravity plugin for SSH server management and remote operations. Manage multiple servers in Antigravity's official Sidecar UI side pane, open a full-screen interactive `xterm.js` + `SSH2 PTY` terminal, and let AI run diagnostics, commands, and SFTP file transfers behind strict credential isolation and 3-tier safety guardrails.

## Features

| Area | Highlights |
| :--- | :--- |
| **Visual Server Management** | Add, edit, delete, and test SSH servers with inline latency and OS info; supports password auth and private key paths (`~` expansion + optional passphrase); auto-fills alias from host until customized, icon-only eye toggles for secrets, tags, default directory, notes, per-server AI toggle, and safety mode. |
| **Full-Screen Interactive PTY Terminal** | Powered by `@xterm/xterm` + `@xterm/addon-fit` over a real `SSH2` PTY shell (`xterm-256color`) with full support for `vim`, `top`, `htop`, Tab completion, command history, `Ctrl+C`, dynamic resize, and session reattach (~64KB scrollback buffer). Send selected text or recent terminal output to AI for analysis in one click. |
| **Conversational AI Operations** | Ships with always-on `rules/AGENTS.md` and an on-demand `skills/ssh-ops` runbook so AI can list servers, test connectivity, execute commands, and browse/read/write/upload/download files over SFTP. When adding credentials, AI stages prefilled non-sensitive fields and surfaces a clickable `sidecar://` pill instead of asking for passwords in chat. |
| **Encrypted Credential Isolation** | Passwords and key passphrases are written exclusively through the local token-authenticated Sidecar panel and stored encrypted in `secrets.enc.json` (AES-256-GCM with random 12-byte IVs). The 32-byte master key is protected with Windows DPAPI (`CurrentUser`) on Windows and `0600` file permissions on macOS/Linux. **AI models never see plaintext secrets.** |
| **3-Tier Safety Guardrails** | Independent per-server `permissive` / `standard` / `readonly` modes plus an `aiEnabled` switch, enforced with defense-in-depth across both a `PreToolUse` hook and the MCP server itself. |
| **Built-in English / Chinese UI** | Automatically detects locale (`en` / `zh`) with a one-click `中 / EN` toggle in the header, plus bilingual English/Chinese safety confirmation prompts. |
| **Activity Audit Log** | Records both AI and console operations in a 500-entry ring buffer, filterable by source (All / AI / Console) and server. |

## Interface

Built as an official **Sidecar UI** (local loopback HTTP + self-contained single-file bundle, with no remote sandbox or client debug-port requirements), `agy-ssh` automatically syncs with Antigravity's **Light / Dark themes** and host CSS tokens and includes a one-click **`中 / EN`** header switcher:

1. **Servers**: Search by alias, host, or tag; inspect auth type, safety badge, and AI toggle at a glance; launch the terminal, run inline connectivity tests, edit configs, or delete with in-app confirmation.
2. **Console**: Compact top toolbar (server selector, live connection indicator, reconnect/disconnect, clear, plus a conversation-gated **Send to AI** button) over a 100%-height xterm.js viewport with zero wasted padding. Supports `Ctrl+Shift+C` / `Ctrl+C` (when text is selected) to copy, `Ctrl+Shift+V` to paste, and raw `Ctrl+C` (`SIGINT`) when nothing is selected.
3. **Activity**: Reverse-chronological timeline of AI and console actions showing server alias, action summary, exit code, duration, and errors.

## Installation

### Prerequisites

- **Node.js ≥ 20** (Node 20 / 22 / 24 recommended)
- **Antigravity 2.0+**

### Option 1: Send to Agent for Automatic Installation (Recommended)

Send the prompt below to Antigravity or any agent that can run local commands:

> Please install or update the `agy-ssh` plugin: https://github.com/xCube007/agy-ssh . Read the README first, verify local Node.js (≥ 20), and prefer running `npx -y agy-ssh@latest` to deploy with the built-in installer (if npm fails, clone the repo and run `npm install && npm run build && npm run install:plugin`). Preserve all other plugins, account settings, and my existing `plugin_data/agy-ssh` server configs and encrypted credentials, and do not force-quit the running client. Afterward, verify the installed version and files, then remind me to refresh the `agy-ssh_ssh` MCP server (or reopen Antigravity to activate the Sidecar UI) and how to open it.

### Option 2: Manual CLI Install (via npm)

```bash
npx agy-ssh@latest
```

Re-run `npx agy-ssh@latest` anytime to update (or send the prompt above again). To uninstall the plugin (your saved servers and encrypted credentials in `PLUGIN_DATA` are preserved):

```bash
npx agy-ssh uninstall
```

### Option 3: Install from Source

```bash
git clone https://github.com/xCube007/agy-ssh.git
cd agy-ssh
npm install
npm run build
npm run install:plugin
```

The installer deploys the plugin manifest, rules, skill, assets, compiled bundles (`dist/`), and minimal runtime dependencies (`ssh2` dependency closure) into (pass `--dest <dir>` to override):

- **Windows**: `%USERPROFILE%\.gemini\config\plugins\agy-ssh`
- **macOS / Linux**: `~/.gemini/config/plugins/agy-ssh`

After installing, refresh MCP servers in Antigravity (and confirm **SSH Manager** is enabled on the Customizations page) and open it via:

- The side pane `+` menu → **SSH Manager** (Sidecar UI)
- Clicking the `[SSH Manager](sidecar://agy-ssh/ssh-manager/)` pill in chat, or prompting: *"Open SSH Manager and help me add a new server"*

## Security

### 1. Credential Isolation & Encryption

Plugin state is stored inside Antigravity's `${PLUGIN_DATA}` directory with strict separation between metadata and secrets:

- `servers.json`: Stores only non-sensitive metadata (alias, host, port, username, auth type, private key path, tags, permission mode, AI toggle). **Never stores passwords or passphrases.**
- `secrets.enc.json`: Encrypts passwords and passphrases using **AES-256-GCM** with a unique random 12-byte IV and auth tag on every write.
- `.master.key`: 32-byte master key protected via `.NET ProtectedData` (Windows DPAPI `CurrentUser`) on Windows, or `0600` file permissions on macOS/Linux, cached in memory inside the MCP server process.
- Leaving secret fields blank when editing an existing server preserves the stored ciphertext; only UI-only `visibility: ["app"]` tools can write secrets.

### 2. Three-Tier Permission Modes & Defense-in-Depth

Every server has its own safety policy enforced by both the `PreToolUse` safety guard (`dist/hooks/safety-guard.js`) and server-side checks inside the MCP server:

| Mode | Behavior |
| :--- | :--- |
| **`permissive`** | Allows AI commands and SFTP writes/uploads directly without confirmation prompts. |
| **`standard` *(default)*** | Allows routine diagnostics and normal directory writes; triggers native confirmation (`force_ask`) on high-risk commands (`rm -rf`, `reboot`/`shutdown`/`poweroff`, `mkfs`/`dd if=`, `chmod -R 777`, `chown -R /...`, `systemctl stop/disable`, `DROP TABLE/DATABASE`, `curl ... \| sh`, etc.) and writes/uploads targeting sensitive system paths (`/etc/`, `/boot/`, `/usr/`, `/sbin/`, `/root/.ssh/`, etc.). |
| **`readonly`** | Hard-denies (`deny`) `ssh_write_file`, `ssh_upload_file`, and mutating or output-redirecting `ssh_exec` commands in both the hook and MCP server while allowing read-only inspection (`ls`, `cat`, `df`, `free`, `ps`, `systemctl status`, `journalctl`, `docker ps/logs`, etc.). |
| **`aiEnabled: false`** | Hard-denies all AI tool calls for that server while keeping manual interactive Console access available in the panel. |

## AI Tools

`agy-ssh` exposes 9 model-visible MCP tools (the Sidecar UI talks to its local backend over internal HTTP APIs, and 14 `app_*` tools marked `visibility: ["app"]` remain hidden from models):

| Tool | Description |
| :--- | :--- |
| `open_ssh_panel` | Opens the SSH Manager UI (`servers` / `console` / `activity`), optionally targeting `serverAlias` or non-sensitive `prefill` fields |
| `ssh_list_servers` | Lists configured servers, aliases, tags, permission modes, and AI-enabled status |
| `ssh_test_connection` | Tests SSH connectivity and returns latency and basic OS details |
| `ssh_exec` | Executes a remote command with optional `cwd`, timeout, and 256KB per-stream truncation guard |
| `ssh_list_dir` | Lists a remote directory via SFTP (type, size, permissions, mtime) |
| `ssh_read_file` | Reads a remote text file via SFTP (1MB max guard) |
| `ssh_write_file` | Writes a remote text file via SFTP (optional `.bak` backup, policy guarded) |
| `ssh_upload_file` | Uploads a local file to a remote server via SFTP (policy guarded) |
| `ssh_download_file` | Downloads a remote file to a local path via SFTP |

### Example Prompts

- *"List my configured SSH servers and check their connectivity."*
- *"Open SSH Manager and prefill a new server `staging` at `10.0.0.12` for user `ubuntu`."*
- *"Check disk space, memory, and the last 50 nginx error log lines on `prod-web`."*
- *"Upload `./deploy/nginx.conf` to `/tmp/nginx.conf` on `staging`."*

## Development & Testing

```bash
# Typecheck server, hooks, and UI
npm run typecheck

# Run Vitest unit tests + real localhost SSH2/SFTP/PTY integration tests
npm test

# Build all bundles (dist/server/index.js, dist/sidecar/index.js, dist/hooks/safety-guard.js, dist/ui/app.html)
npm run build

# Install into local Antigravity plugins directory
npm run install:plugin
```

For fast UI iteration, set `AGY_SSH_APP_HTML` to point at a local HTML bundle path so reopening the panel picks up changes immediately.

## FAQ

<details>
<summary><strong>Q: Why is the "Send to AI" button hidden when no conversation is active?</strong></summary>

**Send to AI** uses Antigravity's Sidecar SDK (`window.sidecar.agent.sendMessage`) to send selected text or recent terminal output to the current thread. When the panel is opened without an associated conversation (`window.sidecar.conversationId` is unavailable), the UI hides this button automatically. Open **SSH Manager** in a conversation side pane (`aux_pane`) to use it.

</details>

<details>
<summary><strong>Q: Changes didn't take effect immediately after rebuilding and reinstalling?</strong></summary>

An already-running MCP server process keeps its previous bundle in memory. After running `npm run build && npm run install:plugin`, refresh `agy-ssh_ssh` from Antigravity's **MCP Servers** settings and reopen the panel.

</details>

<details>
<summary><strong>Q: Does switching tabs keep my interactive PTY terminal session alive?</strong></summary>

Yes. As long as the MCP server is running, active PTY sessions stay open with a ~64KB scrollback buffer and automatically reattach when you return. Click **Reconnect** in the toolbar to force a fresh shell.

</details>

<details>
<summary><strong>Q: Are <code>~</code> key paths and encrypted private key passphrases supported?</strong></summary>

Yes. Private key paths expand `~` automatically (e.g., `~/.ssh/id_ed25519`), and optional passphrases are stored encrypted with AES-256-GCM inside `${PLUGIN_DATA}/secrets.enc.json` without ever being exposed to AI models.

</details>

## License

Licensed under the [MIT License](./LICENSE).
