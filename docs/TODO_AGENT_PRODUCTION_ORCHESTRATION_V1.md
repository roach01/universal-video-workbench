# Agent 制片编排架构实施 TODO

> 已于 2026-09-15 废弃，仅供历史查阅；当前实现以 ADR-0014 为准。

> 对应 PRD：[Agent 制片编排架构 PRD v1](./PRD_AGENT_PRODUCTION_ORCHESTRATION_V1.md)
>
> 状态：迭代中（P0 核心链路与一条真实供应商链路已验证）
>
> 更新日期：2026-09-04
>
> 推荐拆分：PR0–PR5，按依赖逐步启用 Feature Flag

## 1. 实施原则

- 所有新能力先在 `AGENT_PRODUCTION_PLAN_V1` 下开发，默认生产关闭。
- Canonical Prisma schema 仍是 MySQL；SQLite/PostgreSQL schema 由现有脚本生成，但三套 migration 必须提交并验证。
- `packages/contracts` 先定义严格 Zod Schema，再实现 API、存储、前端和 Runtime。
- 专家 Agent 运行在应用托管、无动态工具的隔离 worker thread；Root Director 是唯一动态业务工具调用者。
- ProductionPlan 到 CanvasGraph 的转换必须是 TypeScript 确定性编译，不允许再调用模型。
- 每个 PR 都必须有测试、错误码、事件和回退路径，不能只改 Prompt。
- 文档里的 `[ ]` 表示未开始，`[~]` 表示进行中，`[x]` 表示完成。

### 1.1 当前迭代快照

本节是当前分支的状态总览；下方 AP 清单继续保留细粒度拆分与后续加固项。

- [x] Contracts、canonical hash、六张制片表及 MySQL/SQLite/PostgreSQL migrations 已实现并在隔离数据库验证。
- [x] 确定性路由、应用托管隔离专家、Role Profile、严格结构化输出、真实 worker 身份绑定与独立 Critic 已接通。
- [x] 成片镜头与 Provider 生成母片已拆成两层时间；`sourceRange` 明确记录取用区间。
- [x] G0–G9 门禁、确定性编译、预览回执、Root-only 原子提交与幂等审计已实现。
- [x] Agent 面板已显示角色、Artifact、Review、Gate、Preview 与 Commit 进度；Director 只接收有界 Artifact 摘要。
- [x] Docker 真实 Agent brain 全链路及一组关键帧图片/对应视频小额验证完成；真实视频抽帧人工验收通过。
- [ ] Shadow 观测、规模/对抗测试、错误定位交互与默认启用仍属后续发布工作。
- [ ] `AGENT_PRODUCTION_MEDIA_QC` 下的真实产物自动质检仍是独立 P1，不属于本轮 P0。

## 2. 关键路径

```text
PR0 基线与 ADR
  → PR1 Contracts + Storage
  → PR2 Role Router + Typed Artifacts + Review Adoption
  → PR3 Deterministic Compiler + Root-only Commit
  → PR4 Rhythm/Provider Gates + UI + Real Agent E2E
  → 默认启用 P0
  → PR5 Generated Media QC
```

PR1 内的 Contract、Hash 和数据库工作完成后，PR2 的角色实现与 PR3 的纯编译器可部分并行；高层 Commit 工具必须等 Review/Gate 契约稳定后接入。

## 3. PR0 — 决策冻结与回归基线

### AP-001：新增架构 ADR

- [x] 新建 `docs/adr/0012-typed-production-plan-and-deterministic-canvas-compiler.md`。
- 范围：正式记录“一位 Director、条件式只读专家、确定性编译器、Root-only Commit、P1 Media QC”的决策。
- 依赖：无。
- 完成标准：说明替代方案、兼容策略、负面后果和回滚；不与 ADR-0006/0007/0009/0010 冲突。

### AP-002：固定当前行为 Fixture

- [ ] 为现有故事确认、MV 资产审查、逐镜审查、Stop、续聊、Undo、聚焦模式和 Root-only 工具建立回归 Fixture。
- 建议文件：
  - `apps/api/test/fixtures/agent-production/`
  - `apps/api/test/agent-sessions.service.test.ts`
  - `apps/api/test/codex-agent-runtime.test.ts`
- 依赖：无。
- 完成标准：Feature Flag 关闭时，新增代码不能改变现有事件和画布结果。

### AP-003：Feature Flag 与配置面

- [ ] 增加 `AGENT_PRODUCTION_PLAN_V1`，支持 `off / shadow / on` 三态。
- [ ] 增加 `AGENT_PRODUCTION_MEDIA_QC`，默认 `off`。
- 建议文件：`apps/api/src/server-config/`、`apps/api/src/system-settings/`、`packages/contracts/src/index.ts`。
- 完成标准：非法值启动失败；状态可在管理设置中读取；日志输出启用状态但不泄露密钥。
- 测试：server-config、system-settings、environment 单测。

### AP-004：建立 10 个黄金制片案例

- [ ] 建立以下 Fixture：单镜快速路径、30 秒短剧、60 秒多地点短剧、MV、用户人物参考、状态变化道具、严格首帧不受支持、Provider 时长不兼容、续聊改结局、预览后 revision 冲突。
- 建议文件：`packages/contracts/test/fixtures/production-plan/`。
- 完成标准：每个 Fixture 包含输入请求、baseline、Artifacts、预期 Gate 结果、CanvasMutationPlan 和预期语义图。

