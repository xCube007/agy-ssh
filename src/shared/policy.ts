import type {
  PolicyEvaluationInput,
  PolicyEvaluationResult,
} from './types.js';

const CANONICAL_TOOL_RE =
  /(ssh_(?:exec|write_file|upload_file|read_file|list_dir|download_file|test_connection|list_servers))$/i;

const WRITE_TOOLS = new Set(['ssh_write_file', 'ssh_upload_file']);

const ALWAYS_MUTATING_COMMANDS = new Set([
  'rm',
  'rmdir',
  'mv',
  'cp',
  'install',
  'chmod',
  'chown',
  'chgrp',
  'chattr',
  'setfacl',
  'mkdir',
  'touch',
  'ln',
  'unlink',
  'truncate',
  'shred',
  'dd',
  'mkfs',
  'fdisk',
  'sfdisk',
  'gdisk',
  'parted',
  'wipefs',
  'mount',
  'umount',
  'swapon',
  'swapoff',
  'kill',
  'pkill',
  'killall',
  'reboot',
  'shutdown',
  'poweroff',
  'halt',
  'init',
  'telinit',
  'useradd',
  'userdel',
  'usermod',
  'groupadd',
  'groupdel',
  'passwd',
  'chpasswd',
  'apt',
  'apt-get',
  'dpkg',
  'yum',
  'dnf',
  'rpm',
  'apk',
  'pacman',
  'zypper',
  'snap',
  'brew',
  'pip',
  'pip3',
  'npm',
  'yarn',
  'pnpm',
  'rsync',
  'scp',
  'patch',
  'tee',
  'vi',
  'vim',
  'nvim',
  'nano',
  'ed',
  'eval',
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'csh',
  'tcsh',
  'fish',
  'unzip',
  'gzip',
  'gunzip',
  'bzip2',
  'bunzip2',
  'xz',
  'unxz',
]);

const SYSTEMCTL_READONLY_SUBCOMMANDS = new Set([
  'status',
  'is-active',
  'is-enabled',
  'is-failed',
  'is-system-running',
  'list-units',
  'list-unit-files',
  'list-timers',
  'list-sockets',
  'list-dependencies',
  'show',
  'cat',
  'help',
]);

const DOCKER_READONLY_SUBCOMMANDS = new Set([
  'ps',
  'logs',
  'inspect',
  'images',
  'stats',
  'top',
  'port',
  'info',
  'version',
  'events',
  'diff',
  'history',
  'search',
]);

const DOCKER_MUTATING_SUBCOMMANDS = new Set([
  'run',
  'exec',
  'rm',
  'rmi',
  'stop',
  'start',
  'restart',
  'kill',
  'pause',
  'unpause',
  'build',
  'pull',
  'push',
  'prune',
  'up',
  'down',
  'cp',
  'create',
  'commit',
  'tag',
  'rename',
  'update',
  'load',
  'import',
]);

const GIT_MUTATING_SUBCOMMANDS = new Set([
  'add',
  'am',
  'apply',
  'bisect',
  'checkout',
  'cherry-pick',
  'clean',
  'clone',
  'commit',
  'fetch',
  'gc',
  'init',
  'merge',
  'mv',
  'prune',
  'pull',
  'push',
  'rebase',
  'reset',
  'restore',
  'revert',
  'rm',
  'stash',
  'submodule',
  'switch',
  'worktree',
]);

const KUBECTL_MUTATING_SUBCOMMANDS = new Set([
  'apply',
  'attach',
  'autoscale',
  'cordon',
  'cp',
  'create',
  'delete',
  'drain',
  'edit',
  'exec',
  'expose',
  'label',
  'annotate',
  'patch',
  'replace',
  'rollout',
  'run',
  'scale',
  'set',
  'taint',
  'uncordon',
]);

const SENSITIVE_PATH_PREFIXES = [
  '/etc/',
  '/boot/',
  '/usr/',
  '/sbin/',
  '/bin/',
  '/lib/',
  '/lib64/',
  '/sys/',
  '/proc/',
  '/dev/',
  '/root/.ssh/',
  '/var/spool/cron/',
];

const SENSITIVE_EXACT_PATHS = new Set([
  '/',
  '/etc',
  '/boot',
  '/usr',
  '/sbin',
  '/bin',
  '/lib',
  '/lib64',
  '/sys',
  '/proc',
  '/dev',
  '/root/.ssh',
  '/var/spool/cron',
]);

