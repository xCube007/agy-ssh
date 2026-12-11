---
name: ssh-ops
description: Safe remote SSH operations, server diagnostics, log inspection, configuration updates, and SFTP file transfer runbook using agy-ssh MCP tools. Use when troubleshooting remote Linux/Unix servers, deploying changes, inspecting services, or transferring files over SSH.
---

# SSH Operations Runbook (`ssh-ops`)

Use this runbook whenever operating on remote servers through the `agy-ssh` MCP tools.

## 1. Discovery & Connectivity Check

1. Call `ssh_list_servers` to see available servers, their aliases, tags, `permissionMode`, and `aiEnabled` flags.
2. If no servers exist yet (or the target server is missing), call `open_ssh_panel` with `tab: "servers"` and optional `prefill` (non-sensitive fields only: `alias`, `host`, `port`, `username`, `description`, `tags`), then surface `[SSH Manager](sidecar://agy-ssh/ssh-manager/)` so the user can open the Sidecar UI pane. Never ask the user for passwords or key passphrases in chat.
3. If connectivity is uncertain, run `ssh_test_connection` on the target server first.

## 2. Read-Only Diagnostics First

Before making any change on a server, gather state using read-only commands:

- **System health**: `uptime; df -h; free -h`
- **Processes & ports**: `ps aux --sort=-%cpu | head -n 20`, `ss -tulpn` (or `netstat -tulpn`)
- **Systemd services & logs**: `systemctl status <service> --no-pager`, `journalctl -u <service> -n 100 --no-pager`
- **Containers**: `docker ps -a`, `docker logs --tail 100 <container>`
- **Directory & config inspection**: Prefer `ssh_list_dir` and `ssh_read_file` for browsing files and reading configs cleanly without shell-quoting issues.

## 3. Safe File Edits & Transfers

- Prefer `ssh_read_file` + `ssh_write_file` over complex `sed`/`echo` shell one-liners when editing configuration files.
- When updating critical configs (e.g., nginx, systemd, application configs), enable backup (`createBackup: true` when supported) or copy the file to `<file>.bak` first, validate syntax (e.g., `nginx -t`), and only then reload the service.
- Use `ssh_upload_file` and `ssh_download_file` for binary artifacts, logs, archives, or large files between local workspace and remote server.

## 4. Respecting Server Permission Modes

| Mode | Behavior | Recommended Action |
| :--- | :--- | :--- |
| `permissive` | AI commands and SFTP writes allowed directly | Still prefer inspect-then-change best practices |
| `standard` | Routine ops allowed; destructive commands (`rm -rf`, `reboot`, `systemctl stop`, `mkfs`, etc.) and writes to `/etc/`, `/boot/`, `/usr/`, `/root/.ssh/` prompt for user confirmation | Explain the change clearly before triggering confirmation |
| `readonly` | Writes, uploads, and mutating shell commands are blocked by both Hook and MCP Server | Stick strictly to read-only diagnostics (`ls`, `cat`, `df`, `free`, `ps`, `journalctl`, `systemctl status`, `docker ps/logs`, `ssh_read_file`, `ssh_list_dir`, `ssh_download_file`) |
| `aiEnabled: false` | All AI tool calls are denied for that server | Tell the user AI access is turned off, call `open_ssh_panel` with `tab: "console"` and `serverAlias`, and include `[SSH Manager](sidecar://agy-ssh/ssh-manager/)` if they want to run commands manually |

## 5. Escalating to Interactive Console

If a task requires interactive troubleshooting or manual approval outside chat, call `open_ssh_panel` with `{ tab: "console", serverAlias: "<alias>" }` and include `[SSH Manager](sidecar://agy-ssh/ssh-manager/)` so the user can open the Console in the side pane and send output blocks back to the conversation.