## 4. PR1 — Typed Artifacts、Hash 与持久化

### AP-101：定义角色与路由 Contract

- [ ] 新增 `productionRoleSchema`、`productionWorkflowProfileSchema`、`roleAssignmentPlanSchema`。
- 角色：`DIRECTOR / STORY_EDITOR / CONTINUITY_DESIGNER / CINEMATOGRAPHER / EDITOR / PROMPT_AUTHOR / CRITIC / MEDIA_QC`。
- 档位：`DIRECT_EDIT / SINGLE_SHOT / MULTI_SHOT / STORY_TO_PRODUCTION / MEDIA_REVIEW`。
- 建议文件：先拆出 `packages/contracts/src/production-plan.ts`，由 `index.ts` 导出，避免继续膨胀单文件。
- 完成标准：strict schema；未知角色或重复必需角色报稳定错误。

### AP-102：定义 Artifact 通用信封

- [ ] 实现 `productionArtifactEnvelopeSchema`。
- [ ] 包含 id、planId、sessionId、kind、schemaVersion、artifactVersion、status、authorRole/threadId、basedOn Hash、contentHash、时间与失效原因。
- [ ] 对不可变字段和 `DRAFT / ACCEPTED / INVALIDATED` 状态转换建立校验。
- 依赖：AP-101。
- 测试：篡改 content、缺 authorThreadId、旧 basedOn Hash、非法状态转换必须失败。

### AP-103：定义 `StoryPlan v1`

- [ ] 兼容现有 `agentStoryProposalSchema`，补充开始/结束时间、反转、情绪变化、事实/假设、视觉和镜头基线。
- [ ] 编写 `AgentStoryProposal → StoryPlan v1` 兼容转换器。
- 依赖：AP-102。
- 完成标准：现有 story-approval UI 仍可渲染；转换不丢失原字段。

### AP-104：定义 `AssetBible v1`

- [ ] 实现 characters、costumes、locations、props、referenceAssignments、continuityGraph Schema。
- [ ] 校验 continuityKey 唯一；locationId 存在；状态道具同时具备 state0/state1/trigger/fixedStructure/scale。
- [ ] 明确 identity source 与是否需要基础人物三视图。
- 依赖：AP-102。

### AP-105：定义 `EditPlan v1` 与时间基准

- [ ] 使用整数毫秒或整数帧，禁止浮点秒作为内部门禁基准。
- [ ] 实现 Beat、Shot Slot、Transition Intent、Audio Event、Energy Curve Schema。
- [ ] 提供秒 ↔ 整数时间基准的边界转换函数。
- 依赖：AP-102。
- 完成标准：29.97/30 fps 或毫秒配置不会因累加误差产生假空档。

### AP-106：定义 `ShotPlan v1`

- [x] 分开保存 `editRange/editDurationMs` 与 `generationDurationMs/generationTiming`，并用 `sourceRange` 将生成母片映射到成片。
- [x] 包含 shotId/order/location/characters/continuityKeys/firstFrameBlocking/action/camera/performance/dialogue/audio/startState/endState/stableEnding。
- [ ] 支持可选 camera.preview reason。
- [x] 两层时间字段均使用整数毫秒；成片覆盖由 EditPlan 校验，母片时长由 Provider 能力校验。
- 依赖：AP-104、AP-105。

### AP-107：定义 `PromptPackage v1`

- [ ] 图片结构字段、H3 六段、Provider 配置、reference assignments、mentions、编译输出和源 Artifact Hash 全部入 Schema。
- [ ] H3 段名严格限定为当前六段顺序。
- [ ] 分离 authored fields 与 compiled prompt，避免编译注入内容被 Agent 重复写入。
- 依赖：AP-106。

### AP-108：定义 Review、Disposition 与 Approval Contract

- [ ] 实现 `reviewReportSchema`、`reviewIssueSchema`、`issueDispositionSchema`、`planApprovalSchema`。
- [ ] 支持 `PASS / PASS_WITH_WARNINGS / CHANGES_REQUIRED` 与 `BLOCKER / MAJOR / MINOR`。
- [ ] Approval 必须绑定 target artifact/plan Hash；Disposition 必须绑定修订后 Hash。
- 依赖：AP-102。

### AP-109：定义 `ProductionPlan v1` 状态机

- [ ] 实现 `productionPlanV1Schema` 与状态转换函数。
- [ ] 状态：`DRAFT / ANALYZING / AWAITING_STORY_APPROVAL / PLANNED / REVIEWING / READY_TO_COMMIT / COMMITTING / COMMITTED / INVALIDATED / FAILED`。
- [ ] 检查 artifact refs 与 routing.requiredRoles 对齐。
- 依赖：AP-101–AP-108。

### AP-110：Canonical JSON 与 Hash

- [ ] 新建共享 canonical JSON 序列化器，固定对象键顺序、数组语义、Unicode 和时间格式。
- [ ] 使用 SHA-256 计算 contentHash、planHash、compileHash、graphHash 和 userDirectiveHash。
- [ ] Hash 只覆盖合同声明字段，不覆盖数据库时间戳和展示摘要。
- 建议文件：`packages/contracts/src/canonical-json.ts`。
- 依赖：AP-102、AP-109。
- 完成标准：Node 进程、三类数据库往返和重复序列化得到相同 Hash。

### AP-111：Prisma 数据模型

