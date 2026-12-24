import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const CONTAINER_PREFIX = 'suance-tenant-';
export const TENANT_CONTAINER_PORT = 3867;

function isJsScript(bin) {
  return /\.(?:mjs|cjs|js)$/i.test(bin);
}

/**
 * 默认 docker 执行器。若 DOCKER_BIN 指向 .js/.mjs/.cjs 文件（测试用假 docker），
 * 则用当前 node 解释器执行，保证 Windows/Linux 测试都能零依赖运行。
 */
export function makeRunner(dockerBin) {
  return (args, { timeout = 120000 } = {}) =>
    new Promise((resolve, reject) => {
      const useNode = isJsScript(dockerBin);
      const cmd = useNode ? process.execPath : dockerBin;
      const cmdArgs = useNode ? [dockerBin, ...args] : args;
      execFile(cmd, cmdArgs, { timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
        if (err) {
          const wrapped = new Error(`docker ${args[0] || ''} 执行失败`);
          wrapped.code = err.code;
          wrapped.killed = Boolean(err.killed);
          wrapped.stdout = String(stdout || '');
          wrapped.stderr = String(stderr || '');
          reject(wrapped);
          return;
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      });
    });
}

/** 把已知密钥值及常见的 KEY=value 形式从文本里抹掉；压缩空白并限制长度。 */
export function redactSecrets(text, secrets = []) {
  let out = String(text == null ? '' : text);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('***');
  }
  out = out.replace(
    /((?:GATEWAY_AUTH_SECRET|SHARED_SERVICE_TOKEN|APP_PASSWORD|PASSWORD|SECRET|TOKEN)\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi,
    '$1***',
  );
  return out.replace(/\s+/g, ' ').trim();
}

function cleanError(err, config) {
  if (err && err.killed) return 'Docker 操作超时';
  const detail = [err && err.stderr, err && err.stdout].filter(Boolean).join(' ').trim() || (err && err.message) || 'Docker 操作失败';
  const cleaned = redactSecrets(detail, [config.gatewayAuthSecret, config.sharedServiceToken]);
  return cleaned.slice(0, 400) || 'Docker 操作失败';
}

export function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen({ port, host: '127.0.0.1', exclusive: true });
  });
}

