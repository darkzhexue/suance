# docs-service

共享已发布文档库服务。保存 `docs` 元数据与 `doc_versions` 全量历史正文；租户容器只读访问（`shared:true, readOnly:true`），管理员通过管理接口发布新版本或删除。零依赖 Node 26 ESM，入口 `server.mjs`。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | 监听地址 |
| `PORT` | `4102` | 监听端口 |
| `DATA_DIR` | `/data` | 数据目录；数据库 `docs.db`（WAL 模式生成 `docs.db-wal`、`docs.db-shm`） |
| `ADMIN_TOKEN` | 空 | 管理接口令牌；为空时管理接口返回 403 |
| `SERVICE_TOKEN` | 空 | 读接口令牌；为空时读接口不校验，非空时要求 `X-Suance-Service` |
| `BODY_LIMIT` | `1048576` | 请求体字节上限（可选） |

## 数据表

- `docs`：当前文档。字段 `id, title, type, format, deal, current_version, read_only(=1), created_at, updated_at`。
- `doc_versions`：每次版本的完整正文与标题等元数据（`doc_id, version, title, type, format, deal, body, created_at`），主键 `(doc_id, version)`，随文档删除级联删除。

`PRAGMA user_version = 1`；遇到更新版本的库会拒绝启动。

## HTTP API

文档对象（`doc`）形状：

```json
{
  "id": "shared:doc-1",
  "title": "汇报稿",
  "type": "汇报演示",
  "format": "pptx",
  "deal": "deal-1",
  "version": 2,
  "updated": "2026-12-21T08:00:00.000Z",
  "created": "2026-12-20T08:00:00.000Z",
  "shared": true,
  "readOnly": true,
  "body": "# 标题\n正文..."
}
```

列表项默认包含 `body`；传 `includeBody=0` 时不包含 `body` 字段。所有响应 `Cache-Control: no-store`；错误为 `{"error":"..."}`。

### 公开

- `GET /healthz`（不鉴权）→ `{"ok":true,"service":"docs-service","docs":<文档数>}`

### 租户读接口

当 `SERVICE_TOKEN` 非空时，以下接口需带请求头 `X-Suance-Service: <SERVICE_TOKEN>`。

- `GET /v1/docs?includeBody=&limit=&offset=`
  - 返回 `{"items":[...],"total":<文档总数>}`，按 `updated_at DESC, id ASC` 排序。
  - `includeBody`：默认 `1`（包含 `body`）；`0/false/no/off` 不返回 `body`；其他值 400。
  - `limit`：默认 `200`，最大 `500`（超过按 500 截断）；`offset`：默认 `0`。非法数值 400。
- `GET /v1/docs/:id` → 返回包含 `body` 的 `doc`；不存在 `404 {"error":"doc not found"}`。

### 管理接口（需要管理员令牌）

- `POST /admin/docs` — 发布文档，请求体：
  `{id?, title, type?, format?, deal?, body}`
  - `id` 可选；提供时必须匹配 `[A-Za-z0-9._:-]{1,100}`，否则生成 UUID。空字符串/null 视同未提供。
  - `title` 必填、去首尾空白后非空、≤300；`body` 必填、去空白后非空、≤300000（正文原样保存不裁剪）；`type` ≤100（默认/新建为 `工作稿`）；`format` ≤40（默认/新建为 `docx`）；`deal` ≤200（默认 `''`）。
  - 新建：`version = 1`，写入 `docs` 与 `doc_versions` 各一行。
  - 已存在且 `title/type/format/deal/body` 与当前版本完全一致：**不升版本、不追加历史**，直接返回当前文档（便于重复导入/重复发布幂等）。
  - 已存在且内容有变化：在事务中追加 `current_version + 1` 的 `doc_versions` 行并更新 `docs` 当前字段与 `updated_at`；`created_at` 不变。
  - 更新时省略 `type`/`format` 沿用当前值；省略 `deal` 沿用当前值，显式传 `""` 可清空。`type`/`format` 传空字符串按未提供处理。
  - 成功返回包含 `body` 的 `doc`（200）。
- `DELETE /admin/docs/:id` — 删除文档及其全部版本；不存在 404；成功返回 `{"ok":true,"id":"..."}`。
- `GET /admin/docs/:id/versions` — 返回
  `{"id":"...","current_version":N,"total":N,"versions":[{version,title,type,format,deal,body,created_at},...]}`
  按版本号倒序（最新在前）；文档不存在 404。供测试、审计和种子导入比对使用。

#### 示例

```bash
# 发布（新建或追加版本）
curl -sS -X POST http://127.0.0.1:4102/admin/docs \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"id":"shared:doc-1","title":"汇报稿","type":"汇报演示","format":"pptx","deal":"deal-1","body":"# 标题\n正文"}'

# 租户读取（不含正文，适合列表/状态）
curl -sS 'http://127.0.0.1:4102/v1/docs?includeBody=0&limit=200' \
  -H "X-Suance-Service: $SERVICE_TOKEN"

# 查看版本历史
curl -sS http://127.0.0.1:4102/admin/docs/shared%3Adoc-1/versions \
  -H "X-Admin-Token: $ADMIN_TOKEN"
```

## 错误码

| 状态 | 场景 |
| --- | --- |
| 400 | 畸形 JSON、字段缺失/超长/类型错误、非法 ID、非法 `limit`/`offset`/`includeBody` |
| 401 | 已配置令牌但请求缺失或错误 |
| 403 | `ADMIN_TOKEN` 为空时的管理接口 |
| 404 | 未知路径或文档不存在 |
| 405 | 路径存在但方法不支持（带 `Allow`） |
| 413 | 请求体超过上限 |
| 500 | 内部错误（只返回 `{"error":"internal error"}`） |

## 运行与测试

```bash
node server.mjs                       # 按环境变量启动；SIGTERM/SIGINT 优雅关闭
node --test test/*.test.mjs           # 全部测试（临时目录 + 临时端口，无外网依赖）
```

工厂用法：

```js
import { createService } from './server.mjs'
const svc = createService({ dataDir: tmpDir, adminToken: 'a', serviceToken: 's', host: '127.0.0.1', port: 0 })
const { url } = await svc.listen(0, '127.0.0.1')
// ... fetch ...
await svc.close()
```
