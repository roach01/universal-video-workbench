# ADR-0016：Codex Harness 与共享画布操作

- 日期：2026-09-15
- 状态：已采纳
- 分支：`feat/canvas-agent-harness`

## 边界

重做 Agent，只恢复旧版本的设备码登录、用户凭据隔离、代理配置和 App Server 进程通信。旧导演角色、制作阶段、审核流程、MV 工作台和制作变量不恢复。

主、子智能体使用同一个画布操作服务。Agent 只编辑节点和引用；生成仍由用户在画布上触发。会话绑定用户、项目、画布、供应商及模型，这些身份不接受工具参数覆盖。切换模型时新建会话。

## Codex 协议

锁定 `@openai/codex@0.154.0`，安装时生成该版本的实验协议类型，构建、类型检查和测试前验证生成结果。升级必须连同协议回归测试一起提交。

- 使用 App Server 的 `dynamicTools`、`item/tool/call`、`item/tool/requestUserInput`。
- Codex 遵循官方模型目录的原生协作版本。V2 模型创建子任务时继承完整上下文 `fork_turns="all"`，V1 模型使用 `fork_context=true`。不把 V1 模型强制提升到 V2。该版本的空上下文子任务不会继承动态工具。
- DeepSeek 使用同一版本 Codex 的原生 Multi-Agent V1，`fork_context=true`。实测 V2 的 `agent_message.encrypted_content` 会被 DeepSeek 忽略，导致子任务收不到分工；V1 用普通用户消息传递分工，已通过真实模型验证。没有另写子智能体调度器。
- 该版本已忽略旧 `multiAgentMode` 参数。使用官方 `features.multi_agent_v2.multi_agent_mode_hint_text` 配置自主分工规则，协议测试验证实际模型输入包含该规则；保留用户选择的推理强度。子任务沿用供应商、模型和推理强度，服务端再次核对实际线程配置。
- V2 的子线程通过 `subAgentActivity` 发现；`thread/resume` 订阅子线程事件，单独 `thread/read` 不建立订阅。交互消息不改变线程父子关系。
- 官方提问工具目前仅允许主线程调用；子任务发现关键未知项时交给主线程统一提问。模型提示明确要求先对齐影响交付的目标、范围与颗粒度，已有答案不重复确认。

