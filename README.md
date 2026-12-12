<div align="center">

<img src="https://raw.githubusercontent.com/xCube007/agy-ssh/main/assets/banner.png" alt="agy-ssh — Antigravity SSH Manager Plugin" width="100%" />

# agy-ssh

**在 Antigravity 内管理 SSH 服务器、全屏交互终端与 AI 安全运维**

简体中文 · [English](./README.en.md)

[功能](#功能) · [界面](#界面) · [安装](#安装) · [安全机制](#安全机制) · [AI 工具](#ai-工具) · [常见问题](#常见问题)

[![许可证](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-MIT-2563eb)](#许可证)
[![npm](https://img.shields.io/badge/npm%20package-v0.2.1-22c55e)](https://www.npmjs.com/package/agy-ssh)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933)](./package.json)
[![Antigravity](https://img.shields.io/badge/Antigravity-Plugin%20%2B%20Sidecar%20UI-0ea5e9)](./plugin.json)
[![MCP](https://img.shields.io/badge/MCP-SSH2%20%2B%20SFTP%20%2B%20PTY-6366f1)](#ai-工具)

</div>

---

`agy-ssh` 是一个纯 Antigravity 内部闭环的 SSH 管理与远程运维插件。无需离开对话窗口，即可在内置官方 Sidecar 侧边面板中管理多台 SSH 服务器、打开基于 `xterm.js` + `SSH2 PTY` 的全屏交互终端，并让 AI 在凭据完全隔离与三级安全护栏的保护下直接执行命令、读写与传输 SFTP 文件。

## 功能

| 模块 | 核心能力 |
| :--- | :--- |
| **可视化服务器管理** | 新增 / 编辑 / 删除 SSH 服务器、一键测试连通性并展示延迟与系统信息；支持密码认证与私钥路径（`~` 展开 + 可选口令）；填写主机地址时自动同步别名、密码与口令框配备纯图标显隐切换；支持标签、默认目录、备注、独立 AI 开关与权限模式配置。 |
| **全屏交互 PTY 终端** | 基于 `@xterm/xterm` + `@xterm/addon-fit` 与真实 SSH2 PTY 会话（`xterm-256color`），完整支持 `vim`、`top`、`htop`、Tab 补全、方向键历史、`Ctrl+C` 中断、窗口自适应缩放与断线重连/会话重附（保留最近 64KB 滚屏缓冲）。支持一键将选中文本或最近输出**直接发给 AI 分析**。 |
| **AI 对话直接运维** | 内置 `rules/AGENTS.md` 常驻规则与 `skills/ssh-ops` 运维指南，AI 可自动列出服务器、检测连通性、执行命令，以及通过 SFTP 浏览目录、读写文本文件、上传与下载本地/远程文件。需要录入凭据时自动预填非敏感字段并提供一键打开 Sidecar 面板的入口，绝不在聊天中索要密码。 |
| **凭据隔离与加密存储** | 密码与私钥口令仅通过本地 Sidecar 面板（Token 鉴权）写入并保存在加密文件 `secrets.enc.json`（AES-256-GCM 随机 IV），Windows 下主密钥受 DPAPI（`CurrentUser`）保护、macOS/Linux 使用 `0600` 权限落盘；**AI 模型永远无法读取任何明文凭据**。 |
| **三级安全护栏** | 每台服务器独立配置 `宽松 (permissive)` / `标准 (standard)` / `只读 (readonly)` 与 `AI 开关`，通过 **`PreToolUse` Hook + MCP 服务端硬校验**双重防线拦截高危命令与越权写入。 |
| **中英双语界面** | 自动检测语言环境并在英文与简体中文间切换，顶部导航栏提供一键 `中 / EN` 语言切换按钮；安全确认拦截提示原生采用中英双语展示。 |
| **操作审计时间线** | 自动记录所有 AI 与终端操作（环形保留最近 500 条），支持按来源（全部 / AI / 终端）与服务器筛选、刷新和清空。 |

## 界面

`agy-ssh` 以官方 **Sidecar UI**（本地回环 HTTP + 单文件自包含前端，不依赖远程沙箱或客户端调试端口）形态运行，自动跟随 Antigravity 宿主的 **Light / Dark 主题**与配色变量，支持顶部一键 **`中 / EN`** 切换：

1. **服务器（Servers）**：按名称、主机或标签检索服务器，直观查看认证方式、安全模式徽标和 AI 启用状态；支持一键切换 AI 开关、进入终端、测试连通性（行内展示耗时与 `uname` 信息）、编辑和二次确认删除。
2. **终端（Console）**：顶部精简工具栏（服务器切换、实时连接状态灯、重连/断开、清屏，以及在关联对话中自动显示的「发给 AI 分析」按钮），下方终端画布 100% 占满剩余空间，零多余留白；支持 `Ctrl+Shift+C` / 选中后 `Ctrl+C` 复制、`Ctrl+Shift+V` 粘贴，未选中文本时 `Ctrl+C` 原样发送 `SIGINT`。
3. **审计（Activity）**：按时间倒序呈现 AI 与手动终端执行记录，清晰展示服务器别名、操作类型、摘要、退出码、耗时及错误信息。

## 安装

### 前置要求

- **Node.js ≥ 20**（推荐 Node 20 / 22 / 24）
- **Antigravity 2.0+**

### 方式一：发给 Agent 自动安装（推荐）

将下面这段提示发给 Antigravity 或其他可执行本地命令的 Agent：

> 请帮我安装或更新 `agy-ssh` 插件：https://github.com/xCube007/agy-ssh 。先阅读 README，确认本机 Node.js（≥ 20）环境后，优先执行 `npx -y agy-ssh@latest` 使用项目安装器部署（若 npm 拉取失败则克隆仓库并运行 `npm install && npm run build && npm run install:plugin`）。安装时保留其他插件、账户配置以及我已有的 `plugin_data/agy-ssh` 服务器配置与加密凭据，不要强制退出当前客户端。完成后核对已安装版本号和产物文件，并提醒我刷新 `agy-ssh_ssh` MCP 服务（或重启 Antigravity 启用 Sidecar 面板）及打开方式。

### 方式二：手动命令安装（通过 npm）

```bash
npx agy-ssh@latest
```

升级到最新版本只需重新执行 `npx agy-ssh@latest`（或再次把上面提示发给 Agent）。如需卸载插件（不会删除你已保存的服务器与加密凭据）：

```bash
npx agy-ssh uninstall
```

### 方式三：从源码安装

```bash
git clone https://github.com/xCube007/agy-ssh.git
cd agy-ssh
npm install
npm run build
npm run install:plugin
```

安装程序会将插件清单、规则、Skill、图标、编译产物（`dist/`）及最小运行时依赖（`ssh2` 依赖闭包）自动部署到（支持 `--dest <目录>` 自定义路径）：

- **Windows**：`%USERPROFILE%\.gemini\config\plugins\agy-ssh`
- **macOS / Linux**：`~/.gemini/config/plugins/agy-ssh`

安装完成后，在 Antigravity 中刷新 MCP Servers（并确认 **SSH Manager** 已启用），即可通过以下方式打开：

- 点击侧边栏 `+` 菜单中的 **SSH Manager**（Sidecar UI）
- 在对话中让 AI 生成并点击 `[SSH Manager](sidecar://agy-ssh/ssh-manager/)` 快捷入口，或直接对 AI 说：「打开 SSH 管理面板，帮我添加一台新的服务器」

## 安全机制

### 1. 凭据隔离与加密

插件数据保存在 Antigravity 分配的 `${PLUGIN_DATA}` 目录中，严格区分元数据与密文：

- `servers.json`：仅保存别名、主机、端口、用户名、认证类型、私钥路径、标签、权限模式等非敏感信息，**绝不写入密码或口令**。
- `secrets.enc.json`：使用 **AES-256-GCM**（每次写入生成独立随机 12 字节 IV 与认证标签）加密存储密码与私钥口令。
- `.master.key`：32 字节主密钥在 Windows 上通过 `.NET ProtectedData`（DPAPI `CurrentUser`）加密保护，在 macOS/Linux 上以 `0600` 权限落盘，并在 MCP Server 进程内缓存避免重复开销。
- 编辑已有服务器时密码/口令留空会自动保留原有密文；只有 UI 可调用的 `visibility: ["app"]` 工具可以写入凭据，AI 侧工具完全隔离。

### 2. 三级权限模式与双重防线

每台服务器均可独立设置安全级别，由 `PreToolUse` 安全守卫 Hook（`dist/hooks/safety-guard.js`）与 MCP Server 服务端策略引擎共同执行：

| 模式 | 行为说明 |
| :--- | :--- |
| **`permissive`（宽松）** | 允许 AI 直接执行命令及 SFTP 读写/上传，不触发高危拦截。 |
| **`standard`（标准，默认）** | 常规诊断、查询与普通目录读写直接放行；命中高危命令（如 `rm -rf`、`reboot`/`shutdown`/`poweroff`、`mkfs`/`dd if=`、`chmod -R 777`、`chown -R /...`、`systemctl stop/disable`、`DROP TABLE/DATABASE`、`curl ... \| sh` 等）或向系统敏感目录（`/etc/`、`/boot/`、`/usr/`、`/sbin/`、`/root/.ssh/` 等）写入/上传时，Hook 返回 `force_ask` 唤起原生确认弹窗。 |
| **`readonly`（只读）** | Hook 与 MCP 服务端**双重硬拒绝**所有 `ssh_write_file`、`ssh_upload_file` 以及包含写重定向（`>`/`>>`）或变更命令的 `ssh_exec`；仅放行 `ls`、`cat`、`df`、`free`、`ps`、`systemctl status`、`journalctl`、`docker ps/logs` 等只读操作。 |
| **`aiEnabled: false`（禁用 AI）** | 服务端与 Hook 硬拒绝 AI 对该服务器的一切操作，用户仍可在内置 PTY 终端中手动连接与操作。 |

## AI 工具

插件向 AI 暴露 9 个模型可见工具（Sidecar 面板与本地后端通过内部 HTTP API 通信；另有 14 个 `app_*` 工具标为 `visibility: ["app"]`，对模型不可见）：

| 工具名 | 用途 |
| :--- | :--- |
| `open_ssh_panel` | 打开 SSH Manager 面板，支持指定标签页（`servers` / `console` / `activity`）、目标 `serverAlias` 或非敏感 `prefill` 预填字段 |
| `ssh_list_servers` | 列出已配置的服务器别名、地址、标签、权限模式与 AI 开关状态 |
| `ssh_test_connection` | 测试指定服务器的 SSH 连通性并返回耗时与基础系统信息 |
| `ssh_exec` | 在目标服务器执行命令（支持 `cwd`、超时与 256KB 单流截断保护，受权限策略保护） |
| `ssh_list_dir` | 通过 SFTP 列出远程目录内容（类型、大小、权限、修改时间） |
| `ssh_read_file` | 通过 SFTP 读取远程文本文件（最大 1MB 保护） |
| `ssh_write_file` | 通过 SFTP 写入远程文本文件（支持 `.bak` 备份，受权限策略保护） |
| `ssh_upload_file` | 通过 SFTP 将本地文件上传到远程服务器（受权限策略保护） |
| `ssh_download_file` | 通过 SFTP 将远程文件下载到本地路径 |

### 对话示例

- 「列出我已配置的 SSH 服务器并检查它们的连通性」
- 「打开 SSH 管理面板，帮我添加一台地址是 `10.0.0.12`、用户为 `ubuntu` 的测试机」
- 「连接 `prod-web` 检查磁盘空间、内存使用情况和最近 50 行 nginx 错误日志」
- 「把本地 `./deploy/nginx.conf` 上传到 `staging` 的 `/tmp/nginx.conf`」

## 开发与测试

```bash
# 类型检查（服务端 + Hook + 前端 UI）
npm run typecheck

# 运行全部 Vitest 单元测试与本地真实 SSH2/SFTP/PTY 集成测试
npm test

# 构建全部产物（dist/server/index.js、dist/sidecar/index.js、dist/hooks/safety-guard.js、dist/ui/app.html）
npm run build

# 部署到本地 Antigravity 插件目录
npm run install:plugin
```

如需快速调试前端 UI，可通过环境变量 `AGY_SSH_APP_HTML` 指定本地 HTML 路径，重新打开面板即可热加载最新构建结果。

## 常见问题

<details>
<summary><strong>Q: 为什么在没有关联对话的面板中看不到「发给 AI 分析」按钮？</strong></summary>

「发给 AI 分析」通过 Antigravity Sidecar SDK（`window.sidecar.agent.sendMessage`）将终端选中文本或最近输出发送至当前对话；当面板未绑定具体对话（`window.sidecar.conversationId` 不可用）时，界面会自动隐藏该按钮。在任意对话右侧的侧边栏（`aux_pane`）打开 **SSH Manager** 即可使用。

</details>

<details>
<summary><strong>Q: 升级或重新构建插件后没有立刻生效怎么办？</strong></summary>

运行 `npm run build && npm run install:plugin` 后，已在运行的 MCP Server 进程仍持有旧代码。请在 Antigravity 的 **MCP Servers** 设置中刷新 `agy-ssh_ssh`（或重启该服务），重新打开面板即可加载最新版本。

</details>

<details>
<summary><strong>Q: 终端切换标签页或重新打开后，之前的会话还在吗？</strong></summary>

在 MCP Server 存活期间，同一服务器的 PTY 会话会保持运行并缓存最近约 64KB 输出。重新切回终端时会自动重附（reattach）到现有会话并恢复滚屏内容；如需开启全新 Shell，点击工具栏「重连」即可。

</details>

<details>
<summary><strong>Q: 私钥路径支持 <code>~</code> 和带口令（passphrase）的私钥吗？</strong></summary>

支持。私钥路径会自动展开当前用户的 `~` 目录（例如 `~/.ssh/id_ed25519`），如果私钥设置了加密口令，可在添加/编辑服务器表单中填写「私钥口令」，口令会以 AES-256-GCM 加密存储且绝不暴露给 AI。

</details>

## 许可证

本项目基于 [MIT License](./LICENSE) 开源。
