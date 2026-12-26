import path from 'node:path';

/** 内网证书同步脚本访问的注册表主机名（只允许通过本机隧道访问）。 */
export const REGISTRY_HOST = 'registry.suance.internal';

export const DEFAULT_SESSION_TTL_SEC = 7 * 24 * 3600;

const REGISTRATION_MODES = new Set(['approval', 'open', 'closed']);

function intValue(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number.parseInt(String(raw), 10);
  return Number.isFinite(n) ? n : fallback;
}

function boolValue(raw, fallback) {
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off' || s === '') return false;
  return fallback;
}

function prefixValue(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const prefixed = s.startsWith('/') ? s : `/${s}`;
  const out = prefixed.replace(/\/+$/, '');
  if (!/^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(out)) {
    throw new Error('PUBLIC_PREFIX 格式无效（例如 /huawei）');
  }
  return out;
}

/**
 * 从环境变量读取网关配置。
 * 注意：返回对象包含 GATEWAY_AUTH_SECRET / SHARED_SERVICE_TOKEN，任何地方都不得整对象打印或序列化输出。
 */
export function loadConfig(env = process.env) {
  const baseDomain = String(env.BASE_DOMAIN || 'example.com').trim().toLowerCase().replace(/^\.+/, '');
  const portalHost = String(env.PORTAL_HOST || `app.${baseDomain}`).trim().toLowerCase();
  const publicPrefix = prefixValue(env.PUBLIC_PREFIX);
  const publicHost = String(env.PUBLIC_HOST || baseDomain).trim().toLowerCase();
  const gatewayAuthSecret = typeof env.GATEWAY_AUTH_SECRET === 'string' ? env.GATEWAY_AUTH_SECRET : '';

  if (gatewayAuthSecret.length < 16) {
    throw new Error('GATEWAY_AUTH_SECRET 未设置或过短（至少 16 位，建议 32 位以上随机字符串）');
  }
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(baseDomain)) {
    throw new Error('BASE_DOMAIN 格式无效');
  }
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(portalHost)) {
    throw new Error('PORTAL_HOST 格式无效');
  }
  if (publicPrefix && !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(publicHost)) {
    throw new Error('PUBLIC_HOST 格式无效');
  }

  const registrationMode = String(env.REGISTRATION_MODE || 'approval').trim().toLowerCase();
  if (!REGISTRATION_MODES.has(registrationMode)) {
    throw new Error(`REGISTRATION_MODE 无效：${registrationMode}（可选 approval | open | closed）`);
  }

  const portBase = intValue(env.PORT_BASE, 32100);
  const portEnd = intValue(env.PORT_END, 32999);
  if (portBase < 1024 || portEnd > 65535 || portBase > portEnd) {
    throw new Error('PORT_BASE / PORT_END 范围无效');
  }

  const stateDir = path.resolve(env.STATE_DIR || '/var/lib/suance/gateway');
  const tenantsRoot = path.resolve(env.TENANTS_ROOT || '/var/lib/suance/tenants');

  return Object.freeze({
    port: intValue(env.PORT, 3100),
    host: String(env.HOST || '127.0.0.1'),
    stateDir,
    tenantsRoot,
    dbPath: path.join(stateDir, 'portal.db'),
    tenantImage: String(env.TENANT_IMAGE || 'suance-tenant:latest'),
    dockerNetwork: String(env.DOCKER_NETWORK || 'suance-net'),
    portBase,
    portEnd,
    baseDomain,
    portalHost,
    publicHost,
    publicPrefix,
    gatewayAuthSecret,
    registrationMode,
    // 默认在 BASE_DOMAIN 前加点以便 Cookie 在门户与所有租户子域共享；显式设为空串则不输出 Domain。
    cookieDomain: env.COOKIE_DOMAIN === undefined ? `.${baseDomain}` : String(env.COOKIE_DOMAIN),
    cookieSecure: boolValue(env.COOKIE_SECURE, true),
    sharedLibraryUrl: String(env.SHARED_LIBRARY_URL || 'http://127.0.0.1:4101'),
    sharedLibraryAdminUrl: String(env.SHARED_LIBRARY_ADMIN_URL || ''),
    sharedProductsUrl: String(env.SHARED_PRODUCTS_URL || 'http://library-service:4101/v1/products'),
    sharedDocsUrl: String(env.SHARED_DOCS_URL || 'http://127.0.0.1:4102'),
    sharedDocsAdminUrl: String(env.SHARED_DOCS_ADMIN_URL || 'http://127.0.0.1:4102'),
    sharedBrowserUrl: String(env.SHARED_BROWSER_URL || 'http://suance-browser:4103'),
    sharedServiceToken: String(env.SHARED_SERVICE_TOKEN || ''),
    sharedAdminToken: String(env.SHARED_ADMIN_TOKEN || ''),
    tenantUid: intValue(env.TENANT_UID, 1000),
    tenantGid: intValue(env.TENANT_GID, 1000),
    dockerBin: String(env.DOCKER_BIN || 'docker'),
    tenantMemory: String(env.TENANT_MEMORY || '320m'),
    tenantCpus: String(env.TENANT_CPUS || '0.5'),
    tenantPidsLimit: intValue(env.TENANT_PIDS_LIMIT, 64),
    provisionTimeoutMs: intValue(env.PROVISION_TIMEOUT_MS, 45000),
    tenantStartTimeoutMs: intValue(env.TENANT_START_TIMEOUT_MS, 20000),
    tenantIdleStopSec: intValue(env.TENANT_IDLE_STOP_SEC, 3600),
    tenantIdleCheckSec: intValue(env.TENANT_IDLE_CHECK_SEC, 60),
    tenantSearchMaxCalls: intValue(env.TENANT_SEARCH_MAX_CALLS, 30),
    tenantSearchMaxRounds: intValue(env.TENANT_SEARCH_MAX_ROUNDS, 8),
    sessionTtlSec: intValue(env.SESSION_TTL_SEC, DEFAULT_SESSION_TTL_SEC),
  });
}
