#!/usr/bin/env node
/**
 * 算策网关管理 CLI。与网关共用同一份 STATE_DIR/portal.db（SQLite WAL，可在网关运行时使用）。
 * 不打印任何密码、会话令牌或 GATEWAY_AUTH_SECRET；Docker 参数也不会输出。
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.mjs';
import { Store } from './lib/db.mjs';
import { createProvisioner, provisionAndApprove, redactSecrets } from './lib/provisioner.mjs';
import { validateUsername, validatePassword, hashPassword, newInviteCode } from './lib/auth.mjs';

const HELP = `算策网关管理 CLI

用法：
  node cli.mjs create-user <name> <password> [--admin]   创建用户并开通工作区
  node cli.mjs approve <name>                            审核通过（或重试开通失败的用户）
  node cli.mjs disable <name>                            禁用用户并停止其容器
  node cli.mjs enable <name>                             启用用户并启动/确保容器
  node cli.mjs reprovision <name>                        重建用户容器（保留数据与端口）
  node cli.mjs reset-password <name> <password>          重置密码并注销其会话
  node cli.mjs create-invite [--hours N]                 生成邀请码（默认 72 小时）
  node cli.mjs list                                      列出用户（不含任何凭据）

环境变量与网关一致（GATEWAY_AUTH_SECRET、STATE_DIR、TENANTS_ROOT、DOCKER_BIN 等）。`;

class CliError extends Error {}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--admin') {
      flags.admin = true;
    } else if (arg === '--hours') {
      flags.hours = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--hours=')) {
      flags.hours = arg.slice('--hours='.length);
    } else if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function requireArgs(positional, count, usage) {
  if (positional.length < count) throw new CliError(`参数不足。用法：${usage}`);
  return positional.slice(0, count);
}

function truncate(text, max = 100) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  const args = positional.slice(1);

  if (!cmd || cmd === 'help' || flags.help) {
    console.log(HELP);
    return 0;
  }

  process.umask(0o077);
  const config = loadConfig(process.env);
  fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(config.tenantsRoot, { recursive: true, mode: 0o700 });
  const store = new Store(config.dbPath);
  const provisioner = createProvisioner({ config, store });
  const secrets = [config.gatewayAuthSecret, config.sharedServiceToken];
  const clean = (msg) => redactSecrets(msg, secrets).slice(0, 400);

  try {
    switch (cmd) {
      case 'create-user': {
        const [name, password] = requireArgs(args, 2, 'create-user <name> <password> [--admin]');
        const nameError = validateUsername(name);
        if (nameError) throw new CliError(nameError);
        const pwError = validatePassword(password);
        if (pwError) throw new CliError(pwError);
        if (store.getUser(name)) throw new CliError(`用户已存在：${name}`);
        const role = flags.admin ? 'admin' : 'user';
        const { salt, hash } = await hashPassword(password);
        try {
          store.createUser({ name, role, salt, hash, status: 'pending' });
        } catch (err) {
          if (/UNIQUE|constraint/i.test(String(err && err.message))) throw new CliError(`用户已存在：${name}`);
          throw err;
        }
        store.audit('cli', 'create-user', name, `role=${role}`);
        const result = await provisionAndApprove({ config, store, provisioner, name, actor: 'cli', action: 'approve' });
        if (result.ok) {
          console.log(`已创建${role === 'admin' ? '管理员' : '用户'} ${name}，工作区已开通：https://${name}.${config.baseDomain}/`);
          return 0;
        }
        console.error(`用户 ${name} 已创建，但工作区开通失败：${clean(result.error)}`);
        return 1;
      }

      case 'approve': {
        const [name] = requireArgs(args, 1, 'approve <name>');
        const user = store.getUser(name);
        if (!user) throw new CliError(`用户不存在：${name}`);
        if (user.status === 'disabled') throw new CliError('用户已被禁用，请使用 enable 启用');
        const result = await provisionAndApprove({ config, store, provisioner, name, actor: 'cli', action: 'approve' });
        if (result.ok) {
          console.log(`已通过并开通 ${name}（端口 ${result.user.tenant_port}，容器 ${result.user.container_name}）`);
          return 0;
        }
        console.error(`开通 ${name} 失败：${clean(result.error)}`);
        return 1;
      }

      case 'disable': {
        const [name] = requireArgs(args, 1, 'disable <name>');
        const user = store.getUser(name);
        if (!user) throw new CliError(`用户不存在：${name}`);
        store.updateUser(name, { status: 'disabled' });
        store.deleteSessionsByUser(name);
        let warning = null;
        try {
          const state = await provisioner.tenantStatus(name);
          if (state.exists) await provisioner.stopTenant(name);
        } catch (err) {
          warning = clean((err && err.message) || '停止容器失败');
          store.updateUser(name, { last_error: warning });
        }
        store.audit('cli', 'disable', name, warning ? `stop_failed: ${warning}` : null);
        if (warning) {
          console.error(`已禁用 ${name}，但停止容器失败：${warning}`);
          return 1;
        }
        console.log(`已禁用 ${name}，容器已停止`);
        return 0;
      }

      case 'enable': {
        const [name] = requireArgs(args, 1, 'enable <name>');
        const user = store.getUser(name);
        if (!user) throw new CliError(`用户不存在：${name}`);
        const result = await provisionAndApprove({ config, store, provisioner, name, actor: 'cli', action: 'enable' });
        if (result.ok) {
          console.log(`已启用 ${name}（端口 ${result.user.tenant_port}，容器 ${result.user.container_name}）`);
          return 0;
        }
        console.error(`启用 ${name} 失败：${clean(result.error)}`);
        return 1;
      }

      case 'reprovision': {
        const [name] = requireArgs(args, 1, 'reprovision <name>');
        const user = store.getUser(name);
        if (!user) throw new CliError(`用户不存在：${name}`);
        if (user.status === 'disabled') throw new CliError('用户已被禁用，请先启用');
        const result = await provisionAndApprove({ config, store, provisioner, name, actor: 'cli', action: 'reprovision', recreate: true });
        if (result.ok) {
          console.log(`已重建 ${name} 的容器 ${result.user.container_name}（端口 ${result.user.tenant_port}，数据保留）`);
          return 0;
        }
        console.error(`重建 ${name} 失败：${clean(result.error)}`);
        return 1;
      }

      case 'reset-password': {
        const [name, password] = requireArgs(args, 2, 'reset-password <name> <password>');
        const pwError = validatePassword(password);
        if (pwError) throw new CliError(pwError);
        const user = store.getUser(name);
        if (!user) throw new CliError(`用户不存在：${name}`);
        const { salt, hash } = await hashPassword(password);
        store.updateUser(name, { salt, hash });
        store.deleteSessionsByUser(name);
        store.audit('cli', 'reset-password', name, null);
        console.log(`已重置 ${name} 的密码，并注销其所有登录会话`);
        return 0;
      }

      case 'create-invite': {
        let hours = 72;
        if (flags.hours !== undefined) {
          hours = Number(flags.hours);
          if (!Number.isFinite(hours) || hours <= 0 || hours > 2160) throw new CliError('--hours 需在 1-2160 之间');
        }
        const code = newInviteCode();
        const expiresAt = Math.floor(Date.now() / 1000) + Math.max(1, Math.round(hours * 3600));
        store.createInvite({ code, createdBy: 'cli', expiresAt });
        store.audit('cli', 'create-invite', code, `hours=${Math.round(hours)}`);
        console.log(`邀请码：${code}（有效期至 ${new Date(expiresAt * 1000).toISOString()}）`);
        return 0;
      }

      case 'list': {
        const users = store.listUsers();
        const header = ['NAME', 'ROLE', 'STATUS', 'PORT', 'CONTAINER', 'LAST_ERROR'];
        const rows = users.map((u) => [
          u.name,
          u.role,
          u.status,
          u.tenant_port == null ? '-' : String(u.tenant_port),
          u.container_name || '-',
          truncate(u.last_error || '', 90),
        ]);
        const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
        const fmt = (row) => row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]))).join('  ');
        console.log(fmt(header));
        for (const row of rows) console.log(fmt(row));
        if (!rows.length) console.log('(暂无用户)');
        return 0;
      }

      default:
        console.error(`未知命令：${cmd}\n`);
        console.error(HELP);
        return 2;
    }
  } finally {
    store.close();
  }
}

const isDirect =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isDirect) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      if (err instanceof CliError) {
        console.error(`错误：${err.message}`);
      } else {
        const msg = redactSecrets((err && err.message) || String(err), [process.env.GATEWAY_AUTH_SECRET, process.env.SHARED_SERVICE_TOKEN]);
        console.error(`错误：${msg}`);
      }
      process.exitCode = 1;
    });
}

export { main };
