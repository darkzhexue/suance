# 算策（Suance）· 多租户 AI 研究与文档工作台

算策是一套基于 **DeepSeek Harness（DSH）** 内核的多租户 AI 工作台：每个用户拥有独立容器、独立数据卷和独立的 DeepSeek API Key；管理员通过门户审核用户、生成邀请码和重建租户。内置政企销售流程、华为计算产品库、文档画布、PPT/Word/Excel 导出、联网检索和插件管理。

前端是零构建的单页应用（原生 ESM + CSS），后端是 Node.js 26 ESM，无额外运行时框架依赖。支持通过网关把多个租户隔离在同一域名下（子域模式或路径模式）。

> 本项目基于公开可用的 `@deepseek-ai/*` npm 包（MIT）构建。模型推理通过用户自己的 DeepSeek API Key 调用；本仓库不包含任何 API Key、管理员密码或线上数据。

## 功能

- **多租户网关与门户**：注册/审核/邀请码、角色权限、会话 Cookie、登录限流、审计日志；按用户名路由到各自租户容器。
- **每租户独立容器**：只读根文件系统、非 root、cap-drop ALL、内存/CPU/PID 限额；数据持久化在宿主机独立目录并挂载为 `/data`。空闲超过 1 小时（可配置）自动停止容器释放内存，下次登录/访问自动唤醒并在前端提示“工作区正在启动，请稍后…”。
- **DSH 对话内核**：流式回答、思考链展示（可折叠）、工具调用链、长期记忆、技能加载、单文件插件安装、DSH Market 社区插件目录。
- **文档工作台**：Markdown 编辑、版本历史、差异对比、PPT/Word/Excel/Markdown 导出、PPT 商务版式（行动标题、图表、时间线、卡片、讲者备注）。
- **业务工具**：产品库与配置/对比计算、政企商机跟进、资料采集与检索。
- **联网检索与 Ultra 长程模式**：优先使用 DeepSeek 原厂 Search API（直接复用模型 API Key），失败时回退 Brave / Bing / 360。普通模式按需检索并设 30 次调用/8 个检索轮次的安全熔断；**Ultra 模式**取消模型步数、工具调用与联网检索次数上限，适合多阶段长程任务，并有专属说明与样式。
- **资料库收录工具**：对话中可用 `save_source` 把检索到的权威资料（官方规格、性能基线、价格/政策、原文摘录）直接写入租户资料库；同一 URL 再次保存会更新已有卡片，不占用长期记忆，随后可在资料库页面、对话引用和 `library_search` 中检索。
- **动态网页浏览器兜底**：`open_source` 先做静态 HTTP/PDF 提取；正文过少、SPA 空壳或来源站 403 时自动调用共享 `browser-service`，用无头 Chrome 渲染后提取可见正文。每个渲染请求单独启动 Chromium 进程、用完立即关闭释放，不同对话不共享进程/Cookie；未配置浏览器服务时保持原静态路径。
- **自动上下文压缩**：接入官方 DSH `dsh-token-meter` + `dsh-compaction-basic`，上下文达到窗口 60% 自动摘要较早历史并保留近期对话，压缩请求计入账单。
- **账单**：每条回答下方显示本次 tokens（M）与 DeepSeek 官方标价估算人民币，对话末尾显示累计；按高峰/空闲时段计价（缓存命中/未命中/输出）。
- **共享产品库与共享资料库（纯 MD 完整资料）**：`suance-library` v3 共享数据服务，公共产品库 116 条基础产品 + 共享资料库由所有租户共同编辑；每条资料可保存最多 200,000 字符的完整 Markdown 正文（`content_md`），列表只取元数据、详情按需读全文、搜索覆盖完整正文；保存带版本/操作人/历史版本，乐观锁冲突 409，删除软隐藏；`save_source` 支持完整内容、`library_search` 全文检索、`library_read` 读取全文；前端资料库支持完整 MD 渲染/编辑/下载 `.md`/全文检索/“爬到本地保存”（`/api/sources/:id/crawl` 静态+浏览器抓取生成 MD），管理门户可查看公共产品/共享资料版本、隐藏恢复/删除。原有镜像产品目录仅作共享服务不可用兜底。
- **轻量记忆系统**：每租户本地 `DATA_DIR/memory.db`，含运行时记忆（每轮按重要度/预算注入）、项目档案（Markdown/标签/关键词检索/修订恢复）、记忆空间（本地空间/条目/检索）；每条独立开关 + 重要度（高/中/低），模块总开关；旧 `memory.md` 自动迁移；对话回答下方显示“本回合记忆”并可“存入记忆”；前端“记忆系统”5 页签（含复用现有技能开关的技能管理）。
- **共享文档库**：租户可在文档画布或文档中心把自有文档发布到共享文档库，其他租户只读可见并可复制为草稿；管理员可在门户查看所有租户的本地文档与共享文档库，并可删除共享文档。
- **一键开通/重建**：`cli.mjs` 可创建用户、审核、禁用/启用、重建容器与重置密码。

