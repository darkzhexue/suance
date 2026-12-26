# library-service

多租户协作的共享研究资料库（`sources`）与公共产品库（`products`）。独立进程、独立 SQLite 数据库，供多个租户容器在 Docker 内网读写；支持乐观锁版本冲突、操作者审计、软删除与恢复、批量幂等导入。零依赖 Node 26 ESM，入口 `server.mjs`。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | 监听地址 |
| `PORT` | `4101` | 监听端口 |
| `DATA_DIR` | `/data` | 数据目录；数据库 `library.db`（WAL 模式会生成 `library.db-wal`、`library.db-shm`） |
| `ADMIN_TOKEN` | 空 | 管理接口令牌；为空时管理接口返回 403 |
| `SERVICE_TOKEN` | 空 | 服务/读写接口令牌；为空时不校验，非空时要求 `X-Suance-Service` |
| `BODY_LIMIT` | `1048576` | 普通请求体字节上限（可选；导入接口至少允许 8 MiB） |

`DATA_DIR/files/` 预留给将来的对象文件（当前服务不写入文件，只使用 `library.db`）。

## 数据表与迁移

- `items`：共享资料。字段 `id, title, edition, url, excerpt, date, hash, tags(JSON 数组文本), version, published, created_at, updated_at, updated_by, created_by, hidden, product`。
- `item_versions`：每次创建/更新/删除的快照与审计（`item_id, version, ..., actor, created_at, product`），主键 `(item_id, version)`，随条目删除级联删除。
- `products`：公共产品。字段 `id, name, body(完整产品对象 JSON), version, hidden, created_by, updated_by, created_at, updated_at`。
- `product_versions`：每次产品创建/更新/软删除/恢复的完整快照（`product_id, version, name, body, hidden, actor, created_at`），主键 `(product_id, version)`，随产品删除级联删除。

`PRAGMA user_version = 2`。从 v1 升级时原地迁移：`CREATE TABLE IF NOT EXISTS` 建新表，`ALTER TABLE ... ADD COLUMN` 给 `items` 补 `updated_by / created_by / hidden / product`，给 `item_versions` 补 `product`，原有数据保留（新列默认值 `''` / `0`）。遇到更新版本的库会拒绝启动，避免旧代码写坏新库。

## 操作者与冲突约定

- 协作写接口的 `actor` 优先取请求头 `X-Suance-User`，其次取请求体 `actor`，否则为 `unknown`（最长 100 字符）。
- `baseVersion` 可选；提供时必须等于当前 `version`，否则返回 `409 {"error":"version conflict","item":<当前对象>}`，不写入任何数据。检查和写入在同一 SQLite 事务（`BEGIN IMMEDIATE`）内完成，并发同版本写入只有一个成功。
- `hidden` 为软删除标记：默认列表不返回隐藏条目（`includeHidden=1` 可查看），按 id 仍可读取；管理接口 `DELETE /admin/items/:id`、`DELETE /admin/products/:id` 为硬删除。

## HTTP API

数据对象（`item`）形状：

```json
{
  "id": "source-1",
  "title": "示例资料",
  "edition": "2026 版",
  "url": "https://example.com/doc",
  "excerpt": "摘要正文",
  "date": "2026-12-20",
  "hash": "abc123",
  "tags": ["算力", "报价"],
  "product": "ascend950dt",
  "version": 1,
  "published": true,
  "hidden": false,
  "updated_by": "alice",
  "created_by": "alice",
  "created_at": "2026-12-20T08:00:00.000Z",
  "updated_at": "2026-12-20T08:00:00.000Z"
}
```

产品对象（`product`）形状：产品 JSON 字段（`id, name, ...` 任意业务字段，≤300KB）加上服务端元数据
`id, name, version, hidden, created_by, updated_by, created_at, updated_at`；不包含内部存储字段 `body`。

所有响应 `Cache-Control: no-store`；错误为 `{"error":"..."}`。

### 公开

- `GET /healthz`（不鉴权）→ `{"ok":true,"service":"library-service","items":<条目数>,"products":<产品数>}`

### 共享读接口

当 `SERVICE_TOKEN` 非空时必须带 `X-Suance-Service: <SERVICE_TOKEN>`。