export function createProvisioner({ config, store, runner }) {
  const run = runner || makeRunner(config.dockerBin);
  const secrets = [config.gatewayAuthSecret, config.sharedServiceToken];

  let lockChain = Promise.resolve();
  let networkReady = false;

  function withLock(fn) {
    const next = lockChain.then(fn, fn);
    lockChain = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  const containerName = (name) => `${CONTAINER_PREFIX}${name}`;
  const tenantDir = (name) => path.join(config.tenantsRoot, name);
  const asName = (userOrName) => (typeof userOrName === 'string' ? userOrName : userOrName && userOrName.name);
  const dockerError = (err) => new Error(cleanError(err, config));

  function textOf(err) {
    return `${(err && err.stderr) || ''} ${(err && err.stdout) || ''} ${(err && err.message) || ''}`;
  }

  async function inspect(name) {
    try {
      const { stdout } = await run(['inspect', containerName(name)]);
      const parsed = JSON.parse(stdout);
      const info = Array.isArray(parsed) ? parsed[0] : parsed;
      const running = Boolean(info && info.State && info.State.Running);
      return { exists: true, running, status: (info && info.State && info.State.Status) || (running ? 'running' : 'exited') };
    } catch (err) {
      if (/no such (object|container)/i.test(textOf(err))) return { exists: false, running: false, status: 'missing' };
      throw dockerError(err);
    }
  }

  async function ensureNetwork() {
    if (networkReady) return;
    try {
      await run(['network', 'inspect', config.dockerNetwork]);
      networkReady = true;
      return;
    } catch (err) {
      if (!/no such|not found/i.test(textOf(err))) throw dockerError(err);
    }
    try {
      await run(['network', 'create', config.dockerNetwork]);
    } catch (err) {
      if (!/already exists/i.test(textOf(err))) throw dockerError(err);
    }
    networkReady = true;
  }

  /** 从 DB 已占端口 + 环境变量范围分配，并用本地 bind 测试跳过被其他进程占用的端口。 */
  async function allocatePort(name) {
    const user = store.getUser(name);
    if (!user) throw new Error(`用户不存在：${name}`);
    if (user.tenant_port) return Number(user.tenant_port);
    const used = store.usedPorts();
    for (let port = config.portBase; port <= config.portEnd; port += 1) {
      if (used.has(port)) continue;
      if (!(await isPortFree(port))) continue;
      const claimed = store.claimPort(name, port);
      if (claimed === port) return port;
      if (claimed === false) {
        used.add(port);
        continue;
      }
      if (typeof claimed === 'number') return claimed;
      throw new Error('端口分配失败：用户不存在');
    }
    throw new Error(`端口池已耗尽（${config.portBase}-${config.portEnd}）`);
  }

  /** 创建并收紧租户数据目录；root 时 chown 给租户 UID/GID，非 root 忽略权限错误。 */
  function prepareDir(name) {
    const dir = tenantDir(name);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      /* Windows/受限文件系统忽略 */
    }
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      try {
        fs.chownSync(dir, config.tenantUid, config.tenantGid);
      } catch (err) {
        if (err.code !== 'EPERM' && err.code !== 'EACCES') throw err;
      }
    }
    return dir;
  }

  function runArgs(name, port, dir) {
    return [
      'run',
      '-d',
      '--name',
      containerName(name),
      '--restart',
      'unless-stopped',
      '--network',
      config.dockerNetwork,
      '-p',
      `127.0.0.1:${port}:${TENANT_CONTAINER_PORT}`,
      '--memory',
      config.tenantMemory,
      '--cpus',
      String(config.tenantCpus),
      '--pids-limit',
      String(config.tenantPidsLimit),
      '--read-only',
      '--tmpfs',
      '/tmp:rw,size=64m,mode=1777',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      `${config.tenantUid}:${config.tenantGid}`,
      '-v',
      `${dir}:/data`,
      '-e',
      'DATA_DIR=/data',
      '-e',
      'NODE_ENV=production',
      '-e',
      'HOST=0.0.0.0',
      '-e',
      `PORT=${TENANT_CONTAINER_PORT}`,
      '-e',
      `GATEWAY_AUTH_SECRET=${config.gatewayAuthSecret}`,
      '-e',
      `TENANT_USER=${name}`,
      '-e',
      `SHARED_LIBRARY_URL=${config.sharedLibraryUrl}`,
      '-e',
      `SHARED_DOCS_URL=${config.sharedDocsUrl}`,
      '-e',
      `SHARED_SERVICE_TOKEN=${config.sharedServiceToken}`,
      '-e',
      'NODE_OPTIONS=--max-old-space-size=192',
      '-e',
      `SEARCH_MAX_CALLS=${config.tenantSearchMaxCalls}`,
      '-e',
      `SEARCH_MAX_ROUNDS=${config.tenantSearchMaxRounds}`,
      config.tenantImage,
    ];
  }

  async function startOrCreate(name) {
    if (!store.getUser(name)) throw new Error(`用户不存在：${name}`);
    const dir = prepareDir(name);
    await ensureNetwork();
    const state = await inspect(name);

    if (state.exists) {
      const existingPort = store.getUser(name)?.tenant_port;
      if (existingPort) {
        const port = Number(existingPort);
        if (!state.running) {
          try {
            await run(['start', containerName(name)]);
          } catch (err) {
            throw dockerError(err);
          }
        }
        store.updateUser(name, { container_name: containerName(name), tenant_port: port });
        return { container: containerName(name), port, created: false };
      }
      // DB 丢失端口映射：重建容器，使发布端口与 DB 重新一致（数据目录保留）。
      try {
        await run(['rm', '-f', containerName(name)]);
      } catch (err) {
        throw dockerError(err);
      }
    }

    const port = await allocatePort(name);
    try {
      await run(runArgs(name, port, dir));
    } catch (err) {
      throw dockerError(err);
    }
    store.updateUser(name, { container_name: containerName(name), tenant_port: port });
    return { container: containerName(name), port, created: true };
  }

  /** 幂等：容器存在则按需启动，不存在则创建。串行执行。 */
  function ensureTenant(userOrName) {
    const name = asName(userOrName);
    if (!name) return Promise.reject(new Error('缺少用户名'));
    return withLock(() => startOrCreate(name));
  }

  /** 重建容器（用于镜像升级 / 修复失败状态），保留端口与数据目录。 */
  function reprovisionTenant(userOrName) {
    const name = asName(userOrName);
    if (!name) return Promise.reject(new Error('缺少用户名'));
    return withLock(async () => {
      prepareDir(name);
      await ensureNetwork();
      const state = await inspect(name);
      if (state.exists) {
        try {
          await run(['rm', '-f', containerName(name)]);
        } catch (err) {
          throw dockerError(err);
        }
      }
      return startOrCreate(name);
    });
  }

  async function simpleAction(verb, userOrName) {
    const name = asName(userOrName);
    if (!name) throw new Error('缺少用户名');
    return withLock(async () => {
      try {
        await run([verb, containerName(name)]);
      } catch (err) {
        if (/no such (object|container)/i.test(textOf(err))) throw new Error(`容器不存在：${containerName(name)}`);
        throw dockerError(err);
      }
      store.updateUser(name, { container_name: containerName(name) });
      return { container: containerName(name) };
    });
  }

  const startTenant = (userOrName) => simpleAction('start', userOrName);
  const stopTenant = (userOrName) => simpleAction('stop', userOrName);
  const restartTenant = (userOrName) => simpleAction('restart', userOrName);

  function removeTenant(userOrName, { deleteData = false } = {}) {
    const name = asName(userOrName);
    if (!name) return Promise.reject(new Error('缺少用户名'));
    return withLock(async () => {
      const state = await inspect(name);
      if (state.exists) {
        try {
          await run(['rm', '-f', containerName(name)]);
        } catch (err) {
          throw dockerError(err);
        }
      }
      if (deleteData) fs.rmSync(tenantDir(name), { recursive: true, force: true });
      return { removed: state.exists };
    });
  }

  async function tenantStatus(userOrName) {
    const name = asName(userOrName);
    if (!name) throw new Error('缺少用户名');
    return inspect(name);
  }

  return {
    config,
    ensureNetwork,
    allocatePort,
    ensureTenant,
    reprovisionTenant,
    startTenant,
    stopTenant,
    restartTenant,
    removeTenant,
    tenantStatus,
    containerName,
    tenantDir,
    withLock,
    run,
  };
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    timeout,
  ]);
}