- [ ] 在 `apps/api/prisma/schema.prisma` 新增 `AgentProductionPlan`、`AgentRoleAssignment`、`AgentArtifact`、`AgentArtifactReview`、`AgentPlanApproval`、`AgentPlanCommit`。
- [ ] 添加 session/user/project/canvas 关系、唯一索引、Hash 索引和 onDelete 策略。
- [ ] Approval/Review/Commit 使用 append-only 语义；Artifact 修订不覆盖旧 row。
- 依赖：AP-109、AP-110。

### AP-112：三数据库 Migration

- [ ] 创建 canonical MySQL migration。
- [ ] 运行 `pnpm --filter @uvb/api prisma:schemas` 生成 SQLite/PostgreSQL schema。
- [ ] 分别创建 SQLite/PostgreSQL migration，处理 JSON、Text、索引和外键差异。
- 依赖：AP-111。
- 完成标准：空库 deploy、已有 Fixture 库升级、回滚演练均有记录；禁止连接非目标数据库。

### AP-113：Artifact Repository 与事务

- [ ] 新建 `apps/api/src/agent-production/artifact.repository.ts`。
- [ ] 实现 createRevision、accept、invalidateCascade、listByPlan、getFreshByKind、appendReview、appendApproval。
- [ ] 所有方法显式接收 userId/sessionId，服务端重新验证归属。
- [ ] 并发修订使用唯一约束或乐观锁，不能产生两个“当前版本”。
- 依赖：AP-111、AP-112。

### AP-114：只读 API 与 DTO

- [ ] 增加 production-plan、artifacts、reviews、commit-preview 的 GET API。
- [ ] 使用 Contract DTO 过滤内部 Prompt、隐藏 reasoning 和敏感素材字段。
- [ ] 为旧会话返回 `plan: null`，不伪造历史。
- 建议文件：`apps/api/src/agent-production/`、`apps/api/src/agent-sessions/agent-sessions.controller.ts`。
- 依赖：AP-113。

### AP-115：Artifact 事件

- [ ] 新增 routing、role、artifact、review、gate、preview、commit 事件 Payload Schema。
- [ ] 保证事件 seq 继续单调递增，断线可从 after cursor 恢复。
- [ ] 事件只发摘要/ID/Hash/问题，不发完整隐藏角色 Prompt。
- 依赖：AP-109、AP-113。

### AP-116：PR1 测试门槛

- [ ] Contracts 对每个 Schema 做 success、strict、边界和恶意篡改测试。
- [ ] Repository 覆盖并发版本、cascade invalidation、Hash 新鲜度、跨用户访问和 append-only。
- [ ] 三数据库 integration test 验证 JSON 往返和约束。
- 命令：
  - `pnpm --filter @uvb/contracts test`
  - `pnpm --filter @uvb/api test`
  - Docker 内执行数据库 integration tests。

## 5. PR2 — 条件式角色、专业 Prompt 与评审采纳

### AP-201：任务分类器

- [ ] 新建 `ProductionIntentClassifier`，优先使用确定性信号：请求动作、目标节点、镜头数、目标时长、已有 Artifact、引用素材、工作流类型。
- [ ] 只有无法可靠判断创作意图时才让 Director 补充分类；分类结果仍须通过 Schema。
- [ ] 输出 profile、requiredRoles、optionalRoles、reasonCodes、affectedArtifactKinds。
- 依赖：AP-101、AP-109。
- 完成标准：10 个黄金案例路由稳定；DIRECT_EDIT 不误启全员。

### AP-202：Role Profile Registry

- [ ] 新建版本化 Role Profile：输入 Artifact kinds、输出 Schema、系统指令、检查表、超时、重试次数、可见名称。
- 建议目录：`apps/api/src/agent-production/roles/`。
- [ ] Role Prompt 从服务端注册表加载，不再把全部角色规则塞入 Director Prompt。
- [ ] Profile 版本写入 Artifact metadata，便于重放。
- [ ] 为每次角色工作创建 `AgentRoleAssignment`，保存输入 Hash、Profile 版本、taskPromptHash、绑定子线程、状态和重试次数。
- 依赖：AP-101–AP-108。

### AP-203：Scoped Context Builder

- [ ] 为每个角色构造最小上下文包，只包含用户目标、必要素材事实、目标 Artifact 和依赖摘要。
- [ ] 继承当前 `@` 引用聚焦模式；禁止带入无关画布和 Provider 密钥。
- [ ] 保存 contextHash，不保存隐藏 reasoning。
- 依赖：AP-202、现有 contextSnapshot。

### AP-204：Typed Artifact Ingestion

- [x] Root 调用 `production.prepareAssignment` 后，由后端启动应用托管的 root worker thread；不依赖 native nested collaboration。
- [x] 将 worker completed/failed 结果与 role assignment、threadId、target plan 关联；worker 不暴露动态工具。
- [ ] 从完成输出解析严格 JSON，进行 Schema 校验、规范化、Hash 和保存。
- [ ] 第一次 Schema 失败时给子 Agent 精确字段错误并重试 1 次；第二次失败转为稳定 role failure。
- [ ] Root 提交 Artifact 时验证其 authorThreadId 对应真实已完成子线程，防止伪造评审者。
- 依赖：AP-113、AP-115、AP-202、Codex runtime collaboration reconciliation。

### AP-205：Story Editor

