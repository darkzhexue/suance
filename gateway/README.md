# 算策多租户网关（suance-gateway）

零依赖 Node 26 ESM 服务：**门户** + **租户反向代理** + **Docker 租户开通** + **证书同步注册表**。
只使用 `node:http`、`node:sqlite`、`node:crypto`、`node:fs`、`node:child_process`、`node:path`、`node:url`、`node:net`，无需 `npm install`。

## 架构

```
浏览器 ──HTTPS──> 阿里云边缘 (*.example.com)
                     │  /enabled 供 cert-sync 拉取启用主机列表
                     │  SSH 隧道
                     ▼
             腾讯云 127.0.0.1:3100  suance-gateway
               ├─ Host = app.example.com       → 门户（登录/注册/管理面板）
               ├─ Host = registry.suance.internal       → GET /enabled
               ├─ Host = <user>.example.com    → 校验共享会话后反代到 127.0.0.1:<tenant_port>
               └─ 其他 Host                              → 404
                                                          │
                         Docker: suance-tenant-<name>  ◄──┘  127.0.0.1:<port>:3867
                         (只读根文件系统 / 非 root / 限额；数据目录 <TENANTS_ROOT>/<name> → /data)
```

- 网关只监听 `127.0.0.1:3100`，由阿里云边缘经 SSH 隧道访问；**不要暴露到公网**。
- 会话 Cookie（`suance_session`）设置 `Domain=.example.com`，在门户与所有租户子域间共享；网关校验“会话用户名 === 子域用户名”。
- 租户容器运行在 `suance-net` 网络中、只绑定 `127.0.0.1:<port>:3867`。

## 文件

| 文件 | 说明 |
| --- | --- |
| `server.mjs` | 入口；直接执行时启动网关，同时导出 `createGateway` |
| `lib/config.mjs` | 环境变量加载与校验 |
| `lib/db.mjs` | SQLite（WAL）表结构与数据访问；用户列表查询不含 `salt/hash` |
| `lib/auth.mjs` | scrypt 密码哈希、会话令牌、Cookie、进程内限流器 |
| `lib/provisioner.mjs` | Docker 网络/端口/容器生命周期、错误脱敏、串行互斥、开通并更新状态 |
| `lib/portal.mjs` | 门户单页 HTML（内联 CSS/JS，无外部 CDN，动态字段均转义） |
| `lib/gateway.mjs` | `createGateway()`：路由、门户 API、管理员 API、租户反代、WebSocket 升级隧道 |
| `cli.mjs` | 管理 CLI（与网关共用同一 SQLite，可在线或离线执行） |
| `test/*.test.mjs` | `node --test` 测试（使用临时目录 + 假 docker 脚本，不依赖网络/Docker） |

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `GATEWAY_AUTH_SECRET` | **必填** | 每次部署随机生成（至少 16 位，建议 32+）。传给租户容器的 `GATEWAY_AUTH_SECRET`，并作为 `X-Suance-Gateway` 信任头 |
| `PORT` / `HOST` | `3100` / `127.0.0.1` | 监听地址 |
| `STATE_DIR` | `/var/lib/suance/gateway` | 状态目录，DB 位于 `${STATE_DIR}/portal.db` |
| `TENANTS_ROOT` | `/var/lib/suance/tenants` | 租户数据目录根，挂载为容器 `/data` |
| `TENANT_IMAGE` | `suance-tenant:latest` | 租户镜像 |
| `DOCKER_NETWORK` | `suance-net` | 租户网络（不存在时自动创建） |
| `PORT_BASE` / `PORT_END` | `32100` / `32999` | 租户发布端口范围（仅 127.0.0.1） |
| `BASE_DOMAIN` | `example.com` | 租户子域后缀 |
| `PORTAL_HOST` | `app.${BASE_DOMAIN}` | 门户主机名 |
| `REGISTRATION_MODE` | `approval` | `approval`（需审核）\| `open`（注册即开通）\| `closed`（关闭注册） |
| `COOKIE_DOMAIN` | `.${BASE_DOMAIN}` | 设为空串则不输出 `Domain`（本地/测试用） |
| `COOKIE_SECURE` | `1` | `1/true` 输出 `Secure`；`0` 关闭 |
| `SHARED_LIBRARY_URL` | `http://127.0.0.1:4101` | 透传给租户容器的共享资料库地址（`/v1/items` 完整地址或服务基址） |
| `SHARED_LIBRARY_ADMIN_URL` | 空（回退 `SHARED_LIBRARY_URL`） | 网关宿主机访问共享资料库/产品库的地址（门户管理接口使用；当 `SHARED_LIBRARY_URL` 为容器内地址时设置，如 `http://127.0.0.1:4101`） |
| `SHARED_PRODUCTS_URL` | `http://library-service:4101/v1/products` | 透传给租户容器的共享产品库地址；与 `SHARED_LIBRARY_URL` 同时配置时租户启用协作模式（公共产品/共享资料可写） |
| `SHARED_DOCS_URL` | `http://127.0.0.1:4102` | 透传给租户容器 |
| `SHARED_SERVICE_TOKEN` | 空 | 透传给租户容器；用于读取/协作写入共享服务与网关管理列表；错误信息中自动脱敏 |
| `SHARED_ADMIN_TOKEN` | 空 | 共享文档库/资料库管理令牌（仅网关使用，**不要传给租户容器**）；用于发布/删除共享文档与删除共享资料 |
| `SHARED_DOCS_ADMIN_URL` | `http://127.0.0.1:4102` | 网关宿主机访问 `docs-service` 的地址（用于管理接口与后台列表） |
| `TENANT_UID` / `TENANT_GID` | `1000` / `1000` | 容器运行用户；root 运行时数据目录 chown 到该 UID/GID |
| `DOCKER_BIN` | `docker` | docker 可执行文件；测试可指向 `.mjs` 假 docker |
| `TENANT_MEMORY` / `TENANT_CPUS` / `TENANT_PIDS_LIMIT` | `320m` / `0.5` / `64` | 容器资源限制 |
| `TENANT_IDLE_STOP_SEC` | `3600` | 租户无访问超过该秒数自动 `docker stop`（`0` 关闭）；活跃连接/进行中任务不停止 |
| `TENANT_IDLE_CHECK_SEC` | `60` | 空闲检查间隔（秒） |
| `TENANT_START_TIMEOUT_MS` | `20000` | 唤醒停止的租户容器超时（毫秒） |
| `PROVISION_TIMEOUT_MS` | `45000` | API 等待开通的超时时间（超时标记 error，由管理员重试） |
| `SESSION_TTL_SEC` | `604800` | 会话有效期（7 天） |