/**
 * 开通/重建并更新用户状态；失败时写入 status='error' 与脱敏 last_error。
 * 网关 API 与 CLI 共用。
 */
export async function provisionAndApprove({
  config,
  store,
  provisioner,
  name,
  actor = 'system',
  action = 'approve',
  recreate = false,
}) {
  let result;
  try {
    const op = recreate ? provisioner.reprovisionTenant(name) : provisioner.ensureTenant(name);
    result = await withTimeout(op, config.provisionTimeoutMs, 'Docker 操作超时');
  } catch (err) {
    const msg =
      redactSecrets((err && err.message) || '工作区开通失败', [config.gatewayAuthSecret, config.sharedServiceToken]).slice(0, 400) ||
      '工作区开通失败';
    const failed = store.updateUser(name, {
      status: 'error',
      last_error: msg,
      container_name: provisioner.containerName(name),
    });
    store.audit(actor, `${action}_failed`, name, msg);
    return { ok: false, error: msg, user: failed };
  }

  const current = store.getUser(name);
  const user = store.updateUser(name, {
    status: 'approved',
    container_name: result.container,
    tenant_port: result.port,
    last_error: null,
    approved_at: (current && current.approved_at) || new Date().toISOString(),
  });
  store.audit(actor, action, name, `port=${result.port}`);
  return { ok: true, user };
}