const SENSITIVE_SSH_FILE_RE =
  /\/\.ssh\/(authorized_keys2?|config|id_[^/]+|known_hosts)$/i;

interface HighRiskRule {
  pattern: RegExp;
  label: string;
}

const STANDARD_HIGH_RISK_RULES: HighRiskRule[] = [
  {
    pattern:
      /(?:^|[;&|\s(])(?:sudo\s+)?rm\s+(?:[^\n;&|]*\s)?(?:-[a-zA-Z]*[rR][a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*[rR][a-zA-Z]*|(?:--recursive\b[^\n;&|]*--force\b|--force\b[^\n;&|]*--recursive\b)|(?:-[a-zA-Z]*[rR]\b[^\n;&|]*-[a-zA-Z]*f\b|-[a-zA-Z]*f\b[^\n;&|]*-[a-zA-Z]*[rR]\b))(?:\s|$)/,
    label: 'recursive force delete (rm -rf) / 递归强制删除命令 (rm -rf)',
  },
  {
    pattern:
      /(?:^|[;&|\s(])(?:sudo\s+)?(?:reboot|shutdown|poweroff|halt|telinit\s+[06]|init\s+[06]|systemctl\s+(?:reboot|poweroff|halt))(?:\s|$|[;&|])/,
    label: 'system shutdown or reboot / 系统关机或重启命令',
  },
  {
    pattern:
      /(?:^|[;&|\s(])(?:sudo\s+)?(?:mkfs(?:\.[a-z0-9]+)?|fdisk|sfdisk|gdisk|parted|wipefs|shred)\b/,
    label: 'disk formatting or partition tool / 磁盘格式化或分区破坏命令',
  },
  {
    pattern: /(?:^|[;&|\s(])(?:sudo\s+)?dd\s+[^\n;&|]*\bif=/,
    label: 'raw block device write (dd if=) / 底层块设备写入命令 (dd if=)',
  },
  {
    pattern: />+\s*\/dev\/(?!null\b|zero\b|stdout\b|stderr\b|fd\/[12]\b)\S+/,
    label: 'direct redirection to device file (> /dev/...) / 直接重定向写入设备文件 (> /dev/...)',
  },
  {
    pattern:
      /(?:^|[;&|\s(])(?:sudo\s+)?chmod\s+(?:[^\n;&|]*(?:-R|--recursive)[^\n;&|]*\b0?777\b|[^\n;&|]*\b0?777\b[^\n;&|]*(?:-R|--recursive))/,
    label: 'recursive world-writable permissions (chmod -R 777) / 大范围开放全部权限命令 (chmod -R 777)',
  },
  {
    pattern:
      /(?:^|[;&|\s(])(?:sudo\s+)?chown\s+[^\n;&|]*(?:-R|--recursive)[^\n;&|]*\s+\/(?:\s|$|etc|usr|var|boot|bin|sbin|lib|root)(?:\/|\s|$)/,
    label: 'recursive ownership change on system root (chown -R) / 系统根目录属主递归修改命令 (chown -R)',
  },
  {
    pattern:
      /(?:^|[;&|\s(])(?:sudo\s+)?(?:systemctl\s+(?:stop|disable|mask)\b|service\s+\S+\s+stop\b)/,
    label: 'stopping or disabling system service / 系统服务停止或禁用命令',
  },
  {
    pattern:
      /\b(?:DROP\s+(?:DATABASE|TABLE|SCHEMA)|TRUNCATE\s+TABLE|FLUSHALL|FLUSHDB)\b/i,
    label: 'destructive database statement / 数据库破坏性删除命令',
  },
  {
    pattern:
      /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:\/(?:usr\/)?bin\/)?(?:ba|z|da|a|k|c)?sh\b/,
    label: 'piping remote script to shell (curl/wget | sh) / 管道执行远程脚本 (curl/wget | sh)',
  },
  {
    pattern:
      /(?:^|[;&|\s(])(?:sudo\s+)?(?:iptables\s+[^\n;&|]*(?:-F|--flush|-X)\b|ufw\s+(?:disable|reset)\b)/,
    label: 'flushing or disabling firewall / 防火墙清空或禁用命令',
  },
  {
    pattern:
      /(?:^|[;&|\s(])(?:sudo\s+)?(?:killall\s+-9\b|pkill\s+-9\b)|:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/,
    label: 'mass force-kill or fork bomb / 强制批量终止进程或高危 Shell 炸弹',
  },
];

export function normalizeToolName(tool: string): string {
  const trimmed = tool.trim();
  const match = CANONICAL_TOOL_RE.exec(trimmed);
  return match ? match[1].toLowerCase() : trimmed.toLowerCase();
}

export function normalizePosixPath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/g, '/');
  if (!trimmed) return '';
  const isAbs = trimmed.startsWith('/');
  const parts = trimmed.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbs) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }
  const joined = stack.join('/');
  return isAbs ? `/${joined}` : joined || '.';
}

export function isSensitiveRemotePath(remotePath?: string): boolean {
  if (!remotePath) return false;
  const normalized = normalizePosixPath(remotePath);
  if (SENSITIVE_EXACT_PATHS.has(normalized)) return true;
  if (SENSITIVE_PATH_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return true;
  }
  if (SENSITIVE_SSH_FILE_RE.test(normalized)) return true;
  return false;
}

function stripQuotedStrings(input: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

function hasUnsafeOutputRedirection(command: string): boolean {
  // Remove quoted literals so expressions like `awk '$5 > 80'` or `grep "a > b"` don't false-positive.
  let unquoted = stripQuotedStrings(command);
  // Remove benign fd duplications and /dev/null sinks: 2>&1, 1>&2, >&1, >&2, 2>/dev/null, >/dev/null, &>/dev/null
  unquoted = unquoted.replace(/\b[012]?>&[12]\b/g, ' ');
  unquoted = unquoted.replace(/(?:[012&]?)>{1,2}\|?\s*\/dev\/null\b/g, ' ');
  // Any remaining `>`, `>>`, `>|`, `&>`, `1>`, `2>` indicates writing to a file/device.
  return /(?:[012&]?)(?:>>|>\||>)/.test(unquoted);
}

function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed) segments.push(trimmed);
    current = '';
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ';' || ch === '\n') {
      pushCurrent();
      continue;
    }
    if (ch === '|' && next === '|') {
      pushCurrent();
      i++;
      continue;
    }
    if (ch === '&' && next === '&') {
      pushCurrent();
      i++;
      continue;
    }
    if (ch === '|') {
      pushCurrent();
      continue;
    }
    if (ch === '&' && next !== '>') {
      pushCurrent();
      continue;
    }
    current += ch;
  }
  pushCurrent();

  // Also extract inner segments from $(...) and `...` command substitutions
  const extra: string[] = [];
  const subMatches = command.matchAll(/\$\(([^)]+)\)|`([^`]+)`/g);
  for (const m of subMatches) {
    const inner = (m[1] ?? m[2] ?? '').trim();
    if (inner) {
      extra.push(...splitShellSegments(inner));
    }
  }

  return [...segments, ...extra];
}

function tokenizeSegment(segment: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

function unwrapCommandTokens(tokens: string[]): string[] {
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    // Leading VAR=VALUE env assignment
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx++;
      continue;
    }
    const base = tok.split('/').pop() ?? tok;
    if (base === 'sudo' || base === 'doas') {
      idx++;
      while (idx < tokens.length && tokens[idx].startsWith('-')) {
        const flag = tokens[idx];
        idx++;
        if (['-u', '-g', '-C', '-p', '-r', '-t', '-h'].includes(flag)) {
          idx++;
        }
      }
      continue;
    }
    if (base === 'env') {
      idx++;
      while (
        idx < tokens.length &&
        (tokens[idx].startsWith('-') ||
          /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]))
      ) {
        idx++;
      }
      continue;
    }
    if (base === 'timeout') {
      idx++;
      while (idx < tokens.length && tokens[idx].startsWith('-')) {
        const flag = tokens[idx];
        idx++;
        if (['-k', '-s', '--kill-after', '--signal'].includes(flag)) {
          idx++;
        }
      }
      // Skip duration argument
      if (idx < tokens.length) idx++;
      continue;
    }
    if (
      base === 'nohup' ||
      base === 'nice' ||
      base === 'time' ||
      base === 'command' ||
      base === 'builtin'
    ) {
      idx++;
      while (idx < tokens.length && tokens[idx].startsWith('-')) {
        const flag = tokens[idx];
        idx++;
        if (base === 'nice' && flag === '-n') idx++;
      }
      continue;
    }
    break;
  }
  return tokens.slice(idx);
}

function findReadonlyViolationInSegment(segment: string): string | null {
  const rawTokens = tokenizeSegment(segment);
  const tokens = unwrapCommandTokens(rawTokens);
  if (tokens.length === 0) return null;

  const cmd = (tokens[0].split('/').pop() ?? tokens[0]).toLowerCase();
  const args = tokens.slice(1);

  if (cmd.startsWith('mkfs.')) {
    return `disk formatting command "${cmd}" / 磁盘写入或格式化操作 "${cmd}"`;
  }

  if (ALWAYS_MUTATING_COMMANDS.has(cmd)) {
    return `mutating command "${cmd}" / 修改或执行类操作 "${cmd}"`;
  }

  if (cmd === 'xargs') {
    // Inspect the target command inside xargs
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
      const f = args[i];
      i++;
      if (['-I', '-L', '-n', '-P', '-d', '-s', '-E'].includes(f)) i++;
    }
    const inner = args.slice(i).join(' ');
    if (inner) {
      return findReadonlyViolationInSegment(inner);
    }
    return null;
  }

  if (cmd === 'sed') {
    for (const a of args) {
      if (a === '--in-place' || a.startsWith('--in-place=')) {
        return 'sed --in-place modifies files / sed --in-place 会原地修改文件';
      }
      if (/^-[a-zA-Z]*i/.test(a)) {
        return 'sed -i modifies files / sed -i 会原地修改文件';
      }
    }
    return null;
  }

  if (cmd === 'find') {
    for (const a of args) {
      if (
        [
          '-delete',
          '-exec',
          '-execdir',
          '-ok',
          '-okdir',
          '-fprint',
          '-fprintf',
          '-fls',
        ].includes(a)
      ) {
        return `find ${a} can modify or delete files / find ${a} 可能修改或删除文件`;
      }
    }
    return null;
  }

  if (cmd === 'systemctl') {
    const sub = args.find((a) => !a.startsWith('-'))?.toLowerCase();
    if (sub && !SYSTEMCTL_READONLY_SUBCOMMANDS.has(sub)) {
      return `systemctl ${sub} mutates service state / systemctl ${sub} 会变更服务或系统状态`;
    }
    return null;
  }

  if (cmd === 'service') {
    const positional = args.filter((a) => !a.startsWith('-'));
    const action = positional[1]?.toLowerCase();
    if (action && action !== 'status' && action !== '--status-all') {
      return `service ${positional[0] ?? ''} ${action} mutates service state / 会变更服务状态`;
    }
    return null;
  }

  if (cmd === 'docker' || cmd === 'podman') {
    const positional = args.filter((a) => !a.startsWith('-'));
    const sub = positional[0]?.toLowerCase();
    if (!sub) return null;
    if (sub === 'compose') {
      const composeSub = positional[1]?.toLowerCase();
      if (
        composeSub &&
        !['ps', 'logs', 'config', 'images', 'top', 'version', 'ls'].includes(
          composeSub,
        )
      ) {
        return `${cmd} compose ${composeSub} is a mutating operation / 属于变更操作`;
      }
      return null;
    }
    if (sub === 'network' || sub === 'volume' || sub === 'image' || sub === 'container') {
      const sub2 = positional[1]?.toLowerCase();
      if (sub2 && !['ls', 'list', 'inspect'].includes(sub2)) {
        return `${cmd} ${sub} ${sub2} is a mutating operation / 属于变更操作`;
      }
      return null;
    }
    if (DOCKER_MUTATING_SUBCOMMANDS.has(sub) || !DOCKER_READONLY_SUBCOMMANDS.has(sub)) {
      return `${cmd} ${sub} is a container mutation or exec action / 属于容器变更或交互操作`;
    }
    return null;
  }

  if (cmd === 'docker-compose') {
    const sub = args.find((a) => !a.startsWith('-'))?.toLowerCase();
    if (sub && !['ps', 'logs', 'config', 'images', 'top', 'version'].includes(sub)) {
      return `docker-compose ${sub} is a mutating operation / 属于变更操作`;
    }
    return null;
  }

  if (cmd === 'git') {
    const positional: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-C' || args[i] === '-c' || args[i] === '--git-dir' || args[i] === '--work-tree') {
        i++;
        continue;
      }
      if (!args[i].startsWith('-')) positional.push(args[i]);
    }
    const sub = positional[0]?.toLowerCase();
    if (sub && GIT_MUTATING_SUBCOMMANDS.has(sub)) {
      return `git ${sub} modifies repository state / 会修改仓库或工作区`;
    }
    if (
      (sub === 'branch' || sub === 'tag') &&
      args.some((a) => ['-d', '-D', '-m', '-M', '--delete', '--move'].includes(a))
    ) {
      return `git ${sub} includes delete/move flags / 包含删除或重命名参数`;
    }
    return null;
  }

  if (cmd === 'crontab') {
    if (!args.includes('-l')) {
      return 'crontab without -l modifies scheduled jobs / crontab 非 -l 操作会修改定时任务';
    }
    return null;
  }

  if (cmd === 'kubectl') {
    const sub = args.find((a) => !a.startsWith('-'))?.toLowerCase();
    if (sub && KUBECTL_MUTATING_SUBCOMMANDS.has(sub)) {
      return `kubectl ${sub} mutates cluster resources / 会变更集群资源`;
    }
    return null;
  }

  if (cmd === 'tar') {
    const joined = args.join(' ');
    if (
      args.some(
        (a) =>
          a === '--extract' ||
          a === '--create' ||
          a === '--delete' ||
          (/^-[a-zA-Z]*[xc]/.test(a) && !a.startsWith('--')),
      ) ||
      /^[a-zA-Z]*[xc]/.test(args[0] ?? '')
    ) {
      if (!joined.includes('-t') && !joined.includes('--list')) {
        return 'tar create/extract writes to disk / tar 打包或解压操作会写入磁盘';
      }
    }
    return null;
  }

  if (cmd === 'curl') {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (
        ['-o', '--output', '-O', '--remote-name', '-d', '--data', '--data-raw', '--data-binary', '--data-urlencode', '-F', '--form', '-T', '--upload-file'].includes(a)
      ) {
        return `curl ${a} writes files or sends mutating payload / 会写入本地文件或提交变更请求`;
      }
      if ((a === '-X' || a === '--request') && args[i + 1]) {
        const method = args[i + 1].toUpperCase();
        if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
          return `curl -X ${method} is a non-read-only HTTP request / 属于非只读请求`;
        }
      }
    }
    return null;
  }

  if (cmd === 'wget') {
    const isStdout =
      args.includes('-O-') ||
      args.includes('-qO-') ||
      (args.includes('-O') && args[args.indexOf('-O') + 1] === '-');
    if (!isStdout) {
      return 'wget writes downloaded files to disk / wget 默认会将文件下载写入磁盘';
    }
    return null;
  }

  if (cmd === 'iptables' || cmd === 'ip6tables') {
    const hasReadOnlyFlag = args.some((a) => ['-L', '-S', '--list', '--list-rules'].includes(a));
    if (!hasReadOnlyFlag) {
      return `${cmd} mutates firewall rules / 非查看操作会修改防火墙规则`;
    }
    return null;
  }

  if (cmd === 'ufw') {
    const sub = args.find((a) => !a.startsWith('-'))?.toLowerCase();
    if (sub && sub !== 'status') {
      return `ufw ${sub} modifies firewall config / 会修改防火墙配置`;
    }
    return null;
  }

  if (cmd === 'firewall-cmd') {
    const isReadonly = args.every(
      (a) =>
        a.startsWith('--list') ||
        a.startsWith('--get') ||
        a.startsWith('--query') ||
        a === '--state' ||
        a.startsWith('--zone='),
    );
    if (!isReadonly) {
      return 'firewall-cmd includes mutating flags / 包含非只读防火墙修改参数';
    }
    return null;
  }

  if (cmd === 'pm2') {
    const sub = args.find((a) => !a.startsWith('-'))?.toLowerCase();
    if (sub && !['ls', 'list', 'status', 'show', 'describe', 'logs', 'info'].includes(sub)) {
      return `pm2 ${sub} mutates process state / 会变更进程状态`;
    }
    return null;
  }

  if (
    cmd === 'python' ||
    cmd === 'python3' ||
    cmd === 'node' ||
    cmd === 'perl' ||
    cmd === 'ruby'
  ) {
    if (args.some((a) => ['-c', '-e', '-i'].includes(a))) {
      return `inline ${cmd} script is blocked in read-only mode / ${cmd} 执行内联脚本在只读模式下被禁止`;
    }
  }

  return null;
}

function checkReadonlyCommand(command: string): string | null {
  const trimmed = command.trim();
  if (!trimmed) return null;

  if (hasUnsafeOutputRedirection(trimmed)) {
    return 'file output redirection (> / >>) / 命令包含文件写入重定向（> / >>）';
  }

  if (
    /\b(?:DROP\s+(?:DATABASE|TABLE|SCHEMA)|DELETE\s+FROM|UPDATE\s+\S+\s+SET|INSERT\s+INTO|TRUNCATE\s+TABLE|ALTER\s+TABLE|CREATE\s+(?:DATABASE|TABLE)|FLUSHALL|FLUSHDB)\b/i.test(
      trimmed,
    )
  ) {
    return 'database write/delete statement / 命令包含数据库写/删语句';
  }

  const segments = splitShellSegments(trimmed);
  for (const segment of segments) {
    const violation = findReadonlyViolationInSegment(segment);
    if (violation) return violation;
  }

  return null;
}

function checkStandardHighRiskCommand(command: string): string | null {
  const trimmed = command.trim();
  if (!trimmed) return null;

  for (const rule of STANDARD_HIGH_RISK_RULES) {
    if (rule.pattern.test(trimmed)) {
      return rule.label;
    }
  }
  return null;
}

export function evaluateOperationPolicy(
  input: PolicyEvaluationInput,
): PolicyEvaluationResult {
  const { server, command, remotePath } = input;
  const toolName = normalizeToolName(input.tool);

  if (!server.aiEnabled) {
    return {
      decision: 'deny',
      reason: `AI access is disabled for server "${server.alias}" (aiEnabled=false). Enable AI access in SSH Manager or use the Console tab manually. / 服务器 "${server.alias}" 已禁用 AI 操作（aiEnabled=false），请在 SSH Manager 面板中开启 AI 权限或使用内置终端手动执行。`,
    };
  }

  if (server.permissionMode === 'permissive') {
    return {
      decision: 'allow',
      reason: `Permissive mode on "${server.alias}": operation allowed. / 服务器 "${server.alias}" 处于宽松模式 (permissive)，允许执行。`,
    };
  }

  if (server.permissionMode === 'readonly') {
    if (WRITE_TOOLS.has(toolName)) {
      return {
        decision: 'deny',
        reason: `Read-only server "${server.alias}" does not allow write/upload operations (${toolName}). / 服务器 "${server.alias}" 处于只读模式 (readonly)，禁止执行文件写入或上传（${toolName}）。`,
      };
    }

    if (toolName === 'ssh_exec') {
      const violation = checkReadonlyCommand(command ?? '');
      if (violation) {
        return {
          decision: 'deny',
          reason: `Read-only server "${server.alias}" blocked non-read-only command (${violation}). / 服务器 "${server.alias}" 处于只读模式 (readonly)，已拦截非只读命令。`,
        };
      }
      return {
        decision: 'allow',
        reason: `Read-only server "${server.alias}": read-only command allowed. / 服务器 "${server.alias}" 只读模式：允许只读查询命令。`,
      };
    }

    return {
      decision: 'allow',
      reason: `Read-only server "${server.alias}": read-only tool ${toolName} allowed. / 服务器 "${server.alias}" 只读模式：允许只读工具 ${toolName}。`,
    };
  }

  // Standard mode (default)
  if (WRITE_TOOLS.has(toolName)) {
    if (isSensitiveRemotePath(remotePath)) {
      return {
        decision: 'force_ask',
        reason: `Standard mode on "${server.alias}": target path "${remotePath}" is in a sensitive system directory and requires confirmation. / 服务器 "${server.alias}" 标准模式：目标路径 "${remotePath}" 属于系统敏感目录，需要确认后才允许写入或上传。`,
      };
    }
    return {
      decision: 'allow',
      reason: `Standard mode on "${server.alias}": ${toolName} to regular path allowed. / 服务器 "${server.alias}" 标准模式：允许向常规路径执行 ${toolName}。`,
    };
  }

  if (toolName === 'ssh_exec') {
    const risk = checkStandardHighRiskCommand(command ?? '');
    if (risk) {
      return {
        decision: 'force_ask',
        reason: `Standard mode on "${server.alias}": high-risk command requires confirmation (${risk}). / 服务器 "${server.alias}" 标准模式：检测到高危操作，需要人工确认后执行。`,
      };
    }
    return {
      decision: 'allow',
      reason: `Standard mode on "${server.alias}": routine command allowed. / 服务器 "${server.alias}" 标准模式：常规命令允许执行。`,
    };
  }

  return {
    decision: 'allow',
    reason: `Standard mode on "${server.alias}": ${toolName} allowed. / 服务器 "${server.alias}" 标准模式：允许执行 ${toolName}。`,
  };
}