## 目录结构

```
gateway/                 零依赖多租户网关、门户、CLI 与测试（Node 26 ESM）
  lib/config.mjs         环境变量与配置
  lib/gateway.mjs        路由、门户 API、管理员 API、租户反向代理
  lib/portal.mjs         门户单页（登录/注册/用户管理）
  lib/provisioner.mjs    Docker 容器、端口、数据目录、限额
  cli.mjs                管理 CLI
shared/
  docs-service/          共享文档库服务（SQLite，版本历史，读/管理 API）
  library-service/       共享数据服务：公共产品库 + 共享资料库（SQLite，协作读写/版本/审计）
  browser-service/       动态网页无头浏览器渲染兜底（每次请求独立 Chromium 进程）
tenant-app/              单用户容器版算策应用（Express + DSH 内核 + 前端）
  server.mjs             HTTP 服务、鉴权、状态接口、文档/对话
  lib/                   模型、流式对话、检索、附件、文档生成、共享 feed 等
  plugins/               DSH 工具插件（对话工具、业务工具）
  public/                前端（原生 ESM）
  .dsh/skills/           内置技能
  catalog/               产品与阶段模板
deploy/                  Dockerfile、Compose、systemd、构建脚本、环境变量示例
seed/                    旧版 hub.db 迁移脚本（示例数据库不随仓库分发）
```

## 快速验证（本地）

要求：Node.js ≥ 26（网关与共享服务使用 `node:sqlite`）。

```bash
# 网关（零依赖，无需 npm install）
cd gateway && node --test test/*.test.mjs

# 共享服务（零依赖）
cd shared/docs-service && node --test test/*.mjs
cd shared/library-service && node --test test/*.mjs

# 租户应用
cd tenant-app && npm ci --ignore-scripts && node --test test/*.test.mjs
# 本机预览（单实例模式，无需登录也可在回环地址预览）
npm start    # http://127.0.0.1:3867/
```

也可以直接 `cd tenant-app && node server.mjs` 以单实例方式运行，不启用网关/共享服务时与原版功能一致。

## 多租户部署（Docker + 网关）

### 1. 准备基础镜像

在 Linux x86_64 上准备 Node.js 26 二进制，放到 `deploy/node`，然后构建基础镜像：

```bash
cp /path/to/node-v26-linux-x64/bin/node deploy/node
docker build -f deploy/Dockerfile.base -t suance-node:26 deploy/
# 准备租户应用依赖（生产环境建议只装运行依赖）
cd tenant-app && npm ci --ignore-scripts --omit=dev
```

### 2. 构建应用镜像

`deploy/build-images.sh` 会构建共享服务与租户镜像：

```bash
# 浏览器服务依赖（playwright-core；生产可放在持久目录复用）
mkdir -p /opt/suance-platform/browser-deps
cp shared/browser-service/package*.json /opt/suance-platform/browser-deps/
(cd /opt/suance-platform/browser-deps && npm ci --omit=dev --ignore-scripts)
# 服务器上或任意 Linux 机器上，REL_DIR 指向仓库根目录
BUILD_ROOT=/tmp/suance-build NODE_MODULES_DIR=$PWD/tenant-app/node_modules \
  BROWSER_NODE_MODULES_DIR=/opt/suance-platform/browser-deps/node_modules \
  bash deploy/build-images.sh "$PWD" latest
```

脚本产出 `suance-tenant:latest`、`suance-library:latest`、`suance-docs:latest`、`suance-browser:latest`。
浏览器镜像基于 `suance-node:26` 并安装 Google Chrome，体积约 1.5GB；`BROWSER_NODE_MODULES_DIR` 未设置时回退到 `shared/browser-service/node_modules`。
生产环境可用 `BUILD_ROOT=/opt/suance-platform`（默认值）。

### 3. 配置环境变量

复制 `deploy/suance-platform.env.example` 为 `/etc/suance-platform.env`（权限 `0600`），至少修改：

- `GATEWAY_AUTH_SECRET`：随机 32+ 字节；网关与租户容器之间的信任头，不要在租户间共享。
- `SHARED_SERVICE_TOKEN`：租户读取共享内容使用。
- `SHARED_ADMIN_TOKEN`：共享服务管理令牌，仅宿主机/网关/运维持有，**不要传给租户容器**。
- `BASE_DOMAIN` / `PORTAL_HOST`：子域模式使用，例如 `example.com` / `app.example.com`。
- 路径模式：设置 `PUBLIC_HOST=example.com` 与 `PUBLIC_PREFIX=/suance`，并设 `COOKIE_DOMAIN=`（空）让 Cookie 跟随主机。
- `SHARED_DOCS_URL=http://docs-service:4102/v1/docs`、`SHARED_LIBRARY_URL=http://library-service:4101/v1/items` 是容器网络内地址。