启动时会 `process.umask(0o077)` 并创建 `STATE_DIR`、`TENANTS_ROOT`（目录 0700）。

## 启动与首次初始化

```bash
export GATEWAY_AUTH_SECRET="$(node -e 'console.log(require("crypto").randomBytes(32).toString("base64url"))')"
export REGISTRATION_MODE=approval
/opt/compute-hub/current/node gateway/server.mjs          # 监听 127.0.0.1:3100

# 首次创建管理员（会同时开通管理员自己的工作区）
node gateway/cli.mjs create-user admin '<强密码>' --admin
```

建议用 systemd 托管（`Restart=always`，`EnvironmentFile=` 存放 `GATEWAY_AUTH_SECRET`，权限 0600），并让网关只监听回环地址、由 SSH 隧道转发。网关启动时**不会**自动重建或启动已有租户容器；镜像升级或异常修复用 `reprovision`。

## 路由与 `/enabled`（证书同步）

- `Host: registry.suance.internal` + `GET /enabled` → 返回 JSON 数组：
  `["app.example.com", "<approved 用户>.example.com", ...]`
  （仅 `status = 'approved'` 的用户；`pending/disabled/error` 不在列表里）。该主机名其他路径返回 404；其他主机不会返回该列表。
- 门户主机：`/` 返回门户 HTML，`/api/*` 为门户 API。
- 租户主机：`^([a-z][a-z0-9-]{1,19})\.${BASE_DOMAIN}$`。
  - 未登录/会话不属于该子域/状态不是 `approved`：API（`/api*`、`/healthz`、非 GET/HEAD）返回 `401` JSON；页面请求 `302` 到 `https://${PORTAL_HOST}/?next=<原路径+查询>`。
  - `/logout`（GET/POST）：删除会话、清除 Cookie、`302` 到门户 `/`。
  - 管理员也不能访问他人租户（必须会话用户名与子域一致）。
- 其他 Host：404。

## 代理行为

转发到 `127.0.0.1:<tenant_port>`，保留方法、路径、查询、请求体（流式 pipe，不缓冲 SSE/大文件），并注入：

| 请求头 | 值 |
| --- | --- |
| `Host` | 原始租户主机名（如 `alice.example.com`），使租户应用的同源校验通过 |
| `X-Suance-Gateway` | `GATEWAY_AUTH_SECRET` |
| `X-Suance-User` | 会话用户名（= 子域） |
| `X-Forwarded-For` | 原有值 + 隧道对端地址（追加） |
| `X-Forwarded-Host` | 租户主机名 |
| `X-Forwarded-Proto` | `https` |

