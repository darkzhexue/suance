# 共享服务（library-service / docs-service / browser-service）

多租户「算策」部署里，各租户容器各用自己的私有数据卷运行 compute-studio。共享资料**不能**做成一个大家共同挂载、共同写入的 SQLite 文件；改成两个独立服务，各自持有自己的 SQLite 数据库（以及可选的附件目录），在 Docker 内网通过 HTTP 提供读写接口，租户容器只做客户端。

```
tenant container ──HTTP──> library-service  (PORT 4101, DATA_DIR/library.db)
                 └─HTTP──> docs-service     (PORT 4102, DATA_DIR/docs.db)
```

两个服务都是零依赖 Node 26 ESM，只用内置模块：`node:http`、`node:sqlite`、`node:crypto`、`node:fs`、`node:path`、`node:url`。

## 目录

- `library-service/` — 共享研究资料库（`sources` 风格条目 + 版本审计）
- `docs-service/` — 共享已发布文档库（`docs` + 每次发布的 `doc_versions`）
- `browser-service/` — 动态网页渲染兜底（`playwright-core` + 系统 Chrome；每次渲染请求独立 Chromium 进程，用完释放）；详见 `browser-service/README.md`
- `../seed/` — 旧版 `hub.db` 导入脚本与测试

## 通用约定

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | 容器内监听地址；本机测试/只走 loopback 时可设 `127.0.0.1` |
| `PORT` | library `4101` / docs `4102` | 监听端口 |
| `DATA_DIR` | `/data` | 数据目录，不存在会自动创建；数据库文件为 `library.db` / `docs.db` |
| `ADMIN_TOKEN` | 空 | 管理写接口令牌。**为空时所有管理接口直接 403**，不会降级为开放写 |
| `SERVICE_TOKEN` | 空 | 租户读接口令牌。**为空时读接口不校验**；设置后读接口必须带 `X-Suance-Service: <SERVICE_TOKEN>` |
| `BODY_LIMIT` | `1048576`（1 MiB） | 请求体字节上限，超过返回 413（可选，一般不用设） |

`ADMIN_TOKEN` 和 `SERVICE_TOKEN` 建议用不同的随机长字符串。`GET /healthz` 永远不鉴权。

### 鉴权

- **租户读接口**（`GET /v1/...`）：当 `SERVICE_TOKEN` 非空时，必须带请求头
  `X-Suance-Service: <SERVICE_TOKEN>`；缺失或错误返回 `401 {"error":"unauthorized"}`。
- **管理接口**（`/admin/...`）：`ADMIN_TOKEN` 为空 → `403 {"error":"admin disabled"}`；
  配置了但请求未带或带错 → `401 {"error":"unauthorized"}`。可用以下任一方式：
  - `Authorization: Bearer <ADMIN_TOKEN>`
  - `X-Admin-Token: <ADMIN_TOKEN>`

### 统一 HTTP 行为

- 响应均为 JSON（`Content-Type: application/json; charset=utf-8`），`Cache-Control: no-store`，`X-Content-Type-Options: nosniff`。
- 请求体必须是 JSON 对象；畸形 JSON → `400 {"error":"invalid JSON"}`；数组/null → 400。
- 超过 `BODY_LIMIT` → `413 {"error":"request body too large"}`。
- 未知路径 → `404 {"error":"not found"}`；路径存在但方法不对 → `405` 并带 `Allow` 响应头。
- 内部错误统一返回 `500 {"error":"internal error"}`，不向客户端泄露堆栈或 SQL 细节。
- 数据库：SQLite WAL 模式 + `busy_timeout=5000` + `foreign_keys=ON`；所有写操作在 `BEGIN IMMEDIATE` 事务中完成（或单条原子 `DELETE`，带外键级联）。SQL 全部参数化。
- 字符串长度按 JS 字符串长度（UTF-16 码元）限制；所有写接口都会校验字段类型与长度。
- 每个服务导出 `createService(options)` 工厂，方便测试用临时目录 + 临时端口（`listen(0, '127.0.0.1')`）启动，`close()` 优雅关闭并关闭数据库。直接 `node server.mjs` 时才按环境变量启动，SIGTERM/SIGINT 优雅退出。

## 快速启动

```bash
# 终端 1：资料库
DATA_DIR=./data/library PORT=4101 ADMIN_TOKEN=change-me SERVICE_TOKEN=change-me-too \
  node shared/library-service/server.mjs

# 终端 2：文档库
DATA_DIR=./data/docs PORT=4102 ADMIN_TOKEN=change-me SERVICE_TOKEN=change-me-too \
  node shared/docs-service/server.mjs
```

Docker 内网部署时把两个服务的 `DATA_DIR` 挂到各自独立的持久卷，只 `expose` 端口（不要映射到公网），租户容器通过服务名访问，例如 `http://library-service:4101`、`http://docs-service:4102`。

## 种子导入（旧版 hub.db）

`seed/import-legacy.mjs` 读取旧版 compute-studio 的 `hub.db`（只读打开），把 `space='real'` 的 `docs` 和 `sources` 通过管理接口导入上面两个服务，可重复执行（幂等）。详见 [`../seed/README.md`](../seed/README.md)。

```bash
ADMIN_TOKEN=change-me node seed/import-legacy.mjs \
  --hub /path/to/legacy/hub.db \
  --library-url http://127.0.0.1:4101 \
  --docs-url http://127.0.0.1:4102 \
  --dry-run
```

## 测试

每个目录内零外部依赖、不访问外网（只用本机临时端口）：

```bash
cd shared/library-service && node --test test/*.test.mjs
cd shared/docs-service    && node --test test/*.test.mjs
cd seed                   && node --test test/*.test.mjs
```

## 数据备份提示

SQLite 处于 WAL 模式，运行中复制数据目录要连同 `*.db-wal` / `*.db-shm` 一起，或者停服务后备份；也可以定期执行 `sqlite3 library.db ".backup ..."` / 使用 `node:sqlite` 的 `backup`。本仓库不包含对象文件上传接口；`library-service` 的 `DATA_DIR` 下可预留 `files/` 目录存将来的对象文件，和数据库放在同一持久卷即可。