- [ ] 编写 Story Role Prompt 与输出 Schema 绑定。
- [ ] 将事实、假设、时间化 beats、视觉/镜头基线和制作风险纳入输出。
- [ ] 接入现有 `user.ask purpose=story-approval`，Approval 绑定 Story contentHash。
- [ ] 用户 revise 后生成新版本，旧批准和下游自动失效。
- 依赖：AP-103、AP-204。

### AP-206：Continuity Designer

- [ ] 输出人物、穿搭、地点、道具、状态和 referenceAssignments。
- [ ] 读取已有 asset.reference/imageAnalysis；有身份来源时不重复创建基础人物三视图。
- [ ] 对状态道具、手持尺度、交互结构执行 Schema 与规则检查。
- 依赖：AP-104、AP-204、Story approval（适用时）。

### AP-207：Editor / Rhythm

- [ ] 根据总时长、故事 beats、情绪曲线、平台和声音职责生成 EditPlan。
- [ ] 不把所有镜头机械设置成 15 秒；为每个时长选择记录理由。
- [ ] 精确覆盖全片时间基准。
- 依赖：AP-105、AP-204、Story。

### AP-208：Cinematographer

- [ ] 生成 ShotPlan[]：0 秒状态、动作预算、单一主运镜、表演、轴线、首尾衔接和稳定终态。
- [ ] 只列实际出场人物、场景区域和剧情道具。
- [ ] 复杂运镜预览必须有明确原因，不能默认创建。
- 依赖：AP-106、AP-206、AP-207。

### AP-209：Prompt Author

- [ ] 图片 Prompt 只描述画面与构图，不发明视频动作。
- [ ] 视频 Prompt 只描述动作、时序、镜头和声音，不改写已批准故事。
- [ ] 输出结构化 H3 六段、引用职责和 Provider 请求；不手工决定最终媒体编号。
- 依赖：AP-107、AP-208。

### AP-210：Independent Critic

- [ ] 根据任务档位生成所需 Review：Story、Asset、Edit、Shot、Prompt、Final Preflight。
- [ ] 服务端强制 `reviewerThreadId !== target.authorThreadId`。
- [ ] Review 必须绑定 target contentHash；旧 Hash Review 自动陈旧。
- [ ] Critic 不写修订版 Artifact，只给问题与建议。
- 依赖：AP-108、AP-204。

### AP-211：Review Adoption Gate

- [ ] Director 对每条 Issue 写 disposition：`resolved / accepted / waived`。
- [ ] resolved 必须引用修订后 Artifact Hash；accepted 表示有意保留且只允许非 Blocker；waived 需理由且不能跳过权限/Schema/时间/Provider 结构问题。
- [ ] 计算 `adoptedByPlanHash`，证明最新计划采纳了评审结果。
- 依赖：AP-109、AP-210。

### AP-212：依赖失效服务

- [ ] 根据 basedOn Hash 和变更类型做最小范围 cascade invalidation。
- [ ] 覆盖故事、时长/画幅、素材、单镜、Provider 和仅显示名变更。
- [ ] 续聊恢复时重新计算 freshness，不依赖内存状态。
- 依赖：AP-113、AP-205–AP-211。

### AP-213：Director Plan Assembler

- [ ] 提供 `production.inspectPlan`，只返回路由、Artifact 摘要、Review、Issue 和 Gate 状态。
- [ ] 提供 `production.adoptPlan`，引用已验证 Artifact/Disposition 创建新 Plan revision，不接收任意伪造 author/reviewer 字段。
- [ ] Director 只接收 Artifact 摘要、冲突、Issue 和 Gate 状态，生成/修订 ProductionPlan 引用关系。
- [ ] 事实冲突不能静默拼接；记录选择理由或触发 user.ask。
- [ ] Director 不能覆写子 Artifact 的 author/reviewer 身份和 contentHash。
- 依赖：AP-109、AP-211、AP-212。

### AP-214：Stop、Resume、Undo 集成

- [ ] Stop 递增 lease 后拒绝迟到 Artifact、Review 和 Plan 修订。
- [ ] Resume 读取数据库中的最新 Plan/Artifact 状态并建立新 plan revision。
- [ ] Undo 标记对应 Commit undone，历史 Artifact 保留但不能直接当作新鲜提交结果。
- 依赖：AP-113、AP-213。

### AP-215：PR2 测试门槛

- [ ] 覆盖路由、角色 JSON 重试、错误输出、超时、中断、Reviewer 分离、Review 陈旧、Issue adoption、级联失效和续聊恢复。
- [ ] 添加对抗测试：Director 自述“已经审查”但无真实子线程时门禁必须失败。
- [ ] 添加跨租户、聚焦范围和敏感上下文测试。

## 6. PR3 — 确定性编译器与 Root-only Commit

### AP-301：`CanvasMutationPlan v1` Contract

- [ ] 定义 planHash、compileHash、baseRevision、operations、stableKeyMap、warnings、summary。
- [ ] 定义 preview receipt：planHash、compileHash、baseRevision、expiresAt。
- 依赖：AP-109、现有 CanvasOperation Schema。

### AP-302：稳定 ID 与语义映射

- [ ] 为 Artifact/Shot 到节点和组定义 stableKey，例如 `asset:<continuityKey>`、`shot:<shotId>:keyframe`、`shot:<shotId>:video`。
- [ ] 编译时优先匹配已存在的 stableKey，避免续聊重复建节点。
- [ ] stableKey 不直接暴露用户私有内容，也不依赖可变显示名称。
- 依赖：AP-301。