- 所有来自客户端的 `X-Suance-*` 头在转发前被剥离（防伪造）。
- `Set-Cookie` 等上游响应头原样保留；上游不可达返回 502（API 为 JSON，页面为文本）。
- 客户端断开时销毁上游请求（SSE 长连接不会泄漏）。
- 支持基础 WebSocket `upgrade` TCP 隧道（同样做会话校验与信任头注入）。

## 门户与 API

门户为单页内联 HTML/CSS/JS：登录、注册（`closed` 时隐藏）、工作区卡片、管理员面板（用户列表/审核/禁用/启用/重新开通/重启/停止/启动/重置密码/创建用户/邀请码/审计日志/全部租户文档/共享文档库/公共产品库（列表、版本、隐藏、恢复、删除）/共享资料库（列表、删除））。

**CSRF 规则**：门户写操作（`POST/PATCH/DELETE /api/*`）必须带 `Content-Type: application/json`，且 `Origin`（或 `Referer`）主机必须等于 `PORTAL_HOST`；否则 403/415。浏览器 `fetch` 同源 POST 会自动带 `Origin`；脚本调用管理员 API 时需手动加 `-H "Origin: https://${PORTAL_HOST}" -H "Content-Type: application/json"`。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/me` | 当前会话用户 + 工作区信息；未登录 401 |
| `POST /api/login` | `{name,password}` → `{ok:true,user:{name,role,status,workspaceUrl}}`；`pending/disabled/error` 返回 403 + 中文提示；10 次失败/10 分钟（IP+账号），成功清零 |
| `POST /api/register` | `{name,password,invite?}`。`closed`→403；`approval`→创建 `pending`；`open`→尝试开通，成功 `approved`，失败 `error`+`last_error`；带有效邀请码（非 closed）可自动通过并开通。每 IP 20 次/10 分钟 |
| `POST /api/logout` | 删除会话并清除 Cookie |
| `GET /api/admin/users` | 用户列表（无 `salt/hash`） |
| `POST /api/admin/users` | `{name,password,role}` 创建并开通；开通失败时 `user.status='error'` 且带 `error` |
| `POST /api/admin/users/:name/action` | `{action, password?}`，见下表 |
| `GET /api/admin/audit?limit=100` | 审计日志（最多 500 条） |
| `GET/POST /api/admin/invites` | 列出 / 生成邀请码（`{hours}` 1–2160，默认 72） |
| `GET /api/admin/shared-products` | 公共产品库列表（含隐藏；`{products}`），代理 library-service `GET /v1/products?includeHidden=1` |
| `POST /api/admin/shared-products` | 保存共享产品（产品对象 + 可选 `baseVersion`）；成功 `{ok:true,product}`；版本冲突 409 `{ok:false,error:"版本冲突：该产品已被其他租户修改",item?}`；写审计 `save-shared-product` |
| `POST /api/admin/shared-products/delete` | `{id, restore?}` 软删除（隐藏）共享产品，`restore:true` 时改为恢复；写审计 |
| `POST /api/admin/shared-products/restore` | `{id}` 恢复共享产品；写审计 `restore-shared-product` |
| `GET /api/admin/shared-products/:id/versions` | 公共产品版本历史（`{versions}`），含快照与操作者 |
| `GET /api/admin/shared-sources` | 共享资料库列表（含隐藏；`{sources}`），代理 library-service `GET /v1/items?includeHidden=1&limit=500` |
| `POST /api/admin/shared-sources/delete` | `{id}` 删除共享资料（配置 `SHARED_ADMIN_TOKEN` 时硬删除，否则软删除）；写审计 `delete-shared-source` |

管理员动作：

| action | 行为 |
| --- | --- |
| `approve` | 确保容器/端口并置为 `approved`（`disabled` 时 409） |
| `reject` | 仅允许 `pending`：删除用户及其会话 |
| `disable` | 置 `disabled`、删除会话、停止容器（停止失败记入 `last_error` 并返回 `warning`） |
| `enable` | 启动/创建容器并置 `approved` |
| `reprovision` | `docker rm -f` 后重建容器（保留端口与数据目录）；成功 `approved`，失败 `error` |
| `restart` / `stop` / `start` | 对容器执行对应操作，不改用户状态 |
| `reset-password` | 校验新密码、更新哈希、注销该用户所有会话 |

租户容器启动失败时动作返回 `502` + `{ok:false,error,user}`，`error` 已脱敏，用户状态为 `error`，可再次 `approve`/`reprovision` 重试。不能禁用当前登录的管理员账号。

用户状态：`pending`（待审核）→ `approved`（正常）↔ `disabled`（禁用）；开通失败为 `error`（带 `last_error`）。仅 `approved` 可登录、可代理、进入 `/enabled`。

## 租户开通

`ensureTenant` / `reprovision` 在进程内互斥串行执行：

1. 建数据目录 `${TENANTS_ROOT}/<name>`（0700；root 运行时 chown 给 `TENANT_UID:TENANT_GID`）。
2. `docker network inspect suance-net`，不存在则 `docker network create`。
3. 分配端口：已有 `tenant_port` 复用；否则从 `PORT_BASE..PORT_END` 选 DB 未占用且本地 bind 测试空闲的端口，原子写入 DB。
4. `docker inspect` 判断容器：存在且运行 → 直接复用；存在但停止 → `docker start`；不存在 → `docker run`。
5. 容器参数（节选）：
   `--restart unless-stopped --network suance-net -p 127.0.0.1:<port>:3867 --memory 320m --cpus 0.5 --pids-limit 64 --read-only --tmpfs /tmp:rw,size=64m,mode=1777 --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 -v <dir>:/data`
   环境变量：`DATA_DIR=/data`、`NODE_ENV=production`、`HOST=0.0.0.0`、`PORT=3867`、`GATEWAY_AUTH_SECRET`、`TENANT_USER=<name>`、`SHARED_LIBRARY_URL`、`SHARED_PRODUCTS_URL`、`SHARED_DOCS_URL`、`SHARED_SERVICE_TOKEN`、`NODE_OPTIONS=--max-old-space-size=192`。

Docker 错误信息会先脱敏（替换密钥值与 `KEY=value` 形式）再写入 `last_error`/审计/响应，不会输出完整环境变量。注意 `docker run -e` 会使密钥短暂出现在宿主机进程参数中（规范要求，需宿主机 shell 权限才能看到）。

## CLI

```bash
node cli.mjs create-user <name> <password> [--admin]   # 创建并开通
node cli.mjs approve <name>                            # 审核通过 / 重试开通
node cli.mjs disable <name>                            # 禁用并停止容器
node cli.mjs enable <name>                             # 启用并启动/确保容器
node cli.mjs reprovision <name>                        # 重建容器（保留数据与端口）
node cli.mjs reset-password <name> <password>          # 重置密码并注销会话
node cli.mjs create-invite [--hours N]                 # 生成邀请码（默认 72 小时）
node cli.mjs list                                      # 用户列表（无凭据）
```

CLI 读取与网关相同的环境变量（至少 `GATEWAY_AUTH_SECRET`、`STATE_DIR`、`TENANTS_ROOT`），通过 SQLite WAL 与运行中的网关共享数据。不打印密码、会话令牌或 `GATEWAY_AUTH_SECRET`。

## 测试

```bash
node --test test/*.test.mjs
```

- 使用临时 `STATE_DIR`/`TENANTS_ROOT`、假 docker 脚本（`DOCKER_BIN` 指向 `.mjs`，记录参数并模拟容器状态）和本地假租户 HTTP 服务，无需 Docker/网络。
- 覆盖：注册审核流程、通过→开通、登录/Cookie 属性、CSRF、管理员权限、租户反代注入与伪造头剥离、128KB 二进制体、SSE 流式与客户端中断、跨租户隔离（含管理员）、禁用/启用/重建/重启/停启/重置密码/拒绝、邀请码、开通失败与密钥脱敏、限流、`/enabled`、`open`/`closed` 模式、CLI（离线/在线）、自定义域名与门户主机。

## Stage 0 注意事项

- 限流器为单进程内存实现，多实例部署需改用共享存储。
- 网关信任 `X-Forwarded-For` 第一项作为客户端 IP（仅因只监听本机隧道）；账号维度限流不依赖该值。
- 会话为服务端随机令牌（DB 存储），未做设备管理；重置密码/禁用会注销该用户全部会话。
- 管理员重置自己密码后会立即退出登录，需重新登录。
- 保留名：`app/registry/www/api/mail/root/suance`（不能被注册/创建）；`admin` 不在保留名单中（不与任何主机冲突），可被 CLI/管理员创建为管理员账号或作为普通用户名使用，建议部署后先用 CLI 创建 `admin` 管理员避免被他人占用该名字。