- `GET /v1/items?query=&domain=&limit=&offset=&includeHidden=1`
  - 返回 `{"items":[...],"total":<命中总数>}`，按 `updated_at DESC, id ASC` 排序。
  - 默认排除 `hidden=1` 的条目；`includeHidden=1` 时一并返回（`total` 按过滤后的集合计算）。
  - `query`：对 `title + excerpt + url + tags` 做大小写不敏感（含 Unicode）子串匹配。
  - `domain`：按 URL 主机名过滤，`example.com` 同时匹配 `sub.example.com`；带端口时按 `host` 精确匹配。
  - `limit`：默认 `200`，最大 `500`（超过按 500 截断）；`offset`：默认 `0`。非法数值返回 400。
- `GET /v1/items/:id` → 返回 `item`（含隐藏条目）；不存在 `404 {"error":"item not found"}`。
- `GET /v1/products?query=&includeHidden=1`
  - 返回 `{"items":[...],"total":<命中总数>}`，按插入顺序（`rowid ASC`，保持种子顺序）。
  - 默认只返回 `hidden=0`；`includeHidden=1` 包含隐藏产品。
  - `query`：对产品 `id + name + body(JSON 文本)` 做大小写不敏感子串匹配。
- `GET /v1/products/:id` → 返回 `product`；不存在 `404 {"error":"product not found"}`。
- `GET /v1/products/:id/versions` → 返回 `{"versions":[{version, name, hidden, actor, created_at, product}]}`，按版本号倒序；`product` 为该版本保存的完整产品对象快照（可用于回滚：以当前版本为 `baseVersion` 重新 POST 旧快照）。

### 协作写接口

资料来源写入需 `X-Suance-Service`（当 `SERVICE_TOKEN` 非空）和 `X-Suance-User`（演员，见上）。
产品写入接受 `X-Suance-Service` 或管理员令牌。

- `POST /v1/items` — 新建或更新共享资料。请求体：
  `{id?, title, edition?, url, excerpt, date?, hash?, tags?, product?, baseVersion?, actor?}`
  - 字段校验与 `POST /admin/items` 相同（`product` ≤200）。
  - 带 `id`：存在则校验 `baseVersion`（若提供），更新 `version+1`、`updated_by=actor`、写入 `item_versions`；不存在则按该 id 新建（`version=1`、`created_by=updated_by=actor`）。
  - 不带 `id`：按精确 `url` 查找已有条目（含隐藏条目）；存在则校验 `baseVersion`（若提供）后更新并恢复可见（`hidden=0`），否则生成 UUID 新建。
  - 成功返回更新后的 `item`（200）；`baseVersion` 不匹配返回 409。
- `DELETE /v1/items/:id` — 协作软删除：`hidden=1, version+1, updated_by=actor, updated_at=now` 并追加版本记录；成功 `{"ok":true,"id":"..."}`；不存在 404。
- `POST /v1/products` — 新建或更新共享产品。请求体为产品对象（可含 `baseVersion`、`actor`），或 `{product:{...}, baseVersion?, id?}`。
  - `id`：产品对象内 `id` 优先，其次 `body.id`，否则生成 `p-<uuid>`；必须匹配 `[A-Za-z0-9._:-]{1,100}`。
  - `name` 必填且 ≤300；产品 JSON 序列化后 ≤300KB（`body` 字段不允许作为业务字段保存）。
  - 已存在：校验 `baseVersion`；`hidden` 为布尔值时更新隐藏状态（否则保留）；`version+1`、`updated_by=actor`、追加 `product_versions`。
  - 新建：`version=1`、`hidden` 仅当请求为 `true`、`created_by=updated_by=actor`。
  - 成功返回 `product`（200）；非法输入 400；`baseVersion` 冲突 409。
- `DELETE /v1/products/:id` — 软删除：`hidden=1, version+1, updated_by=actor` 并追加版本；成功 `{"ok":true,"id":"..."}`；不存在 404。
- `POST /v1/products/:id/restore` — 恢复：`hidden=0, version+1, updated_by=actor` 并追加版本；成功返回更新后的 `product`；不存在 404。`actor` 可取自 `X-Suance-User` 或请求体 `actor`。

### 管理接口（需要管理员令牌）