### AP-303：Production Context Compiler

- [ ] 把项目级视觉/镜头/声音/质量常量写 project，把地点包写 scene.locations，把共享变量写 group，把镜头差异写 node。
- [ ] 复用现有 `compileCanvasProductionContext`，禁止复制另一套继承逻辑。
- [ ] 验证 locationId、characterIds 和字段 source mapping。
- 依赖：AP-302、ADR-0009。

### AP-304：Asset Topology Compiler

- [ ] 将 AssetBible 映射为 `asset.reference`、`character.turnaround`、`character-costume.turnaround`、`scene.anchor`、`prop.turnaround`。
- [ ] 已有身份参考时跳过冗余基础人物三视图。
- [ ] 简单场景一个 anchor；复杂空间/状态按 AssetBible 拆分。
- 依赖：AP-303。

### AP-305：Shot Topology Compiler

- [ ] 每镜建立 `shot.keyframe → shot.video`，按需增加 `camera.preview`。
- [ ] 关键帧直接连接本镜实际锚点；视频直接连接关键帧及本镜实际锚点，不递归连锚点来源。
- [ ] 自动设置 productionRole、continuityKeys、referenceRole 和 DAG 边。
- 依赖：AP-304、AP-106。

### AP-306：Mention 与 Reference Binding Compiler

- [ ] 从语义引用生成一致的 prompt、content.template、mentions 和 HTML mention。
- [ ] HTML 使用 `data-type="mention"` 与 `data-id`，不输出裸节点 ID。
- [ ] 根据 Provider 实际输入顺序编译 Subject/Picture/Video/Audio 编号。
- [ ] 静态图只编译为 style/subject/scene/keyframe；当前 ComfyUI 不产生 first/last frame。
- 依赖：AP-305 与现有 Provider 静态规则；AP-401 完成后切换到统一能力表。

### AP-307：Prompt Compiler 复用

- [ ] 图片 authored fields 与项目/场景继承规则合并为最终可见 Prompt。
- [ ] H3 继续调用现有 MiniMax 编译逻辑；补齐精确时长、首帧调度、声音与稳定终态。
- [ ] 加 snapshot tests 防止六段顺序或继承文本漂移。
- 依赖：AP-303、AP-306、AP-107。

### AP-308：纯函数图编译器

- [ ] 新建 `ProductionPlanCompiler`，输入 plan/baseline/capabilities，输出 CanvasMutationPlan，不访问数据库、网络或模型。
- [ ] 在内存应用全部 Operations，运行 graph/schema/DAG 校验后计算 compileHash。
- [ ] 相同输入结果稳定；输出不依赖当前时间和随机 ID。
- 建议目录：`apps/api/src/agent-production/compiler/`，可复用的纯函数下沉 `packages/contracts`。
- 依赖：AP-301–AP-307。

### AP-309：Gate Engine

- [ ] 实现 G0–G9 的统一 GateResult 与稳定错误码。
- [ ] 区分 blocker/warning；权限、Schema、时间覆盖、过期 Review、非法 Provider 引用、revision/lease 永远不可 waive。
- [ ] 每个错误包含 artifactId、targetPath、message、suggestedFix。
- 依赖：AP-211、AP-308。PR3 先接入已有 temporal/reference/provider 规则；AP-401–AP-406 在 PR4 扩展并替换相应 Gate 实现。

### AP-310：Preview Service

- [ ] 生成新增/修改/删除节点、组和边的摘要，以及镜头/总时长/警告。
- [ ] 删除既有节点、覆盖用户手工 Prompt 或改变项目级常量标记为 destructive。
- [ ] 保存短时 preview receipt，commit 必须匹配其 planHash/compileHash/baseRevision。
- 依赖：AP-308、AP-309。

### AP-311：原子 Commit Repository

- [ ] 事务内重新检查用户、项目锁、Root thread、lease、baseRevision、planHash、preview receipt。
- [ ] 在内存得到最终 graph 后写一个 CanvasVersion/revision、AgentOperation 与 AgentPlanCommit。
- [ ] `(sessionId, requestId)` 幂等；同 key 不同 Hash 报冲突。
- [ ] 任一写入失败整体回滚。
- 依赖：AP-112、AP-310。

### AP-312：Root-only 高层工具

- [ ] 增加 `canvas.commitProductionPlan` / `canvas_commit_production_plan`，支持 preview 与 commit。
- [ ] 复用现有 `toolContext.threadId === directorThreadId` 检查。
- [ ] 子线程、过期 lease、错误项目/画布调用时返回稳定错误并产生可见 tool.failed 事件。
- 依赖：AP-311。

### AP-313：兼容适配与切换

- [ ] `off`：完全走现有 `canvas.create/group/apply`。
- [ ] `shadow`：现有路径照常写，后台生成 Plan/Compile 对比但不提交。
- [ ] `on`：生产型请求只暴露高层 Commit；DIRECT_EDIT 可按配置保留低层工具。
- [ ] 记录 shadow semantic diff，不记录隐藏 Prompt。
- 依赖：AP-312、AP-003。

### AP-314：拆分 `agent-sessions.service.ts`

