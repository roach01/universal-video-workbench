# ADR-0005: 素材存储与生图 Provider 边界

## Status

Accepted

## Context

部署者需要在本地文件夹和 Cloudflare R2 之间选择素材存储，同时配置多个生图服务。APIMart 的路径和部分字段接近 OpenAI Images，但提交后返回 `task_id` 并要求轮询任务；通用 OpenAI Images 接口直接返回图片内容，两者不能共享同一个执行状态机。

本地素材地址只在当前服务器可见，不能把相对 URL 交给互联网 Provider。

## Decision

- `AssetStorageService` 提供统一的签名上传、读取、HEAD、Range、生成产物写入和删除接口。
- 本地模式使用 HMAC 短期令牌和受控根目录；R2 模式只通过 AWS S3 SDK 和预签名 URL 访问。
- 外部生图请求引用本地素材时转为 Base64 Data URL；引用 R2 素材时使用短期预签名 HTTPS URL。
- AutoDL 视频工作流同样复用 Provider 引用转换：本地图片和音频转为 Base64 Data URL，R2 素材使用短期预签名 HTTPS URL；内联素材原始大小合计不得超过 50 MB。
- APIMart 使用独立的 `apimart-async` 协议：`/images/generations` 提交一次，保存 `task_id`，再安全轮询 `/tasks/{task_id}`。
- OpenAI Images 兼容协议在无参考图时调用 `/images/generations`，有参考图时调用 `/images/edits` 并发送 `images[].image_url`。
- 每个画布生图节点保存 Provider 配置 ID 和模型 ID；未显式选择时使用首个启用配置，并保留旧 `APIMART_*` 环境变量回退。
- Provider API Key 使用运行时生成的 32 字节密钥进行 AES-256-GCM 加密后写入服务器配置。
- 付费提交固定只尝试一次。连接失败且无法确认是否提交成功时进入人工复核，不自动重提。

## Consequences

### Positive

- SQLite 加本地文件夹可在没有外部基础设施时完成全部非 Provider 功能。
- R2 与本地模式不会渗透到素材领域服务和画布协议。
- APIMart 与通用 OpenAI Images 的返回结构、恢复语义和参考图字段不会相互混淆。
- 本地素材无需公开服务器即可作为参考图发送给 Provider。

### Negative

- Base64 会增加本地参考图片和音频的请求体及 Worker 内存占用；素材大小限制仍必须执行。
- “OpenAI Images 兼容”只保证已实现端点与字段，供应商若偏离标准仍需独立适配器。
- R2 凭据和数据库连接仍位于权限受控的 `server.yml`；部署者必须备份并保护整个数据目录。

## Alternatives Considered

**所有存储都暴露公网 URL**

- Rejected: 本地零依赖部署不应要求公网域名或反向代理。

**把 APIMart 当作普通同步 OpenAI Images 服务**

- Rejected: 会丢失 `task_id`、轮询、重启恢复与付费提交保护。

**为本地开发加入 MinIO**

- Rejected: 用户明确不使用 MinIO；本地文件夹适配器更直接，也减少容器依赖。

## References

- https://docs.apimart.ai/cn/api-reference/images/gpt-image-2/generation
- https://docs.apimart.ai/cn/api-reference/tasks/status
- https://developers.openai.com/api/reference/resources/images
- https://developers.cloudflare.com/r2/api/s3/presigned-urls/