- `POST /admin/items` — 新增或更新（`actor='admin'`），请求体同前；`version` 字段被忽略，`published` 恒为 `true`。
- `DELETE /admin/items/:id` — 硬删除条目及其版本历史；成功 `{"ok":true,"id":"..."}`，不存在 404。
- `GET /admin/items/:id` — 读取当前条目（含隐藏）；不存在 404。
- `GET /admin/items/:id/versions` — 返回 `{"id":"...","versions":[...]}`，按版本号倒序，包含 `actor`、`product`、`created_at`；不存在 404。
- `POST /admin/items/import` — 批量幂等导入资料：`{items:[item...], overwrite?:boolean, actor?:string}`。
  - 每个条目必须带 `id`；不存在则插入（`version=1`），存在且 `overwrite:true` 则更新（`version+1`），否则跳过；`actor` 默认 `import`。
  - 返回 `{"ok":true,"inserted":n,"updated":n,"skipped":n}`。
- `POST /admin/products/import` — 批量幂等导入产品：`{items:[product...], overwrite?:boolean, actor?:string}`。
  - 每个产品必须带 `id` 和 `name`；不存在则插入，存在且 `overwrite:true` 则更新（`version+1`），否则跳过；`actor` 默认 `import`。
  - 返回 `{"ok":true,"inserted":n,"updated":n,"skipped":n}`。
- `DELETE /admin/products/:id` — 硬删除产品及其版本历史；不存在 404。

#### 示例

```bash
# 发布共享资料（管理员）
curl -sS -X POST http://127.0.0.1:4101/admin/items \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"id":"source-1","title":"FusionServer 报价页","url":"https://e.huawei.com/cn/products/servers","excerpt":"参考报价与配置说明","tags":["FusionServer","报价"],"date":"2026-12-20"}'

# 租户读取/搜索
curl -sS 'http://127.0.0.1:4101/v1/items?query=fusion&domain=huawei.com' \
  -H "X-Suance-Service: $SERVICE_TOKEN"

# 租户协作写入资料（带乐观锁）
curl -sS -X POST http://127.0.0.1:4101/v1/items \
  -H "X-Suance-Service: $SERVICE_TOKEN" -H "X-Suance-User: alice" \
  -H 'Content-Type: application/json' \
  -d '{"id":"source-1","title":"新标题","url":"https://e.huawei.com/cn/products/servers","excerpt":"更新摘要","baseVersion":1}'

# 租户软删除资料
curl -sS -X DELETE http://127.0.0.1:4101/v1/items/source-1 \
  -H "X-Suance-Service: $SERVICE_TOKEN" -H "X-Suance-User: alice"

# 导入种子产品
curl -sS -X POST http://127.0.0.1:4101/admin/products/import \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"items":[{"id":"tsv2","name":"TaiShan 200 2280 V2"}]}'

# 租户读取公共产品库
curl -sS 'http://127.0.0.1:4101/v1/products?includeHidden=1' \
  -H "X-Suance-Service: $SERVICE_TOKEN"

# 硬删除
curl -sS -X DELETE http://127.0.0.1:4101/admin/items/source-1 \
  -H "X-Admin-Token: $ADMIN_TOKEN"
```

## 错误码

| 状态 | 场景 |
| --- | --- |
| 400 | 畸形 JSON、字段缺失/超长/类型错误、非法 URL/ID、非法 `limit`/`offset`/`baseVersion`、产品 JSON 超过 300KB |
| 401 | 已配置令牌但请求缺失或错误 |
| 403 | `ADMIN_TOKEN` 为空时的管理接口 |
| 404 | 未知路径、条目/产品不存在 |
| 405 | 路径存在但方法不支持（带 `Allow`） |
| 409 | 协作写入的 `baseVersion` 与当前版本不一致，响应附带当前 `item` |
| 413 | 请求体超过上限 |
| 500 | 内部错误（只返回 `{"error":"internal error"}`） |

## 运行与测试

```bash
node server.mjs                       # 按环境变量启动；SIGTERM/SIGINT 优雅关闭
node --test test/*.test.mjs           # 全部测试（临时目录 + 临时端口，无外网依赖）
```

测试也直接使用工厂：

```js
import { createService } from './server.mjs'
const svc = createService({ dataDir: tmpDir, adminToken: 'a', serviceToken: 's', host: '127.0.0.1', port: 0 })
const { url } = await svc.listen(0, '127.0.0.1')
// ... fetch ...
await svc.close()
```