> 把 `SHARED_ADMIN_TOKEN` 和 `GATEWAY_AUTH_SECRET` 视为密码：不要写进代码库、日志或浏览器页面。

### 4. 启动共享服务

```bash
cd deploy
docker compose --env-file /etc/suance-platform.env -f compose.shared.yml up -d
curl -sS http://127.0.0.1:4101/healthz
curl -sS http://127.0.0.1:4102/healthz
curl -sS http://127.0.0.1:4103/healthz
```

数据卷默认在 `/var/lib/suance/shared/library` 与 `/var/lib/suance/shared/docs`，请纳入备份。

### 5. 启动网关并创建管理员

```bash
# 建议用 systemd 托管，EnvironmentFile=/etc/suance-platform.env，权限 0600
cd gateway
sudo bash -c 'set -a; . /etc/suance-platform.env; set +a; exec node cli.mjs create-user admin "<强密码>" --admin'
sudo bash -c 'set -a; . /etc/suance-platform.env; set +a; exec node server.mjs'
```

网关默认监听 `127.0.0.1:3100`。生产环境请放在 TLS 反向代理（如 Nginx/Caddy）之后，并把 `Host` 透传给网关。
路径模式可在反代中把 `/suance/` 前缀转发到网关，参考 `gateway/README.md` 与 `deploy/`。

### 6. 通过 Compose 管理租户

管理员在门户或 `cli.mjs` 创建/审核用户时，网关通过 Docker 自动创建 `suance-tenant-<name>` 容器，数据目录位于 `TENANTS_ROOT/<name>`，容器端口只绑定 `127.0.0.1:32100-32999`。

常用命令：

```bash
cd gateway
sudo bash -c 'set -a; . /etc/suance-platform.env; set +a; exec node cli.mjs list'
sudo bash -c 'set -a; . /etc/suance-platform.env; set +a; exec node cli.mjs reprovision admin'
```

升级租户镜像后执行 `reprovision <name>`；数据卷保留，用户需重新登录会话之外的状态不受影响。

## 共享文档库与发布

`shared/docs-service` 是独立 SQLite 服务，保存当前文档和完整版本历史：

- 租户读接口：`GET /v1/docs`（`X-Suance-Service`）
- 管理接口（仅宿主机/网关持有 `SHARED_ADMIN_TOKEN`）：`POST /admin/docs`、`DELETE /admin/docs/:id`、`GET /admin/docs/:id/versions`

租户应用通过 `tenant-app/lib/shared.mjs` 定时拉取只读内容，并在“文档中心/我的文档”里标记为共享只读，可复制为本地草稿。

**发布到共享文档库**：租户在画布或文档中心点击“发布共享”，填写当前已保存的文档；网关校验登录会话与同源请求后，以 `SHARED_ADMIN_TOKEN` 调用 `docs-service` 的 `/admin/docs`，共享文档 ID 形如 `share:<租户名>:<本地文档ID>`，重复发布会追加版本。其他租户在刷新后（共享 feed 默认 10 秒 TTL，也可调用 `POST /api/shared/refresh` 立即刷新）即可在共享文档中只读查看。

租户容器不持有 `SHARED_ADMIN_TOKEN`，也不能直接写入共享库。管理员登录门户后，可在“管理面板 → 全部租户文档”查看每个租户工作区的本地文档（含未共享文档），在“共享文档库”查看并删除已发布文档。

## 安全与运维注意事项

- 网关默认只监听回环地址；不要把 3100、4101、4102、4103 或租户端口直接暴露公网。
- `browser-service` 无数据卷、只读根文件系统、`cap_drop ALL`、默认 640m 内存 / 256 pids，每次请求单独启动 Chromium 并在返回前关闭；主文档、跳转和子资源都做公网 IPv4 校验，拒绝内网、回环、元数据地址与 `file://`，不携带登录态。
- `GATEWAY_AUTH_SECRET`、`SHARED_SERVICE_TOKEN`、`SHARED_ADMIN_TOKEN`、管理员密码不要进入 Git、日志或客户端。
- 每个租户的 `DATA_DIR/provider.json` 保存用户自己的模型 Key，权限 600；备份同等级保护。
- 租户容器只读根文件系统、非 root、cap-drop ALL、`no-new-privileges`，默认内存 320m / 0.5 CPU / 64 pids；按机器容量调整。
- 生产请启用 HTTPS 和 `COOKIE_SECURE=1`，限制 SSH/管理入口来源，并定期备份 `/var/lib/suance`、共享服务数据卷和数据库。
- 不要在生产环境使用默认密码；首次部署后立即修改管理员密码并签发新邀请码。

## 许可

MIT，详见 [LICENSE](./LICENSE)。第三方依赖与嵌入使用的 `@deepseek-ai/*` 包遵循其各自许可（MIT）；产品目录中引用的公开资料与商标归原权利人所有。
