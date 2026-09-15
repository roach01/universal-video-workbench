# ADR-0006: 可中断多 Agent 画布编排

> 已于 2026-09-15 废弃，仅供历史查阅；当前实现以 ADR-0014 为准。

## Status

Accepted

## Context

用户希望用自然语言让 Agent 直接、渐进地修改视频工作流画布，同时保持“只设计、不执行”的安全边界。授权必须在产品设置页完成，不依赖部署者或用户操作命令行；长任务还必须支持流式观察、随时停止、刷新恢复和当轮撤销。

Codex app-server 提供 ChatGPT 授权、模型发现、流式事件、`turn/steer`、`turn/interrupt` 和实验性的动态工具协议，适合作为产品内托管的 Agent runtime。它也支持通过 Responses wire API 配置自定义模型提供商，因此同一个受限 Agent 载体可以选择 ChatGPT 账号或现有生文模型作为“大脑”。动态工具仍是实验接口，因此系统必须在协议不兼容时显式失败，不能回退到 Shell、CLI 或更宽泛的执行能力。

## Decision

- 后端固定使用官方 `@openai/codex` npm runtime，并长期托管 `codex app-server --stdio`；不使用 `codex exec`。与固定版本匹配的实验协议 TypeScript 类型在构建、类型检查和测试前按需生成，生成目录不进入 Git。
- 每位用户使用独立的 `CODEX_HOME`：`SERVER_DATA_DIR/agents/codex/<userId>`。账号凭据由 Codex 写入该目录并随现有数据卷持久化，不进入数据库、HTTP 响应或日志。
- 本机回环访问使用 ChatGPT browser flow；Docker 或远程访问使用 device-code flow。设置页负责连接、取消、断开、账号状态、模型与推理强度。
- ChatGPT 登录不是启动 Agent 的必要条件。用户也可以选择自己已有的 DeepSeek 生文配置；服务端把该配置作为 `wire_api = "responses"` 的自定义 app-server 模型提供商，API Key 只在子进程环境变量中传递，不写入 app-server 配置、事件或日志。首版仅开放 DeepSeek 官方明确支持 Responses API 的模型。Codex/ChatGPT 视为支持图片输入；自定义生文配置必须由用户在设置页明确确认模型支持图片输入，未确认时不向 Agent 暴露识图工具。
- Agent 代理是用户级设置，同时作用于 ChatGPT 登录和自定义 Responses 提供商。运行于 Docker 时，代理 URL 中的 `localhost` 或 `127.0.0.1` 会改写为 `host.docker.internal`；Compose 显式配置 host-gateway。活动 Session 期间禁止切换代理，避免重启其 app-server。
- 每个项目同一时间只允许一个活动 Agent Session。主路径状态机为 `QUEUED → PLANNING → RUNNING → SUCCEEDED`，并支持 `STOPPING → STOPPED` 与 `FAILED`；`REVIEWING` 只为已有数据兼容保留，不再由后端调度进入。
- 后端在准备快照后只启动 Director，不创建固定的 Story Planner、Canvas Architect 或 Continuity Reviewer，也不替模型决定子任务。Director 使用 app-server 原生多 Agent 工具，自行判断是否、何时以及调用什么角色，并在委派当下根据目标与上下文生成具体任务提示词。Director 使用不在产品会话列表展示的持久 app-server thread，使原生子 Agent 能从已落盘 rollout 继承上下文；Session 结束时按“子线程后创建者优先、根线程最后”的顺序尽力删除整棵 thread 树。子 Agent 都是只读顾问，Director 是唯一写入者。
- Director 可以在对话和子 Agent 内按故事分析、分镜、静态画面与动态镜头分阶段推导，但这些分析阶段不是画布节点模板。叙事视频的最终画布是生产拓扑：一个 `input.text` 剧本概览、已有 `asset.reference` 引用资产、可复用的人物三视图、人物穿装三视图、场景和剧情物件锚点，以及逐镜的 `generate.image` 关键帧与 `generate.video`。图片节点用 `productionRole`、`continuityKey` 和 `continuityKeys` 明确资产身份及本镜消费关系；按 ADR-0010，每个视频直接接收对应关键帧及该镜头直接使用的一致性锚点，不递归接入锚点的制作来源，并在富文本提示词中用 `{{node:ID}}` / `mentions` / mention span 保存用户可见的 `@` 绑定。`@` 的书写顺序不控制 Provider；MiniMax H3 的每个媒体输入按工作流输入顺序获得 `<Picture N>` / `<Video N>` / `<Audio N>`，可复用的人物、服装、物件、场景和风格另以 `<Subject M> ... derived from <Picture N>` 定义。复杂镜头可以增加遵循同样引用规则的 `camera.preview`。一致性资产独立成组，每个关键帧、视频和可选运镜预览组成一个镜头组。静态提示词放在生图节点，动作与镜头提示词放在视频节点，不创建“故事分析→分镜→静态提示词→动态提示词→交付清单”的文本链。
- Director 获得 `canvas.inspect`、`canvas.create`、`canvas.group`、`canvas.apply`、`canvas.validate`、`canvas.finish`、`assets.search`，所选具体模型的视觉能力已确认时额外获得 `canvas.image`，以及不写画布的 `user.ask`。图片输入能力按供应商返回的模型 ID 分别保存，不能以供应商级总开关推断；新增配置先连接并获取模型，再由用户逐项确认，模型刷新后自动移除已不存在模型的能力记录。`canvas.image` 按需读取素材图片或生图结果，并优先把客观识图结果保存到素材 metadata；没有素材记录的参考素材才回退保存到节点独立的 `imageAnalysis` 字段，绝不改写创作提示词。用户可以在节点侧栏单独删除该结果，更换参考素材时节点级旧结果随之清除。`user.ask` 每次只允许一个问题和 1–4 个预设选项；界面在同一选项列表内额外提供“用户作答”，只有选择它时才展开内嵌输入区，普通对话输入框在待答期间不显示。问题事件持久化后，服务端立即中断当前 Director Turn 及其原生子 Agent 树，并保留线程运行时；在答案到达前，迟到的模型文本与协作事件会被丢弃，普通消息和其他工具调用会被拒绝，历史文本、默认值、超时或重试均不能代替回答。只有当前问题的有效回答或 Stop 能解除等待；有效回答落库后，服务端在同一线程启动新的 Director Turn，并只把该问题和明确答案交给模型。Director 可以继续发起下一轮问题并再次硬暂停，直到完成会实质影响结构的颗粒度对齐。会话标题由后端在创建 Session 时直接根据请求归纳，不占用 Agent 工具或 Turn。DeepSeek Responses 传输层使用函数名规则允许的下划线名称，服务端规范化回语义名称。工具参数不暴露用户、项目或 Session 标识；这些身份由后端和已登记的 Director thread、Session lease 绑定。
- `canvas.create` 每次接受 1–6 个新节点及一个可选的共享 `sourceNodeId`。传入来源时，服务端在同一 revision 中展开为标准 `node.add` 与每个新节点对应的 `edge.connect`，使上游素材真实进入节点执行输入；省略来源才创建独立节点。`canvas.group` 在一次原子调用中创建 1–6 个节点、节点间连线和一个分组，临时 ID 只在这次调用内解析，避免跨工具调用复用临时 ID 导致分组失败。Agent 新建图片和视频时必须显式选择画幅与清晰度，不能依赖共享画布契约的交互式默认值；节点名称和用户可见提示词默认使用中文，仅保留必要模型标签、固定协议句式和原语言对白。服务端根据 `sourceNodeId`、分组入边和 `content.mentions` 把裸 ID 统一规范为 `{{node:ID}}`，重建合法的 mention HTML，使前端展示 `@节点名称` 且 Provider 不收到裸 ID；全英文媒体提示词会被要求用中文重写。短剧图片还必须声明生产角色和连续性键。`canvas.apply` 只接受既有真实 ID 节点的更新、删除、连接、分组、移动和布局，每批最多 12 个严格类型化操作；尝试用它新增节点会被指引回 `canvas.create`，新建并分组则使用 `canvas.group`。公开契约使用点号判别符，工具边界会把模型常见的蛇形或驼峰别名规范化为公开契约，其他字段仍执行严格校验，并返回短、可执行的路径级错误。共享 reducer 负责临时 ID 映射、规范化、DAG/悬空引用校验；服务端再校验素材归属，并以 Canvas revision 为条件原子保存操作与事件。
- Agent 永远不获得节点运行、生成 Provider、Shell、文件写入、数据库、网络或审批工具。运行目录为空且只读，审批策略固定为 `never`，内建 Shell、网络、Apps、Plugins、Hooks 与 Skills 依赖安装均禁用；仅启用 app-server 原生多 Agent 协作。子 Agent 没有动态画布工具，且服务端只接受已登记 Director thread 的写调用。
- `canvas.finish` 执行服务端结构、可运行性与任务交付结构校验。短剧类任务若缺少剧本概览、人物/穿装/场景锚点、逐镜关键帧或视频，关键帧没有按 `continuityKeys` 真实连入所需锚点，人物素材没有进入人物三视图，视频没有直接连入对应关键帧和本镜全部一致性资产、没有完整保存同一批 `@` 绑定，或者资产与镜头没有分组，完成调用会返回可执行的修正项。选择 MiniMax H3 优化规范时还会校验输入边 `referenceRole`、工作流媒体编号、Subject 到 Picture 的来源关系和 Ref2VA 六段结构；当前 ComfyUI 视频的关键画面必须使用不绑定时间的 `keyframe`，不得使用 `first-frame` 或 `last-frame`。剧情物件是否需要锚点由 Director 根据其是否跨镜、参与情节或影响动作判断；一旦声明为连续性资产，就必须真实连入使用它的镜头。Director 若认为需要连续性、素材或架构复核，应自行委派相应只读子 Agent，再综合其输出决定是否修正。
- Stop 先原子切换状态并递增 lease，使所有迟到写入立即失效，然后取消待回答的 `user.ask`，再 interrupt Director 及其原生子 Agent 树。停止前已提交的画布修改保留。尚未撤销的终态会话允许直接继续，即使用户在上一轮结束后人工修改了画布；续聊事务把当前最新画布 graph 和 revision 保存为新一轮基线，再以新 lease、新 Director Turn 和已有可见对话历史恢复执行。后续工具写入仍执行 revision 条件更新，客户端从原事件序号恢复 SSE，不清空旧消息。
- Docker 镜像安装系统 CA 证书并向 app-server 设置证书路径。每轮设置“首个有效模型活动”与总耗时上限；静默连接超过首个活动期限时主动 `turn/interrupt` 并以明确错误结束，不能在上游重试中无限等待。
- Session 在首次启动和每次续聊前保存当轮基线画布。撤销只恢复最近一轮 Agent 启动前的基线，且仅在当前 revision 等于该轮最终 revision 时执行，因此会保留两轮之间的人工修改，也不会覆盖 Agent 结束后的新修改。
- 客户端通过带 Bearer Token 的 fetch event stream 接收状态、真实阶段进度、公开的计划/推理摘要/消息文本、模型 Token 用量、原生子 Agent、对齐问题、工具摘要与规范化画布操作。内部 reasoning text 不进入事件流。主轨迹默认就是主 Agent 对话，不重复显示 Director 身份或“播报 / 规划 / 思考摘要”等文本通道徽标；只展示主对话文字和调用，以及每个子 Agent 的单一入口。子 Agent 自身的文字、进度、工具调用与事实输出只在其详情页展示。子 Agent 的名称、实际委派提示词、模型、推理强度、文本分片和完成结果来自 app-server 原生事件，按动态 thread ID 打开独立详情；Director 自述“已启动 / 已完成”不作为子 Agent 生命周期或剧本审查完成证据。正常的内部协作与 `user.ask` 工具噪声默认隐藏，但任何失败必须显示工具名与错误，启动失败还要形成可打开的失败子 Agent 记录，不能只剩 loading。主界面不重复铺陈 Session 名称、运行状态、SSE、事件序号与最近活动，也不提供连接或原始事件诊断入口；模型 Turn 的 Token 总量与输入/输出明细放在对应消息时间旁。对齐问题和用户回答合并为同一条问答记录。只在对话最末尾显示“准备中 / 思考中 / 输出中 / 调用工具 / 等待你 / 停止中”的紧凑 loading。发送补充要求与停止位于同一输入操作区。事件以递增序号续传；检测到缺口时重新读取完整画布。
- Agent 活动期间画布结构写入和节点配置修改保持禁用，但用户可以运行已有的 `generate.image` / `generate.video` 节点；运行读取冻结画布版本且只新增运行记录、节点产物和素材，不修改实时画布结构。整张画布与其他节点的运行入口仍禁用，Agent 本身仍不获得任何运行工具。画布平移、缩放、选择，以及素材栏、节点设置和项目/场景制作设置的搜索、切换、滚动与阅读保持可用；制作设置以明确的只读模式打开并随 Agent 事件刷新，只读锁不能使用 `inert` 覆盖可见内容。
- 初始任务和运行中 steer 都支持 `@` 引用当前画布节点。客户端提交节点 ID，服务端重新校验项目归属并进入引用节点聚焦模式：初始快照和后续 `canvas.inspect` 只暴露被引用节点、本轮新建节点、它们之间的边及其直接素材；其他既有节点和素材不进入本次可见上下文。没有 `@` 的任务才使用完整画布。Markdown、Agent 状态、工具调用和画布操作严格按事件序号展示。
- Agent Session 同时是画布级对话记录，按项目隔离并按时间倒序保留；用户可以回放终态对话的完整事件流、在同一对话继续纠偏，或在没有活动 Session 时新建对话。终态底部保留紧凑输入框，当轮撤销只是其旁边的次要动作，不覆盖消息区。活动 Session 仍受项目单锁约束，历史切换和恢复都不能绕过停止与写入租约。
- 画布原生粘贴只接受图片、音频和视频文件，复用现有素材上传、归属校验与画布保存链路，并在上传完成后创建 `asset.reference` 节点；Agent 活动锁定期间粘贴写入同样禁用。该能力不向 Agent 增加文件或上传工具。
- API 启动时将遗留活动 Session 标为 `FAILED`、递增 lease、释放项目锁并保留已写入画布。
- 审计仅记录连接、启动、停止、成功、失败和撤销等生命周期事件，不记录 Token、完整提示词或完整工具载荷。