参考：[App Server](https://learn.chatgpt.com/docs/app-server)、[官方提问实现](https://github.com/openai/codex/blob/rust-v0.154.0/codex-rs/core/src/tools/handlers/request_user_input.rs)、[DeepSeek V2 消息兼容问题](https://github.com/openai/codex/issues/36586)。上述行为同时由本仓库原生进程测试和真实供应商验收验证。

## 四个画布工具

| 工具 | 约定 |
| --- | --- |
| `canvas_inspect` | 默认返回结构摘要和选中节点详情；指定节点后按需读取正文、引用与产物。 |
| `canvas_capabilities` | 返回可编辑字段的 JSON Schema、共享默认值及当前服务和模型。 |
| `canvas_inspect_asset` | 仅查看当前画布引用或生成的素材；模型支持视觉时返回图片。 |
| `canvas_apply` | 按基准版本原子提交节点、连线、分组及布局操作。 |

正文只接收文本和结构化引用。操作服务生成富文本、引用 ID 列表和连线；临时别名在同一批次中映射为真实 ID。复制重映射引用，删除或断开引用后保留可读节点名称。默认布局只处理新节点；已有节点按明确操作修改。

节点类型、生成参数、媒体尺寸和自动布局与人工画布共享实现。模型只能改界面中可编辑的字段；执行状态和运行产物由业务服务维护。空提示词或缺少生成服务属于可保存的草稿，返回配置诊断；无效参数、循环连线等结构错误整批回滚。

## 增量修改与并发

`CanvasOperation` 表示 Agent 的业务操作；`CanvasChange` 记录实体、字段路径、修改前后值；`CanvasChangeSet` 返回真实提交结果和 ID 映射。

`POST /projects/:projectId/canvases/:canvasId/operations` 是人工自动保存的增量入口。旧 PUT 接口仍可用，也写入相同变更日志。`GET .../changes?after=revision` 提供按版本追赶的增量事件。

事务内根据 `CanvasVersion` 计算业务操作的字段差异，再合并到最新画布。不同节点或不同字段可以并发修改；同一字段冲突返回字段路径和最新值。Canvas 版本使用条件更新，事务失败时重试；同一画布的请求 ID 唯一，相同请求重复投递返回原结果，不重复创建节点。

浏览器保持已确认画布和本地草稿两份状态，收到更新后重放未保存的字段。网络响应不确定时保留原请求 ID、原参数和后续草稿；恢复连接后先确认原事务，再保存继续输入的内容。冲突弹窗提供草稿和明确的解决操作。

人工删除也使用共享的引用清理规则；清理产生的正文变化按基准版本参与冲突检测。发送 Agent 消息或立即保存时读取编辑器当前快照，避免遗漏尚未经过防抖上报的最后一次输入。

页面只更新变化的节点和连线，保留视角、选择、输入焦点与已打开的大图。Agent SSE 事件触发追赶，后台轮询补齐断线期间的画布变化。所有业务弹窗复用 `AppModal`。

## 问题、停止与恢复

新会话、原生子线程、事件和待答问题独立持久化。`RUNNING / WAITING / STOPPED / PAUSED / IDLE / FAILED` 描述会话状态。

问题写入数据库和 `canvas_apply` 使用同一会话行锁。任何问题待答时，整个团队的画布写入停止；人工编辑继续可用。只接受用户实际提交的答案，不用预选项或超时回答。原生请求被清除后，问题仍保留，收到答案后恢复原线程。

停止先增加执行代次，再中断原生轮次；旧代次的迟到调用不能提交。回答已经停止的会话只记录答案，用户点击继续后才恢复。API 重启将运行中的会话标记为待恢复，保留待答问题；回答续跑前重新读取画布。

当前部署由单个 API 进程拥有 Harness；画布事务支持并发请求，水平扩容 API 前需增加会话运行权归属或固定路由，不能让多个进程同时恢复同一线程。

## 验证与本地验收

自动化覆盖：原子批量与别名、复制/删除、草稿和布局范围、字段并发与冲突、重复请求、团队待答锁、停止后迟到调用、重启与问题恢复、自动保存丢失响应、页面焦点和大图稳定性。

本次通过 Contracts 78 项、API 338 项、Web 178 项及 Chromium 27 项测试，并通过全仓类型检查。另有 1 项依赖外部 MySQL 的集成测试因未配置数据库跳过；事务和容器实测使用 SQLite。

原生协议测试分别运行 V1、V2，检查四个动态工具、真实子线程收到分工、官方提问及回答续跑：

```sh
pnpm build
node apps/api/scripts/smoke-codex-responses.mjs v1
node apps/api/scripts/smoke-codex-responses.mjs v2
```

真实模型验收使用 `smoke-canvas-agent-live.mjs` 与 `smoke-canvas-agent-recovery.mjs`，由 `UVB_AGENT_TOKEN_FILE` 指向已有登录令牌文件；脚本不输出凭据，不运行生成节点。Codex GPT-6-Astra 和 DeepSeek V4 Flash 已分别完成读取、提问、回答、原生子智能体写入，以及 API 容器重启后的真实回答续跑。

```sh
docker compose -p uvb-canvas-agent -f compose.yaml -f compose.agent.yaml up -d --build
```

验收页面 `http://localhost:55010`，API `http://localhost:55011`。独立数据卷 `uvb_canvas_agent_acceptance_20260915`；本机验收卷使用原数据的副本，主实例保持在 55000。全新数据卷走常规初始化。已提供 MySQL、PostgreSQL、SQLite 迁移；本次实际容器和事务验收使用 SQLite。

### 55000 交付

2026-09-15 按用户要求，将提交 `768eeea` 构建的 API、Worker、Web 镜像部署到原 `universal-video-workbench` Compose 项目，页面改用 `http://localhost:55000`，API 使用 55001。沿用原数据卷 `universal-video-workbench_uvb_data`、运行配置和宿主机 CLI 连接；源码继续保留在本功能分支。

替换前确认没有运行中的生成任务，备份并校验 SQLite 数据库及配置，保留旧镜像标签用于回退。迁移后账号、素材数量和全部画布内容校验一致，登录与 Agent 接口检查通过。55010 的临时验收容器已停止，其数据卷保留。

### 侧栏、设置和执行详情

右侧使用“节点 / 智能体”标签。点击画布或大纲中的节点会切回节点检查器；切换标签保留智能体会话、未发送正文及正在运行的任务。提示词复用现有 Tiptap 编辑器，通过 `@` 选择当前画布节点；发送稳定的 `{{node:ID}}` 引用，服务端验证节点归属，将引用加入上下文并保存可读名称。切换只读状态不发出正文修改事件。

供应商、模型、推理强度、代理和 Codex 登录统一放在系统设置的 `AppModal` 中。`GET/PUT /canvas-agent/settings` 将默认配置按用户保存在 `AgentProviderSetting.canvasAgentBrain`，新会话读取默认值，已有会话沿用原配置。退出 Codex 保留用户设置。原生模型目录在未登录时仍然可用，目录加载与账号登录独立处理，失败显示原因和重试入口；开始 Codex 任务仍检查登录状态。

工具事件保存参数、实际结果、耗时和错误，图片结果只保存描述标记。页面以稳定调用 ID 合并开始与完成事件，展开状态不被流式更新重置。协作事件和子线程公开消息保存分工正文；子智能体可进入独立视图查看任务、消息和工具过程，快照与实时通知按条目 ID 合并。

本次侧栏改动通过 API 342 项、Web 181 项和 Chromium 31 项回归测试，以及 API/Web 类型检查和 Docker 构建。外部 MySQL 集成测试仍因未配置数据库跳过。浏览器覆盖未登录模型列表、加载失败重试、全局模型保存、Tiptap 引用与草稿保留、重复点击节点切换标签、工具展开、子线程详情，以及原有大图稳定性、画布同步和弹窗滚动/焦点行为。

已重新部署到原 55000 实例，迁移增加默认配置字段。部署前无活动任务，备份校验通过；部署后 1 个账号、10 个未删除画布、317 个未删除素材及全部画布正文哈希保持一致。真实浏览器确认 Codex 账号已登录，设置弹窗列出 5 个原生模型，标签切换与 Tiptap 引用可用且无页面异常。备份与验收截图保存在忽略提交的 `artifacts/deploy-agent-ui-55000-20260915-183823` 和 `artifacts/agent-ui-55000-*.png`；旧镜像保留 `before-agent-ui-20260915-183823` 标签。

### 阶段、Markdown、歌曲与 MiniMax 提示词

设置页的 Agent 卡片与其他配置使用同一 980px 内容边界，编辑入口保持一致。侧栏正文由 `react-markdown` 和 `remark-gfm` 渲染标题、列表、表格、链接和代码，不插入模型生成的 HTML。长名称在摘要处省略并提供完整标题，正文自然换行，表格和代码在自身范围内滚动；输入仍复用 Tiptap 节点引用。

启用 Codex 官方 `update_plan`，模型自行命名当前任务的阶段。`turn/plan/updated` 按会话、线程和轮次保存；工具开始或协作调度时记录当时 `inProgress` 阶段的名称和序号。页面将同阶段连续调用默认折叠为一行，显示数量及失败状态；展开后仍可查看单次调用参数、结果、耗时及实际修改。主线程、子线程及下一轮次的阶段相互隔离。历史调用没有计划时按用途归类，消息顺序不变，流式完成不重置已展开的条目。

增加两个按需读取的歌曲工具，Codex、DeepSeek 及继承上下文的子线程共用：

| 工具 | 行为 |
| --- | --- |
| `music_search` | 按歌名、歌手和专辑筛选，或按关键词搜索；只返回录音元数据、真实记录 ID、时长、歌词和时间标签可用性。已知歌名时优先结构化筛选。 |
| `music_lyrics` | 根据搜索结果的记录 ID 读取该录音版本的纯文本歌词和已有 LRC 时间标签，同时返回来源 URL。 |

来源为 [LRCLIB 公开接口](https://lrclib.net/docs)，无需 API Key。遵守其 User-Agent、串行请求和间隔要求：同一 API 进程共享队列，请求间隔 300ms，10 秒超时；相同并发请求合并，最多缓存 100 项、1 小时。429 根据 `Retry-After` 冷却，不立即重试；来源不可用与无匹配结果分别返回。来源覆盖及时间标签取决于具体录音版本，不提供听音识曲或音频节拍分析。已知信息足够时直接查询，版本无法判断才提问；不得编造歌词或精确卡点。

新会话的默认指引优先选择已启用的 AutoDL MiniMax H3、768p，沿用用户指定的其他配置及现有节点选择。[AutoDL 模型说明](https://www.autodl.art/large-model/comfyui/minimax_h3_image_audio_to_video_v2_15s) 确认支持 768p。普通多图视频优先 `minimax_h3_lightx2v_v5_15s`，需音频参考时使用对应的图音视频模型；可用容量、时长和画幅仍以 contracts 中的模型能力为准。

写视频提示词前，`canvas_capabilities({nodeTypes:["generate.video"],guide:"minimax-h3"})` 按需返回项目已有 `h3-prompt-writing` v2.0.0 提示词及固定版本的官方参考文件。普通能力查询只返回指南入口，避免每次读取画布都重复载入全文。主智能体将主体绑定、时间段、镜头连续性、声音规则及视频参数传给负责提示词的子智能体。

Codex 0.154.0 的 `dynamicTools` 只可在 `thread/start` 注册，`thread/resume` 无工具替换参数。因此新增歌曲工具和指南参数在新会话生效，旧会话继续保留原工具签名和历史；不静默重建原生线程。原生 V1/V2 协议测试同时验证六个动态工具、主子线程 AI 阶段、官方提问和回答续跑。

本轮通过 API 351 项（另 1 项外部 MySQL 测试跳过）、Web 186 项、Chromium 35 项、API/Web 类型检查及 Docker 构建。两项旧浏览器流程的模拟接口同步到增量保存，断言同步到统一的“图片生成”入口。覆盖设置页同宽对齐、Markdown 与长文本、阶段展开与流式稳定、协作状态、旧会话重放、节点引用、复制、弹窗以及大图稳定性。

Codex GPT-6-Astra 和 DeepSeek Flash 在新容器中分别完成真实 `music_search`、`music_lyrics`、H3 Skill 读取与官方 AI 阶段命名；同一首歌返回有歌词及 LRC 的明确录音版本。只读验收不生成媒体，临时项目及其会话已清理。真实浏览器验证 55000 设置页、AutoDL 默认值、5 个 Codex 模型以及旧会话的 Markdown 和折叠分组，无页面异常。

本轮已部署到原 55000 实例，未增加数据库迁移。按用户要求通过现有设置接口保存默认视频服务为 AutoDL / `minimax_h3_lightx2v_v5_15s`，新节点使用共享默认逻辑的 768p，保留生文、生图默认值及已有节点配置。部署和验收前后，1 个账号、10 个未删除画布、317 个未删除素材及全部画布内容哈希一致。备份位于 `artifacts/deploy-agent-redesign-55000-20260915-193009`，回退镜像保留 `before-agent-redesign-20260915-193009` 标签；截图与脱敏验收记录位于 `artifacts/agent-redesign-*`。
