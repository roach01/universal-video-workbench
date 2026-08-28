# ADR-0006: 可中断多 Agent 画布编排

## Status

Accepted

## Context

用户希望用自然语言让 Agent 直接、渐进地修改视频工作流画布，同时保持“只设计、不执行”的安全边界。授权必须在产品设置页完成，不依赖部署者或用户操作命令行；长任务还必须支持流式观察、随时停止、刷新恢复和整次撤销。

Codex app-server 提供 ChatGPT 授权、模型发现、流式事件、`turn/steer`、`turn/interrupt` 和实验性的动态工具协议，适合作为产品内托管的 Agent runtime。它也支持通过 Responses wire API 配置自定义模型提供商，因此同一个受限 Agent 载体可以选择 ChatGPT 账号或现有生文模型作为“大脑”。动态工具仍是实验接口，因此系统必须在协议不兼容时显式失败，不能回退到 Shell、CLI 或更宽泛的执行能力。

## Decision

- 后端固定使用官方 `@openai/codex` npm runtime，并长期托管 `codex app-server --stdio`；不使用 `codex exec`。与固定版本匹配的实验协议 TypeScript 类型在构建、类型检查和测试前按需生成，生成目录不进入 Git。
- 每位用户使用独立的 `CODEX_HOME`：`SERVER_DATA_DIR/agents/codex/<userId>`。账号凭据由 Codex 写入该目录并随现有数据卷持久化，不进入数据库、HTTP 响应或日志。
- 本机回环访问使用 ChatGPT browser flow；Docker 或远程访问使用 device-code flow。设置页负责连接、取消、断开、账号状态、模型与推理强度。
- ChatGPT 登录不是启动 Agent 的必要条件。用户也可以选择自己已有的 DeepSeek 生文配置；服务端把该配置作为 `wire_api = "responses"` 的自定义 app-server 模型提供商，API Key 只在子进程环境变量中传递，不写入 app-server 配置、事件或日志。首版仅开放 DeepSeek 官方明确支持 Responses API 的模型。
- Agent 代理是用户级设置，同时作用于 ChatGPT 登录和自定义 Responses 提供商。运行于 Docker 时，代理 URL 中的 `localhost` 或 `127.0.0.1` 会改写为 `host.docker.internal`；Compose 显式配置 host-gateway。活动 Session 期间禁止切换代理，避免重启其 app-server。
- 每个项目同一时间只允许一个活动 Agent Session。主路径状态机为 `QUEUED → PLANNING → RUNNING → SUCCEEDED`，并支持 `STOPPING → STOPPED` 与 `FAILED`；`REVIEWING` 只为已有数据兼容保留，不再由后端调度进入。
- 后端在准备快照后只启动 Director，不创建固定的 Story Planner、Canvas Architect 或 Continuity Reviewer，也不替模型决定子任务。Director 使用 app-server 原生多 Agent 工具，自行判断是否、何时以及调用什么角色，并在委派当下根据目标与上下文生成具体任务提示词。子 Agent 都是只读顾问，Director 是唯一写入者。
- Director 对故事和视频任务采用可检查的阶段化原则：故事分析、剧本与分镜、静态画面提示词与参考图、动作与镜头提示词、输出。静态画面描述与动态镜头描述分离；这是对参考工作流“每阶段只做一件事”的画布化映射，而不是由后端固化阶段或预先调度 Agent。
- Director 获得五个画布域工具 `canvas.inspect`、`assets.search`、`canvas.apply`、`canvas.validate`、`canvas.finish`，以及两个不写画布的会话工具 `user.ask`、`session.set_title`。`user.ask` 每次只允许一个问题和 1–3 个选项，界面始终额外提供自由回答；工具调用会原地挂起，直到当前用户回答或 Session 被停止。Director 必须先用 `session.set_title` 根据当前目标归纳简洁标题，之后才允许写入或完成；后端不另起命名 Agent。DeepSeek Responses 传输层使用函数名规则允许的下划线名称，服务端规范化回语义名称。工具参数不暴露用户、项目或 Session 标识；这些身份由后端和已登记的 Director thread、Session lease 绑定。
- `canvas.apply` 每批最多接受 12 个严格类型化操作。共享 reducer 负责临时 ID 映射、规范化、DAG/悬空引用校验；服务端再校验素材归属，并以 Canvas revision 为条件原子保存操作与事件。
- Agent 永远不获得节点运行、生成 Provider、Shell、文件写入、数据库、网络或审批工具。运行目录为空且只读，审批策略固定为 `never`，内建 Shell、网络、Apps、Plugins、Hooks 与 Skills 依赖安装均禁用；仅启用 app-server 原生多 Agent 协作。子 Agent 没有动态画布工具，且服务端只接受已登记 Director thread 的写调用。
- `canvas.finish` 只执行服务端结构与可运行性校验。Director 若认为需要连续性、素材或架构复核，应自行委派相应只读子 Agent，再综合其输出决定是否修正。
- Stop 先原子切换状态并递增 lease，使所有迟到写入立即失效，然后取消待回答的 `user.ask`，再 interrupt Director 及其原生子 Agent 树。停止前已提交的画布修改保留。
- Docker 镜像安装系统 CA 证书并向 app-server 设置证书路径。每轮设置“首个有效模型活动”与总耗时上限；静默连接超过首个活动期限时主动 `turn/interrupt` 并以明确错误结束，不能在上游重试中无限等待。
- Session 保存启动前完整画布。整次撤销只在当前 revision 等于 Session 最终 revision 时执行，避免覆盖 Agent 结束后的人工修改。
- 客户端通过带 Bearer Token 的 fetch event stream 接收状态、真实阶段进度、公开的计划/推理摘要/消息文本、原生子 Agent、对齐问题、工具摘要与规范化画布操作。内部 reasoning text 不进入事件流。主轨迹只展示 Director 文字和调用，以及每个子 Agent 的单一入口；子 Agent 自身的文字、进度、工具调用与事实输出只在其详情页展示。子 Agent 的名称、实际委派提示词、模型、推理强度、文本分片和完成结果来自 app-server 原生事件，按动态 thread ID 打开独立详情。界面用“当前活动 + 总耗时 + 最近活动”表达进度，不伪造无法测量的百分比；20 秒无新事件时明确显示仍在等待模型，60 秒后提示模型或网络响应较慢。事件以递增序号续传；检测到缺口时重新读取完整画布。
- Agent 活动期间画布写操作、节点配置修改和运行入口保持禁用，但画布平移、缩放、选择，以及素材栏和节点设置的搜索、切换、滚动与阅读保持可用；只读锁不能使用 `inert` 覆盖可见内容。
- 初始任务和运行中 steer 都支持 `@` 引用当前画布节点。客户端提交节点 ID，服务端重新校验项目归属并向 Agent 注入对应节点快照；Markdown、Agent 状态、工具调用和画布操作严格按事件序号展示。
- Agent Session 同时是画布级对话记录，按项目隔离并按时间倒序保留；用户可以回放终态对话的完整事件流，或在没有活动 Session 时新建对话。活动 Session 仍受项目单锁约束，历史切换不能绕过停止和写入租约。
- 画布原生粘贴只接受图片、音频和视频文件，复用现有素材上传、归属校验与画布保存链路，并在上传完成后创建 `asset.reference` 节点；Agent 活动锁定期间粘贴写入同样禁用。该能力不向 Agent 增加文件或上传工具。
- API 启动时将遗留活动 Session 标为 `FAILED`、递增 lease、释放项目锁并保留已写入画布。
- 审计仅记录连接、启动、停止、成功、失败和撤销等生命周期事件，不记录 Token、完整提示词或完整工具载荷。