- [ ] 拆成 Session Orchestrator、Role Router、Artifact Service、Review Gate、Prompt/Context Builder、Canvas Tool Adapter、Commit Service。
- [ ] Controller 与 Store 公共行为保持兼容。
- [ ] 每次拆分先用 characterization tests 固定行为，禁止“大文件重写后再补测试”。
- 依赖：AP-204、AP-309、AP-312。

### AP-315：精简 Director 工具与 Prompt

- [ ] Director 只接收 inspect/status/ask/assets/vision/preview/commit 等高层能力。
- [ ] 从 Director Prompt 移除 H3 编号、mention HTML、低层操作 type、批次拆分和完整角色 checklist。
- [ ] 规则分别落到 Contract、Role Profile、Gate 和 Compiler。
- [ ] 建立 Prompt token 基线，比较总长度与任务相关有效上下文。
- 依赖：AP-202、AP-313、AP-314。

### AP-316：PR3 测试门槛

- [ ] 黄金 Fixture 的 compileHash 与语义图 snapshot 稳定。
- [ ] 覆盖现有节点匹配、更新、删除预览、引用编号、DAG、12+ 操作内部提交、200 节点边界、幂等、事务回滚、Stop、stale revision 和并发 Commit。
- [ ] 对每个子 Agent 写入尝试做服务端拒绝测试。

## 7. PR4 — 节奏、Provider、Prompt 门禁、UI 与真实验证

### AP-401：Provider Capability Registry

- [ ] 为 ComfyUI、AutoDL、APIMart 和后续 Provider 建统一能力接口。
- [ ] 字段覆盖 duration、aspectRatio、resolution、image/video/audio input limit、reference roles、first/last/motion/audio 能力、排序规则和 revision。
- [ ] 计划冻结 capabilityRevision；变化后触发 Prompt/Compile 失效。
- [ ] 用户指定 Provider 不可用时阻塞并给选项，禁止静默替换。
- 建议目录：`apps/api/src/providers/capabilities/`，共享 DTO 在 contracts。

### AP-402：全片 Temporal Gate

- [ ] 验证 beats 与 shots 从 0 连续覆盖目标时长，无 gap/overlap。
- [ ] 验证 shot duration 与 Provider 能力、镜内 timing 与 shot duration。
- [ ] 验证最终稳定段约 0.5 秒，不把它重复加到总时长外。
- [ ] 对所有镜头无理由等长给出 `UNJUSTIFIED_UNIFORM_RHYTHM`。
- 依赖：AP-105、AP-106、AP-401。

### AP-403：连续性 Gate

- [ ] 验证 continuityKey 唯一、Anchor 存在、每镜实际引用完整。
- [ ] 验证上一镜 END_STATE 与下一镜 START_STATE 的人物、道具状态、朝向和地点衔接。
- [ ] 验证关键帧/视频没有递归扇入锚点制作来源。
- [ ] 跳轴、瞬移或道具状态倒退以明确 issue code 输出。
- 依赖：AP-104、AP-106。

### AP-404：图片 Prompt Linter

- [ ] 检查目的、场景、主体、构图/机位、光线/色彩、连续性、负约束、size/resolution/count/provider。
- [ ] 非 style 参考改变画风时报错；图片 Prompt 混入 H3 标签时报错。
- [ ] 提示词过度重复继承常量时给 warning。
- 依赖：AP-107、AP-401。

### AP-405：H3 视频 Prompt Linter

- [ ] 检查六段名称/顺序、精确 duration、0 秒状态、连续 timing、主动作链、唯一主运镜、对白/声音和稳定终态。
- [ ] 检查无建立前奏、无无关蒙太奇、无其他地点转场。
- [ ] 无实际 audio 输入却要求继续音乐母版时阻塞或改为 post-production N/A。
- 依赖：AP-107、AP-401、AP-402。

### AP-406：Reference Semantics Gate

- [ ] 验证每条媒体边有 referenceRole 且 Provider 支持。
- [ ] 对静态 keyframe 伪造 first/last frame 返回 `UNSUPPORTED_TEMPORAL_REFERENCE`。
- [ ] 验证 Subject/Picture/Video/Audio 各自编号序列，不混用。
- [ ] 验证提示词引用、mentions、HTML 和边一致。
- 依赖：AP-401、AP-306。

### AP-407：制片计划 UI

- [ ] 在 `AgentPanel` 增加可折叠 `ProductionPlanPanel`。
- [ ] 显示档位、角色状态、Artifact 版本、总时长覆盖、镜头节奏、Issues、Preview 和 Commit 状态。
- [ ] 不把子 Agent 全量输出重复到主聊天；详情仍从子 Agent 入口打开。
- [ ] 支持 Story Approval 与 destructive preview 的键盘操作、焦点管理和屏幕阅读器状态。
- 建议文件：`apps/web/src/components/ProductionPlanPanel.tsx`、`apps/web/src/components/AgentPanel.tsx`、`apps/web/src/lib/agent-events.ts`。
- 依赖：AP-114、AP-115、AP-310。

### AP-408：可修复错误体验

- [ ] Gate issue 点击后定位到 Artifact/Shot/Prompt 字段，不只显示“验证失败”。
- [ ] Provider 不兼容时给出“拆镜头 / 改时长 / 改引用 / 改 Provider”选项。
- [ ] stale plan 时展示画布在预览后发生的变化，允许重新预览，不允许强制覆盖。
- [ ] Agent brain 未配置时启动前阻塞并链接到设置。
- 依赖：AP-309、AP-401、AP-407。

