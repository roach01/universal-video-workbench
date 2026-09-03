# ADR-0001: ComfyUI 视频 Provider 边界

## Status

Accepted

## Context

视频节点需要在 ComfyUI 与 LibTV 之间选择。ComfyUI 配置属于用户，包含名称、服务地址和 API Format workflow；运行必须保持可复现，并继续遵守当前单 Worker、MySQL 调度和 R2 产物存储约束。

官方 `@comfyorg/sdk` 的高层客户端通过 `COMFY_BASE_URL` 选择自托管 `comfy-api-proxy`，构造函数不接收 base URL。一个 Worker 仍可能并发执行指向不同 ComfyUI 服务的运行。

## Decision

- 画布只保存 Provider 类型和 `ComfyUiConfig.id`；LibTV 只保存模型选择并在运行边界明确拒绝。
- 创建 Run 时，把被选中的 ComfyUI 名称、服务地址和 workflow 冻结进 `Run.inputSnapshot`。Worker 不读取可能已被编辑的实时配置。
- 创建 Run 时若所需上游已有 `WAITING / SUBMITTING / RUNNING` 的 NodeRun，则在 `Run.inputSnapshot` 绑定该次上游运行并让下游保持等待；Worker 只在绑定的上游成功后复用其冻结产物并执行下游，不重复提交上游。上游失败、取消或产物失效时，下游明确阻塞而非永久等待。
- Provider 适配层使用官方 `@comfyorg/sdk` 的 `submit`、`jobs.get`、`Job.result` 和 `Output.toFile`。
- 创建 SDK 客户端时，在同一同步调用栈内临时设置、读取并恢复 `COMFY_BASE_URL`；客户端构造完成后不再依赖进程环境，因此不同服务可并发等待任务。
- 视频先由 SDK 流式写入受控临时目录，再以已知长度流式上传 R2，避免把大视频完整载入内存。
- ComfyUI 主机必须出现在“系统设置 → 网络与安全 → 模型服务”的允许列表中；URL 禁止凭据、查询参数和片段。

## Consequences

### Positive

- 已排队运行不会因用户后来编辑配置而改变。
- Provider SDK、调度器和领域执行器边界清晰；将来实现 LibTV 不需要改调度层。
- Worker 重启后可用已保存的 ComfyUI job id 恢复查询。
- 大视频的内存占用受控。

### Negative

- 当前官方 SDK 的自托管路径要求部署 `comfy-api-proxy`，直接指向旧版 ComfyUI HTTP API 会失败。
- 地址白名单变更需要重启 API/Worker。
- workflow 的动态提示词与媒体输入由 ADR-0002 定义；本 ADR 仍负责 Provider、冻结快照和产物边界。

### Neutral

- LibTV 配置会正常保存在画布中，但不会创建可执行任务。

## Alternatives Considered

**自行调用 ComfyUI 旧版 HTTP/WebSocket API**

- Rejected: 与“使用官方 `@comfyorg/sdk`”的要求冲突，也会重复实现提交、轮询、恢复和输出下载。

**在 Worker 启动时设置一个全局 ComfyUI 地址**

- Rejected: 无法支持一个用户的多个 ComfyUI 配置，也会让不同用户相互串用服务。

**执行时读取最新配置**

- Rejected: 排队期间配置变更会破坏运行输入的可复现性。

## References

- https://github.com/Comfy-Org/comfy-typescript-sdk
- https://docs.comfy.org/