## Consequences

### Positive

- 用户可以看到画布边生成边变化，并能在任意阶段停止；停止响应后不会再出现迟到写入。
- 模型思考或结构化输出期间也有可观察的当前阶段与时间信号；影响结构的歧义可以在任何写入前与用户对齐。
- 单写者消除了多 Agent 同时改图的合并冲突；Director 可以按任务实际需要组织只读子 Agent，而不是被后端固定工作流限制。
- 服务端绑定身份和 lease，模型无法通过伪造工具参数跨用户、跨项目或绕过停止状态。
- 共享 reducer 让服务端持久化和前端实时重放使用同一套画布语义。
- 对话历史随画布移动，AI 归纳标题使多轮编排可以被重新定位；直接粘贴素材减少了“先去素材库再拖回画布”的操作中断。

### Negative

- 每位活跃用户需要一个 app-server 进程；系统以五分钟空闲回收控制资源占用。
- 动态工具依赖实验协议。Codex runtime 升级必须重新生成协议类型并执行兼容性测试。
- 原生多 Agent 的调用质量依赖 Director 自己的判断与委派提示词；后端只保证权限、事件、超时和停止边界，不保证固定角色一定被调用。
- Agent 载体仍依赖 Codex app-server 的实验动态工具协议；当前可选大脑仅为 ChatGPT/Codex 与 DeepSeek Responses 模型，其他生文提供商必须先验证 Responses 与工具调用兼容性。
- 完整快照简化了整次撤销，但会增加 Session 存储量。

## Alternatives Considered

**直接调用 `codex exec` 或本地命令行**

- Rejected: 无法满足设置页后授权、每用户凭据隔离和长期流式会话要求，也容易扩大到 Shell 权限。

**让多个子 Agent 同时写画布**

- Rejected: 需要复杂的图合并与冲突解决，停止后的迟到写入也更难证明安全。首版采用 Director 单写者。

**由后端固定并行调用规划 Agent 和 Reviewer**

- Rejected: 这会把多 Agent 退化为程序编排工作流，模型无法根据当前任务决定角色、时机与实际委派提示词，也容易出现多个相同上游请求一起卡住。后端只启动 Director，并暴露原生协作能力。

**生成完整方案后一次性替换画布**

- Rejected: 用户无法观察渐进结果，停止时也无法保留已经完成的有效修改。

**动态工具不可用时回退到 Shell、MCP 文件或数据库工具**

- Rejected: 这会突破“只动画布、不运行节点”的核心安全边界。系统必须 fail closed。

## References

- https://learn.chatgpt.com/docs/app-server
- https://learn.chatgpt.com/docs/codex-sdk
- https://api-docs.deepseek.com/api/create-response/
- https://api-docs.deepseek.com/quick_start/agent_integrations/codex/
- https://zhuanlan.zhihu.com/p/2074598599934199671