## Consequences

### Positive

- 用户可以看到画布边生成边变化，并能在任意阶段停止；停止响应后不会再出现迟到写入。
- 模型思考或结构化输出期间也有紧贴对话末尾的当前阶段信号；影响结构的歧义可以在任何写入前与用户对齐。
- 单写者消除了多 Agent 同时改图的合并冲突；Director 可以按任务实际需要组织只读子 Agent，而不是被后端固定工作流限制。
- 服务端绑定身份和 lease，模型无法通过伪造工具参数跨用户、跨项目或绕过停止状态。
- 共享 reducer 让服务端持久化和前端实时重放使用同一套画布语义。
- 对话历史随画布移动，AI 归纳标题使多轮编排可以被重新定位；直接粘贴素材减少了“先去素材库再拖回画布”的操作中断。

### Negative

- 每位活跃用户需要一个 app-server 进程；系统以五分钟空闲回收控制资源占用。
- 动态工具依赖实验协议。Codex runtime 升级必须重新生成协议类型并执行兼容性测试。
- 原生多 Agent 的调用质量依赖 Director 自己的判断与委派提示词；后端只保证权限、事件、超时和停止边界，不保证固定角色一定被调用。
- Agent 载体仍依赖 Codex app-server 的实验动态工具协议；当前可选大脑仅为 ChatGPT/Codex 与 DeepSeek Responses 模型，其他生文提供商必须先验证 Responses 与工具调用兼容性。
- 完整快照简化了当轮撤销，但会增加 Session 存储量。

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
