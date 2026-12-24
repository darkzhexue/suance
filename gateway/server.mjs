#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGateway } from './lib/gateway.mjs';

export { createGateway };

const invokedDirectly =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (invokedDirectly) {
  main().catch((err) => {
    console.error(`[gateway] 启动失败: ${err && err.message ? err.message : err}`);
    process.exit(1);
  });
}

async function main() {
  process.umask(0o077);
  const gw = createGateway();
  const addr = await gw.listen();
  console.log(
    `[gateway] 监听 http://${addr.host}:${addr.port} | 门户 https://${gw.config.portalHost} | ` +
      `租户域 *.${gw.config.baseDomain} | 注册模式 ${gw.config.registrationMode}`,
  );

  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`[gateway] 收到 ${signal}，正在关闭…`);
    try {
      await gw.close();
    } catch {
      /* 忽略关闭错误 */
    }
    process.exit(0);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}