### AP-409：Shadow 对比工具

- [ ] 对同一请求比较旧 Director 操作与新 Compiler 的节点类型、productionRole、continuityKeys、edges、Prompt 编译和总时长。
- [ ] 忽略无语义的 ID/坐标差异，输出稳定 semantic diff。
- [ ] 差异只记录到开发诊断，不污染用户对话。
- 依赖：AP-313、黄金 Fixtures。

### AP-410：真实 Agent Brain E2E

- [x] Docker 启动 API/Web/Worker/MySQL，使用已配置 DeepSeek Agent brain；本次 API 实际运行时为 SQLite，MySQL 容器健康但不是该次链路的数据源。
- [x] 完成一次不调用生成 Provider 的 8 秒两镜头全流程：路由、6 类角色、审查、预览、Commit。
- [ ] 再补一个 30 秒、至少 4 镜头规模案例，确认更大 Artifact 数与节奏差异。
- [x] 验证主对话、专家详情、SSE、Stop/Resume、长上下文压缩和画布结果；Undo/stale conflict 的完整浏览器自动化仍归 AP-412。
- [x] 保存脱敏的 planHash/compileHash、角色时长、Schema 重试与 Gate 失败证据，不保存账号凭据。
- 依赖：AP-407、AP-408。

### AP-411：真实 Provider 小额验证

- [x] 经用户明确授权，生成 2 张锚点图、1 张关键帧和 1 条 AutoDL H3 短视频。
- [x] 人工核对 Prompt、3 张参考素材排序、`scene / subject / keyframe`、成片/母片时间、0 秒状态与终态。
- [x] 结构通过；本次单样本图片与视频抽帧视觉质量通过。实际文件 6.583 秒而请求/元数据为 6 秒，已转入 AP-503，不能外推为全局质量保证。
- 依赖：AP-410；必须由用户明确授权付费调用。

### AP-412：PR4 测试门槛

- [x] Web component tests 覆盖计划状态、Issue、Preview、断线恢复、键盘和失败状态。
- [x] 现有 Playwright 回归 3/3 通过：主画布交互、四层制作上下文/撤销、受限 Agent 编排。
- [ ] Playwright E2E 覆盖完整生产路径与 DIRECT_EDIT 快速路径。
- [x] 在同一 checkout 运行 contracts/api/web tests：81 + 379 + 152 = 612 通过，API 另有 1 跳过；真实链路在 Docker 服务中验证。
- [x] `pnpm typecheck`、`pnpm build`、`git diff --check` 全部通过。

## 8. PR5 — 真实生成产物 QC（P1）

### AP-501：产物与计划溯源

- [ ] RunArtifact 保存 shotId、promptPackageId、planHash、compileHash、provider capabilityRevision。
- [ ] 只允许检查与当前 Run 快照匹配的产物；旧产物明确标记 stale。
- 依赖：P0 默认路径稳定。

### AP-502：图片 QC Role

- [ ] 检查人物身份、穿搭、道具结构/状态、场景、构图、光线、禁用项、文字水印、肢体和明显瑕疵。
- [ ] 输出字段级 MediaReviewIssue 与置信度；低置信度要求人工检查，不伪装确定事实。
- [ ] 只读，不写画布。
- 依赖：AP-501、支持视觉的 Agent brain。

### AP-503：视频 QC Role

- [ ] 以 ffprobe/解码结果检查真实时长，不信任请求参数或 Provider 元数据；检查动作链、镜头运动、首尾状态、跨镜连续性、轴线、闪烁、形变、对白与声音。
- [ ] 支持抽帧 + 元数据；不能只看封面帧判断整段视频。
- [ ] 输出定位到时间码的问题。
- 依赖：AP-501、视频抽帧/元数据读取能力。

### AP-504：修复规划器

- [ ] 将 QC Issue 映射为 `accept / manual_check / rewrite_prompt / regenerate_shot / repair_downstream`。
- [ ] 默认最小影响范围，单镜失败不重做全片。
- [ ] 计划或连续性根因回流相应 P0 角色，不能仅让 Prompt Author 掩盖。
- 依赖：AP-502、AP-503。

### AP-505：成本与用户批准

- [ ] 根据 Provider/模型、节点数量、分辨率和次数显示预估成本与上限。
- [ ] append-only 记录批准对象、范围、上限和时间；计划变化后批准失效。
- [ ] 无法估价时显示“未知”，不得显示 0。
- 依赖：AP-504、Provider 价格接口；价格数据需注明版本时间。

### AP-506：受控再生成

- [ ] 只有用户批准后才能排队；每镜默认最多 2 次自动建议循环。
- [ ] 每次生成都创建新 Run/Artifact，不覆盖旧结果。
- [ ] Stop 或成本上限触发后停止后续任务。
- 依赖：AP-505。

### AP-507：Media QC UI

- [ ] 在每镜显示通过/警告/失败、时间码问题、建议修复、影响范围和成本。
- [ ] 用户可逐条接受、忽略或手工修改，忽略必须保留理由。
- [ ] 提供原产物与新产物并排比较，不自动删除旧产物。
- 依赖：AP-506。

### AP-508：PR5 测试门槛

