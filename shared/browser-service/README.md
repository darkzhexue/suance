# suance-browser-service

算策多租户的可选网页渲染服务。租户侧 `open_source` 先做静态 HTTP 提取，只有静态抓取失败或正文过少时才会调用本服务。

- 每个 `POST /render` 请求都会**单独启动一个无状态 Chromium 进程**，渲染、提取可见正文后在 `finally` 中关闭浏览器并释放内存；不同对话之间不共享浏览器进程或 Cookie。
- 默认串行处理（`BROWSER_CONCURRENCY=1`），超时/排队过久返回 503，避免小内存机器被并发浏览器拖垮。
- 只允许公开 HTTPS 默认端口网址；主文档、跳转、子资源均经过公网 IPv4 校验，阻止内网/回环/元数据地址、`file://` 等；不携带任何登录态。
- 默认拦截图片、字体、媒体请求以节省带宽；返回 `document.body.innerText`（或 `main` 主区域文本），最多 140,000 字符。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `4103` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `SERVICE_TOKEN` | 空 | 与共享资料/文档服务一致的 `X-Suance-Service` 令牌；生产必填 |
| `CHROME_PATH` | `/usr/bin/google-chrome` | Chrome/Chromium 可执行文件 |
| `BROWSER_CONCURRENCY` | `1` | 同时运行的浏览器进程数 |
| `BROWSER_QUEUE_MAX` | `20` | 排队上限 |
| `BROWSER_QUEUE_TIMEOUT_MS` | `15000` | 排队超时 |
| `BROWSER_TOTAL_TIMEOUT_MS` | `30000` | 单次渲染总超时 |

## 接口

- `GET /healthz`：`{ ok, service, active, queued, concurrency }`
- `POST /render`（需 `X-Suance-Service: <SERVICE_TOKEN>`）
  请求 `{ "url": "https://...", "query": "可选", "conversationId": "可选", "waitMs": 0, "scroll": true }`
  成功 `{ ok, requestedUrl, url, title, text, textLength, status, elapsedMs }`
  失败 `{ error }`：`400` 地址/参数无效、`401` 令牌错误、`422` 登录/验证码/正文不足、`503` 浏览器繁忙。

本服务无数据卷，容器建议 `mem_limit: 640m`、`pids_limit: 256`、只读根文件系统 + `/tmp` tmpfs。
