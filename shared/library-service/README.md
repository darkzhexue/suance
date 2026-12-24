# library-service

共享研究资料库服务（`sources` 风格条目）。独立进程、独立 SQLite 数据库，供多个租户容器在 Docker 内网读取；管理员通过管理接口发布/更新/删除资料。零依赖 Node 26 ESM，入口 `server.mjs`。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | 监听地址 |
| `PORT` | `4101` | 监听端口 |
| `DATA_DIR` | `/data` | 数据目录；数据库 `library.db`（WAL 模式会生成 `library.db-wal`、`library.db-shm`） |
| `ADMIN_TOKEN` | 空 | 管理接口令牌；为空时管理接口返回 403 |
| `SERVICE_TOKEN` | 空 | 读接口令牌；为空时读接口不校验，非空时要求 `X-Suance-Service` |
| `BODY_LIMIT` | `1048576` | 请求体字节上限（可选） |

`DATA_DIR/files/` 预留给将来的对象文件（当前服务不写入文件，只使用 `library.db`）。

## 数据表

- `items`：当前条目。字段 `id, title, edition, url, excerpt, date, hash, tags(JSON 数组文本), version, published, created_at, updated_at`。
- `item_versions`：每次创建/更新的快照与审计（`item_id, version, ..., actor, created_at`），主键 `(item_id, version)`，随条目删除级联删除。

`PRAGMA user_version = 1`；遇到更新版本的库会拒绝启动，避免旧代码写坏新库。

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
  "version": 1,
  "published": true,
  "created_at": "2026-12-20T08:00:00.000Z",
  "updated_at": "2026-12-20T08:00:00.000Z"
}
```

所有响应 `Cache-Control: no-store`；错误为 `{"error":"..."}`。

### 公开

- `GET /healthz`（不鉴权）→ `{"ok":true,"service":"library-service","items":<条目数>}`

### 租户读接口

当 `SERVICE_TOKEN` 非空时，以下接口需带请求头 `X-Suance-Service: <SERVICE_TOKEN>`。

- `GET /v1/items?query=&domain=&limit=&offset=`
  - 返回 `{"items":[...],"total":<命中总数>}`，按 `updated_at DESC, id ASC` 排序。
  - `query`：对 `title + excerpt + url + tags` 做大小写不敏感（含 Unicode）子串匹配；空值不过滤。
  - `domain`：按 URL 主机名过滤，`example.com` 同时匹配 `sub.example.com`；带端口时按 `host` 精确匹配。空值不过滤。
  - `limit`：默认 `200`，最大 `500`（超过按 500 截断）；`offset`：默认 `0`。非法数值返回 400。
- `GET /v1/items/:id` → 返回 `item`；不存在 `404 {"error":"item not found"}`。

### 管理接口（需要管理员令牌）

- `POST /admin/items` — 新增或更新（发布）条目，请求体：
  `{id?, title, edition?, url, excerpt, date?, hash?, tags?, version?}`
  - `id` 可选，若提供必须匹配 `[A-Za-z0-9._:-]{1,100}`；否则生成 UUID。
  - 字段限制：`title` 非空且 ≤300；`edition` ≤200；`url` 非空、合法 `http:`/`https:` URL、无空白/控制字符、≤2000；`excerpt` 非空且 ≤200000（保留首尾空白，不裁剪）；`date` ≤40；`hash` ≤128；`tags` 可为字符串数组或逗号分隔字符串（中英文逗号均可），去重后每个 ≤100、最多 50 个、合计 ≤1000。
  - 新记录 `version=1`；已存在则 `version+1`（`created_at` 保留，`updated_at` 更新），并在 `item_versions` 追加一条 `actor='admin'` 的快照。
  - 请求里的 `version` 字段被忽略（版本由服务端管理）；`published` 恒为 `true`。
  - 成功返回更新后的 `item`（200）。
- `DELETE /admin/items/:id` — 删除条目及其版本历史；不存在返回 404；成功返回 `{"ok":true,"id":"..."}`。
- `GET /admin/items/:id` — 读取当前条目（供导入脚本做幂等比对；不存在 404）。
- `GET /admin/items/:id/versions` — 返回 `{"id":"...","versions":[...]}`，按版本号倒序，包含每次快照的字段与 `actor`、`created_at`；条目不存在 404。

#### 示例

```bash
# 发布
curl -sS -X POST http://127.0.0.1:4101/admin/items \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"id":"source-1","title":"FusionServer 报价页","url":"https://e.huawei.com/cn/products/servers","excerpt":"参考报价与配置说明","tags":["FusionServer","报价"],"date":"2026-12-20"}'

# 租户读取/搜索
curl -sS 'http://127.0.0.1:4101/v1/items?query=fusion&domain=huawei.com' \
  -H "X-Suance-Service: $SERVICE_TOKEN"

# 删除
curl -sS -X DELETE http://127.0.0.1:4101/admin/items/source-1 \
  -H "X-Admin-Token: $ADMIN_TOKEN"
```

## 错误码

| 状态 | 场景 |
| --- | --- |
| 400 | 畸形 JSON、字段缺失/超长/类型错误、非法 URL/ID、非法 `limit`/`offset` |
| 401 | 已配置令牌但请求缺失或错误 |
| 403 | `ADMIN_TOKEN` 为空时的管理接口 |
| 404 | 未知路径或条目不存在 |
| 405 | 路径存在但方法不支持（带 `Allow`） |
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