- [ ] Fixture 覆盖人物漂移、道具状态错误、首帧误判、动作未完成、跳轴、闪烁、音画不符和低置信度。
- [ ] 验证无批准零次付费调用、循环上限、Stop、成本上限、重试幂等和旧产物保留。
- [ ] 至少一次人工盲评比较“无 QC”和“有 QC”结果，不只统计接口成功率。

## 9. 横向工程任务

### AP-601：稳定错误码目录

- [ ] 建立生产计划错误码枚举和文档。
- 必含：`ARTIFACT_SCHEMA_INVALID`、`ARTIFACT_STALE`、`STORY_APPROVAL_REQUIRED`、`REVIEWER_NOT_INDEPENDENT`、`REVIEW_NOT_ADOPTED`、`TEMPORAL_GAP`、`TEMPORAL_OVERLAP`、`UNSUPPORTED_TEMPORAL_REFERENCE`、`PROVIDER_CAPABILITY_MISMATCH`、`STALE_PLAN`、`IDEMPOTENCY_CONFLICT`、`SESSION_LEASE_EXPIRED`、`COMPILE_GRAPH_INVALID`。

### AP-602：性能与规模

- [ ] 为 1、10、50、100 镜头 Fixture 测量 Schema、Hash、Gate、Compile、Preview 和事务耗时。
- [ ] 限制单计划 Artifact 数、镜头数、节点数和 JSON 大小，超限给可操作错误。
- [ ] Director 上下文只传摘要，详细 Artifact 按 ID 读取。

### AP-603：安全审计

- [ ] 对 Root thread 伪造、跨用户 Artifact ID、跨项目 canvasId、过期 lease、重放 approval、篡改 Hash、恶意 mention HTML 做测试。
- [ ] 确认日志、SSE 和错误不泄露密钥、隐藏 Prompt、原始 reasoning 或其他用户素材。

### AP-604：可观测性面板

- [ ] 指标覆盖角色耗时/Token、Schema 重试、Artifact 失效、Review issue、Gate 错误、Compile/Commit、回滚、用户放弃阶段和 P1 成本。
- [ ] Trace 使用 sessionId/planId/artifactId/requestId 关联，不记录完整私有内容。

### AP-605：开发文档

- [ ] 更新主 PRD、ADR 索引、API 文档、事件类型、数据库迁移说明和本地 Docker 验证步骤。
- [ ] 增加“如何新增角色”“如何新增 Artifact kind”“如何新增 Provider capability”的维护指南。

## 10. 每个 PR 的 Definition of Done

- [ ] 需求范围与关联 AP 编号写进 PR 描述。
- [ ] Contracts、API、数据库、前端和事件的版本兼容已检查。
- [ ] 新逻辑有单元测试；跨模块行为有 integration test；关键用户路径有 E2E。
- [ ] Docker 环境验证使用明确的本地数据库 URL，未触碰非目标数据库。
- [ ] `pnpm typecheck` 通过。
- [ ] `pnpm test` 或经过说明的相关测试集合通过，并记录准确数量。
- [ ] `pnpm build` 通过。
- [ ] `git diff --check` 通过。
- [ ] Feature Flag 关闭路径通过回归。
- [ ] Stop、stale revision、权限和幂等至少各有一个失败测试。
- [ ] 没有把模型输出、静态检查或接口 200 误称为真实成片质量通过。
- [ ] 文档和稳定错误码同步更新。

## 11. 发布清单

### Shadow 阶段

- [ ] `AGENT_PRODUCTION_PLAN_V1=shadow`。
- [ ] 至少收集 50 次非敏感 semantic diff，按任务档位分析差异。
- [ ] 0 次子 Agent 写入、0 次跨项目引用、0 次静默 Provider 替换。
- [ ] Compiler 与旧路径差异均有明确原因或修复项。

### 小流量阶段

- [ ] 仅开发/测试账号启用 `on`。
- [ ] 完成真实 Agent brain E2E、Stop/Resume/Undo、stale conflict 和数据库备份恢复演练。
- [x] 至少一条真实图片和视频小额测试经用户授权并人工验收。

### 默认启用

- [ ] PRD P0 验收项全部通过。
- [ ] 关键错误率、计划放弃率、Compile 回滚率在阈值内；阈值在灰度前由团队写入运行手册。
- [ ] 兼容低层路径保留一个发布周期并验证一键回退。
- [ ] 默认启用后继续保留 Media QC 为独立 P1 Flag。

## 12. 下一轮推荐迭代范围

P0 核心链路和单条真实生成链已经成立，下一轮按发布风险排序：

1. AP-004、AP-316、AP-410、AP-412：补齐 30 秒/4 镜头、100 节点边界、DIRECT_EDIT、Stop/Resume/Undo/stale conflict 的自动化 E2E。
2. AP-501–AP-503：先做只读媒体溯源、ffprobe 元数据与视频抽帧 QC；本次真实运行已证明 Provider 声明时长可能与文件时长不一致。
3. AP-408：把 Gate/Provider 错误定位到具体 Artifact、字段和节点，并为可信结果主机提供受控修复入口。
4. AP-409、AP-604：进入 Shadow，收集至少 50 次脱敏 semantic diff、角色耗时、Schema 重试、Gate/Compile/Commit 指标。
5. AP-505–AP-507：只有在 QC 稳定后再开放带成本上限和用户批准的局部再生成闭环。

完成 1–4 后再考虑默认启用；Media QC 在达到足够准确率前继续作为独立 Feature Flag，不阻塞用户手工判断。
