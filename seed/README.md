# seed — 旧版 hub.db 导入脚本

`import-legacy.mjs` 是零依赖 Node 26 ESM 脚本，读取旧版 compute-studio 的 `hub.db`（只读打开），把 `space='real'` 下的文档和资料通过管理接口导入共享的 `docs-service` / `library-service`。可重复运行（幂等），不修改旧库，不依赖外网。

## 用法

```bash
node seed/import-legacy.mjs --hub /path/to/legacy/hub.db \
  --library-url http://127.0.0.1:4101 \
  --docs-url http://127.0.0.1:4102 \
  --token "$ADMIN_TOKEN" \
  [--dry-run]
```

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--hub <path>` | 必填 | 旧版 `hub.db` 路径；只读打开，必须是显式路径 |
| `--library-url <url>` | `http://127.0.0.1:4101` | library-service 基地址 |
| `--docs-url <url>` | `http://127.0.0.1:4102` | docs-service 基地址 |
| `--token <token>` / `--admin-token <token>` | 环境变量 `ADMIN_TOKEN` | 管理员令牌（两个服务的 `ADMIN_TOKEN` 需一致；为空直接退出 2） |
| `--dry-run` | 关 | 只做只读检查和字段校验，报告「将导入 / 跳过 / 失败」数量，不发送任何写请求 |
| `-h`, `--help` | | 打印帮助 |

支持 `--flag=value` 写法。退出码：`0` 成功（含全部跳过、dry-run）；`1` 有行失败或无法打开旧库/请求异常；`2` 参数用法错误（缺 `--hub`、缺令牌、未知参数）。

输出示例（只打印计数与失败原因，不打印正文/摘要内容）：

```
[seed] hub=/data/legacy/hub.db
[seed] docs: imported 7, skipped 0, failed 0
[seed] sources: imported 0, skipped 0, failed 0
[seed] legacy revisions skipped: 23
```

## 导入范围

旧库表结构为 `items(space, kind, id, body)`，`body` 是 JSON 字符串。脚本只读取：

- `space = 'real'` 且 `kind = 'docs'` → 导入 docs-service
- `space = 'real'` 且 `kind = 'sources'` → 导入 library-service

忽略：`demo` 空间、`conversations`、`deals`、`products`、`meta` 等其它 kind；`kind='revisions'`（旧文档的历史快照）**不导入**，只在输出里报告跳过数量。共享库只保留每份文档的最新正文；后续新版本由 docs-service 的 `doc_versions` 管理。

## ID 规则

为避免和将来新建的共享文档/资料冲突，并保证重复运行幂等，ID 固定为确定性的：

- 原始 id 仅含 `[A-Za-z0-9._:-]` 且长度 ≤93：`legacy-<原始 id>`（例如旧 UUID → `legacy-11111111-1111-4111-8111-111111111111`）。
- 原始 id 含其它字符或过长：`legacy-<sha256("doc:" 或 "source:" + 原始 id) 前 24 位 hex>`。

`legacy-` 前缀让租户应用可以按自己的约定再加一层（如 `shared:`），不会和旧 id 冲突。

## 字段映射

### docs（`kind='docs'` → `POST /admin/docs`）

| 旧字段 | 新字段 | 说明 |
| --- | --- | --- |
| `id` | `id` | 经上述 ID 规则转换；body 里没有 `id` 时用行 id |
| `title` | `title` | 去首尾空白；必填 |
| `body` | `body` | 原样保存；必填非空，≤300000 |
| `type` | `type` | 缺省/空 → `工作稿` |
| `format` | `format` | 缺省/空 → `docx` |
| `deal` | `deal` | 缺省 → `''` |
| `version` / `updated` | 不保留 | 新库从版本 1 开始，时间戳由服务端生成；旧版本号只作为历史参考 |

首次导入后 `version=1`。之后旧库内容有变化时再次运行，会在新库追加新版本（`version` 递增）；内容没变则跳过，不升版本。

### sources（`kind='sources'` → `POST /admin/items`）

| 旧字段 | 新字段 | 说明 |
| --- | --- | --- |
| `id` | `id` | 经上述 ID 规则转换 |
| `title` | `title` | 去首尾空白；必填 |
| `edition` | `edition` | 缺省 `''` |
| `url` | `url` | 必须为合法 `http(s)` URL |
| `excerpt` | `excerpt` | 非空则原样保留；旧行 excerpt 为空时回退为 `title`（共享服务要求 excerpt 非空） |
| `date` | `date` | 缺省 `''` |
| `hash` | `hash` | 缺省 `''` |
| `product` | `tags` | 旧 `tags` 数组/字符串优先；否则 `product` 非空时作为单个 tag，例如 `["FusionServer"]` |
| `version` / `updated` | 不保留 | 新库从版本 1 开始；旧行内容变化时再次导入才会递增版本 |

## 幂等与变更检测

每行先做一次管理接口只读检查（因此即使租户读接口配置了 `SERVICE_TOKEN`，脚本只需要 `ADMIN_TOKEN`）：

- docs：`GET /admin/docs/:id/versions`，取当前版本与即将发布内容比较 `title/type/format/deal/body`，完全一致 → 计入 `skipped`；不同 → `POST /admin/docs`（服务端追加版本）。
- sources：`GET /admin/items/:id`，比较 `title/edition/url/excerpt/date/hash/tags`，完全一致 → `skipped`；不同 → `POST /admin/items`（服务端版本 +1）。
- 404 表示新记录 → `POST` 创建。
- `--dry-run` 仍会发上述只读 GET（用于判断将跳过还是将写入），但不会发任何写请求；如果服务不可达，该行会计入 `failed` 并以非零退出。

导入时旧库内容先做本地字段校验（必填、长度、URL、ID），明显非法的行不会发写请求；单个 JSON 坏行、缺字段、非法 URL 只计 `failed` 并继续处理其它行。失败信息只包含行 id（或 `(no id)`）和原因，不包含标题/正文/摘要。

## 作为模块调用

```js
import { importLegacy, parseArgs, main } from './seed/import-legacy.mjs'

const summary = await importLegacy({
  hub: '/path/to/hub.db',
  libraryUrl: 'http://127.0.0.1:4101',
  docsUrl: 'http://127.0.0.1:4102',
  adminToken: process.env.ADMIN_TOKEN,
  dryRun: true,
})
// summary: {
//   dryRun, docs: { imported, skipped, failed }, sources: { imported, skipped, failed },
//   revisionsSkipped, failures: ['docs <id>: <reason>', ...]
// }

const code = await main(['--hub', '/path/to/hub.db', '--token', '...'], process.env)
```

`importLegacy` 参数：`hub`（必填）、`libraryUrl`、`docsUrl`、`adminToken`（缺省读 `process.env.ADMIN_TOKEN`）、`dryRun`、`fetchImpl`（可选，测试注入）。无法打开旧库或缺少令牌/参数时抛错；行级失败通过 `summary.*.failed` 返回，不抛错。

## 测试

```bash
cd seed && node --test test/*.test.mjs
```

测试使用临时目录里的 fixture `hub.db` 和进程内启动的两个服务（临时端口、带 `SERVICE_TOKEN`），覆盖：dry-run 不落库、正常导入后按标题/摘要/URL/tag/域名可搜索、重复运行幂等（版本不涨）、旧库内容变化生成新版本、非法行计数与不泄露内容、错误令牌、确定性 ID 与非安全 ID 哈希、空 excerpt 回退、CLI 退出码与 `ADMIN_TOKEN` 环境变量。不访问外网、不依赖任何运行中的服务。
