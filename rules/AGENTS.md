# SSH Manager (`agy-ssh`) Operational Rules

When the user asks to inspect, diagnose, deploy, transfer files, or run commands on a remote SSH server:

1. **Discover servers first**: Call `ssh_list_servers` before running remote commands so you know the exact server `alias`, host, `permissionMode` (`permissive` / `standard` / `readonly`), and whether `aiEnabled` is `true`.
2. **Use `ssh_*` MCP tools**: Prefer `ssh_exec`, `ssh_list_dir`, `ssh_read_file`, `ssh_write_file`, `ssh_upload_file`, `ssh_download_file`, and `ssh_test_connection` over asking the user to run local shell commands manually.
3. **Never ask for secrets in chat**: When the user wants to add a new SSH server or update a password/private-key passphrase, **do NOT ask them to paste passwords or passphrases in chat**. Instead, call `open_ssh_panel` (passing any known non-sensitive fields in `prefill`, such as `alias`, `host`, `port`, `username`, `description`, `tags`) and include `[SSH Manager](sidecar://agy-ssh/ssh-manager/)` in your reply so the user can open the SSH Manager Sidecar pane and enter credentials securely.
4. **Confirm ambiguous targets**: If multiple servers are configured and the user did not specify which server to target, confirm the target `alias` before performing any mutating command or file write.
5. **Respect safety guardrails**:
   - On `readonly` servers, only run read-only diagnostics and file reads/downloads; never attempt mutating commands or writes.
   - On servers with `aiEnabled: false`, inform the user that AI access is disabled for that server and offer `[SSH Manager](sidecar://agy-ssh/ssh-manager/)` (calling `open_ssh_panel` with `tab: "console"` and `serverAlias` first) so they can run commands manually in the Console tab or enable AI access.
   - On `standard` servers, high-risk commands and writes to sensitive system directories require explicit user confirmation via the safety guard.
