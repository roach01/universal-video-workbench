# Agent 制片编排架构 PRD

> 已于 2026-09-15 废弃，仅供历史查阅；当前实现以 ADR-0014 为准。

> 版本：v1.2
>
> 状态：核心链路与真实 Provider 链路已验证，发布前加固中
>
> 日期：2026-09-04
>
> 适用范围：全能视频工作台 Agent 会话、生产计划、画布编排与提示词编译
>
> 关联文档：[主 PRD](./PRD.md)、[ADR-0006](./adr/0006-interruptible-canvas-agent-orchestration.md)、[ADR-0007](./adr/0007-agent-owned-story-quality-gates.md)、[ADR-0009](./adr/0009-multi-scene-production-context.md)、[ADR-0010](./adr/0010-h3-temporal-prompts-and-reference-binding.md)

## 1. 结论先行

下一版采用“一位主导演 + 条件式专业子 Agent + 确定性画布编译器”的架构。

- **主导演（Showrunner / Director）**是唯一面向用户的负责人，管理意图、歧义、方案取舍、用户确认、专家调度和最终采纳。
- **专业子 Agent**按任务需要启用，分别负责剧本、资产与连续性、场景调度与摄影、剪辑节奏、提示词、独立质检；它们只提交结构化制片资料，不直接写画布。
- **画布执行器不是子 Agent**。它是后端确定性编译服务，只接受已通过门禁的 `ProductionPlan v1`，在校验 revision、lease、权限和幂等键后一次性提交画布。
- **生成节点不由 Agent 运行**。本期仍只编排画布，不直接调用图片、视频或音频 Provider，不自动产生付费调用。
- **现有提示词基础较强，但不能宣称“完美”**。必须增加全局节奏、Provider 能力、引用语义、独立评审采纳和真实生成结果质检，才能形成闭环。

这不是固定流水线。简单节点编辑走快速路径；单镜头和多镜头制作按复杂度选择最少必要角色，避免为了“多 Agent”而多 Agent。

## 2. 背景与问题

当前实现已经具备可中断会话、唯一 Director 写权限、应用托管的隔离专家线程、故事确认、画布 revision/lease、生产上下文继承、MiniMax H3 编译与引用绑定等关键能力，但职责仍需继续收敛：

1. `agent-sessions.service.ts` 同时承载会话调度、长提示词、故事与制作门禁、子 Agent 事件判断、工具处理、画布写入、提示词校验和完成判断，模块边界过重。
2. Director 同时记住剧本、人物资产、场景、道具、逐镜调度、时长、H3 语法、Provider 规则、节点 ID、边和工具限制，注意力容易被低层协议消耗。
3. 子 Agent 输出以自由文本为主。后端可以证明“发生过审查”，但不能稳定证明审查对象、问题清单、结论及其是否被最终方案采纳。
4. 现有故事门禁较强，但缺少完整的全片 `EditPlan / BeatMap`；逐镜时长可以合法，却仍可能出现全片空档、重叠、节奏单一或情绪曲线断裂。
5. 图片和 H3 视频提示词已有完整规则，但 Provider 引用能力没有统一注册表；“关键帧参考”容易被误解为模型保证的首帧或尾帧。
6. 画布由 Director 逐批调用低层工具创建。操作虽受 12 条上限和 revision 保护，但模型仍承担了本可由代码完成的 ID、批次、引用和连线工作。

## 3. 产品目标

### 3.1 P0 目标

1. 每次生产型请求都形成可版本化、可哈希、可追踪的结构化 `ProductionPlan v1`。
2. 剧本、连续性、镜头、剪辑节奏和提示词由对应专业角色负责，Director 只接收任务相关摘要和门禁状态。
3. 子 Agent 永远不能调用动态画布写工具；最终画布只由 Root Director 调用一个高层提交工具写入。
4. 同一计划、同一画布基线和同一能力表必须编译出相同的语义图、连线和提示词。
5. 多镜头计划在提交前必须证明：总时长完整覆盖、无空档/重叠、连续性引用完整、提示词字段齐全、Provider 引用合法、独立评审问题已处理。
6. 保留现有 Stop、续聊、Undo、SSE 事件续传、项目锁、lease 和 revision 语义。
7. 旧的低层画布工具在迁移期可通过 Feature Flag 保留，出现问题可回退。

### 3.2 P1 目标

1. 在用户实际运行生成节点后，对图片和视频产物执行只读质量检查。
2. 给出逐镜通过、局部改提示词、重新生成或人工检查的建议。
3. 任何会新增费用的重新生成都显示范围和预估成本，并等待用户明确确认。

### 3.3 成功指标

| 指标 | P0 验收目标 |
| --- | --- |
| 生产计划 Schema 校验率 | 100%，非法 Artifact 不得进入门禁 |
| 非 Root 画布写入 | 0 次；服务端强制拒绝 |
| 相同输入的编译一致性 | Fixture 快照 100% 一致 |
| 多镜头时间覆盖 | 100% 覆盖目标总时长，容差不超过 1 帧 |
| 审查可追踪性 | 每条阻塞问题都有 `resolved / accepted / waived` 处置及理由 |
| 引用语义合法性 | 100% 通过 Provider 能力表校验 |
| 写入原子性 | 失败时画布 revision 和 graph 均不改变 |
| 旧会话兼容 | 现有会话读取、停止、续聊和撤销测试全部通过 |

## 4. 非目标

- 不把工作台改造成时间线剪辑器或专业 NLE。
- 不承诺模型输出必然达到艺术标准；P0 保证输入计划和提示词结构质量。
- 不允许子 Agent 直接写画布、调用生成 Provider、访问 Shell、数据库、文件系统或外部网络。
- 不让“画布工程师 Agent”自由决定节点结构；节点落地是编译问题，不是创作判断问题。
- 不在没有用户批准时自动重跑付费生成。
- 不在 P0 引入跨项目自主学习或未经确认的长期记忆。

## 5. 用户与核心场景

### 5.1 目标用户

- 独立短剧、广告和 MV 创作者：需要从想法快速得到可运行的生产画布。
- AI 视频团队导演或制片：需要检查人物、场景、道具、镜头和节奏是否一致。
- Prompt / Workflow 工程师：需要稳定的 Provider 绑定、版本化提示词和可复现画布。

### 5.2 核心场景

1. 用户提供一句创意，系统协作完成故事、资产、分镜、节奏和提示词，经确认后落到画布。
2. 用户提供完整剧本，系统不重复发明故事，只补齐制片资料、镜头计划、节奏和提示词。
3. 用户只要求修改一个已存在节点，系统走快速路径，不启动完整制片团队。
4. 用户引用人物图或场景图，系统只在当前聚焦范围内规划，并明确每张参考图承担的职责。
5. 用户中途改变结局、人物、总时长、画幅或 Provider，系统只失效受影响的下游 Artifact，不沿用过期审查。
6. 用户停止、续聊或撤销，系统保持现有安全语义，不发生迟到写入。

## 6. 设计原则

1. **创作判断由 Agent 做，机械转换由代码做。**
2. **一份事实，多处引用。** 故事、资产、镜头和节奏通过 Artifact ID 与 Hash 关联，不复制成多份提示词上下文。
3. **按需调度。** 角色是否启用由任务类型、镜头数、素材状况和变更范围决定。
4. **独立评审。** 评审者不能是被审 Artifact 的作者；评审发生不等于评审被采纳。
5. **默认失败关闭。** 结构、权限、审查、引用、时长或 revision 不合法时，不提交画布。
6. **引用语义显式。** 静态图默认只提供身份、物件、场景、风格或构图，不自动承诺时间上的首帧/尾帧。
7. **用户只面对一个负责人。** 专家详情可展开检查，但主会话只由 Director 总结问题、选择和结果。

## 7. 目标架构

```mermaid
flowchart TD
  U[用户请求] --> D[Showrunner / Director]
  D --> R[Intent & Role Router]
  R --> S[Story Editor]
  R --> A[Continuity Designer]
  R --> C[Cinematographer]
  R --> E[Editor / Rhythm]
  R --> P[Prompt Author]
  S --> PL[ProductionPlan v1]
  A --> PL
  C --> PL
  E --> PL
  P --> PL
  PL --> Q[Independent Critic]
  Q --> G[Deterministic Quality Gates]
  G -->|通过| X[ProductionPlan Compiler]
  G -->|需修改| D
  X --> T[Root-only canvas.commitProductionPlan]
  T --> CV[Canvas revision + operation audit]
  CV -. 用户运行节点后 .-> M[Media QC, P1]
```

### 7.1 边界

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| Director | 用户意图、澄清、调度、方案取舍、确认、采纳、最终汇报 | 手工拼节点 ID、H3 编号、分批连边、执行 Provider |
| 专业子 Agent | 在应用托管的无动态工具隔离线程中分析，并提交指定类型 Artifact | 写画布、绕过用户确认、决定其他领域事实 |
| Role Router | 判断任务类型、复杂度、必需角色和失效范围 | 创作故事或镜头内容 |
| Quality Gate | 可计算的结构、覆盖、引用、审查和权限检查 | 替代艺术判断 |
| Plan Compiler | Artifact 到画布节点、组、上下文和边的确定性转换 | 改写已确认的创意意图 |
| Canvas Commit Service | 原子写入、revision、lease、幂等、审计 | 自主生成新计划 |
| Media QC（P1） | 检查真实图片/视频产物并给出修复建议 | 未经批准自动增加生成费用 |

## 8. 角色与条件式调度

| 角色 | 启用条件 | 主要输入 | 唯一主输出 | 强制限制 |
| --- | --- | --- | --- | --- |
| Story Editor | 用户要求创作/改写故事，或输入缺少可执行节拍 | 用户意图、已知素材、时长/画幅 | `StoryPlan` | 新故事在写画布前必须用户确认 |
| Continuity Designer | 多镜头；存在复用人物/服装/场景/交互道具；或用户引用素材 | 已批准故事、素材事实 | `AssetBible` | 不创建无剧情价值的锚点 |
| Cinematographer | 需要新增或重排镜头 | Story、Asset、Edit 约束 | `ShotPlan[]` | 每镜一个主要机位/主运镜，明确初始与结束状态 |
| Editor / Rhythm | 两镜及以上、总时长变化、MV/短剧、用户要求节奏 | Story、目标时长、交付平台 | `EditPlan` | 时间段连续、无重叠，节奏不得机械等长 |
| Prompt Author | 需要新增/修改生成节点 | 已通过的 Story/Asset/Shot/Edit | `PromptPackage[]` | 不改变剧本事实，不伪造 Provider 能力 |
| Independent Critic | 所有生产计划提交前；重大变更后重新执行 | 目标 Artifact 与其依赖 | `ReviewReport[]` | reviewerThreadId 不得等于 authorThreadId |
| Media QC（P1） | 用户已运行节点且产物可读取 | 计划、Prompt、真实产物 | `MediaReviewReport[]` | 只读；再生成必须另行批准 |

### 8.1 路由档位

| 档位 | 示例 | 必需角色 |
| --- | --- | --- |
| `DIRECT_EDIT` | 改节点名称、参数、已有提示词的小修 | Director + Compiler；按风险可加 Critic |
| `SINGLE_SHOT` | 一张关键帧 + 一条 5–15 秒视频 | Cinematographer、Prompt Author、Critic；需要复用资产时加 Continuity |
| `MULTI_SHOT` | 两镜及以上短剧、广告、MV | Continuity、Cinematographer、Editor、Prompt Author、Critic；缺故事时加 Story |
| `STORY_TO_PRODUCTION` | 从创意开始完整制作 | Story、Continuity、Cinematographer、Editor、Prompt Author、Critic + 用户故事确认 |
| `MEDIA_REVIEW`（P1） | 检查已生成成片 | Media QC；发现计划问题时回流相应角色 |

路由器只决定必需角色和依赖，不替 Director 做艺术选择。用户明确“无需确认”可以跳过故事等待，但不能跳过结构、权限、引用和编译门禁。

## 9. 一次请求进入后的完整生命周期

1. **创建/续接会话**：校验用户、项目、画布、项目锁和 Agent brain，冻结当前 graph、project/scene context、canvas revision 与 settings revision。
2. **确定上下文范围**：有 `@` 节点引用时进入聚焦模式，仅暴露被引用节点、本轮节点和直接素材；否则使用完整当前画布。
3. **意图与复杂度分类**：输出 `RoleAssignmentPlan`，包括档位、必需角色、原因码和可跳过角色。
4. **必要澄清**：只有会改变叙事方向、节点拓扑、画幅、总时长、视觉风格、镜头语言或 Provider 的歧义才询问用户；一次一个问题。
5. **专业产出**：后端为每个角色启动应用托管的隔离 worker thread；角色只获得必要上下文和上游 Artifact，且没有动态画布工具。严格 JSON 由服务端 Schema 校验、规范化和哈希后保存。
6. **故事确认**：若本轮创建或实质改写故事，提交 `StoryPlan` 的可读摘要和 Hash；用户批准记录绑定该 Hash。后续故事变化会自动使批准失效。
7. **Director 采纳**：Director 合并没有冲突的 Artifact；有冲突时选择一个方案或向用户提问，形成新 `ProductionPlan` revision。
8. **独立质检**：Critic 针对明确 Artifact Hash 评审，返回分级问题；Director 必须逐条处理并生成 adoption 记录。
9. **确定性预检**：运行时长、节拍、连续性、Provider 能力、引用、提示词、Schema、权限、lease、revision 和依赖新鲜度门禁。
10. **生成预览**：返回将创建/更新/删除的节点与组、镜头数、总时长、关键警告；破坏性变更或已有节点删除必须用户确认。
11. **原子提交画布**：只有 Root Director 可调用 `canvas.commitProductionPlan`。编译器在内存构建结果图并完整校验，事务内写入一个新 revision 和审计记录。
12. **完成与续聊**：会话记录 planHash、compileHash、resultRevision 和 idMap。续聊只失效被新要求影响的 Artifact。
13. **真实产物质检（P1）**：用户运行节点后，Media QC 检查图像/视频；建议局部重写或重生，不自动花费。

## 10. 结构化 Artifact 契约

### 10.1 通用信封

所有 Artifact 使用统一不可变信封。内容修订必须创建新 `artifactVersion` 和 `contentHash`，不能原地覆盖历史版本。

```ts
type ProductionArtifactEnvelope<T> = {
  id: string;
  planId: string;
  sessionId: string;
  kind: 'STORY' | 'ASSET_BIBLE' | 'EDIT_PLAN' | 'SHOT_PLAN' | 'PROMPT_PACKAGE';
  schemaVersion: string;
  artifactVersion: number;
  status: 'DRAFT' | 'ACCEPTED' | 'INVALIDATED';
  authorRole: ProductionRole;
  authorThreadId: string;
  basedOn: Array<{ artifactId: string; contentHash: string }>;
  content: T;
  contentHash: string;       // canonical JSON SHA-256
  createdAt: string;
  acceptedAt: string | null;
  invalidatedAt: string | null;
  invalidationReason: string | null;
};
```

### 10.2 `ProductionPlan v1`

```ts
type ProductionPlanV1 = {
  schemaVersion: 'production-plan.v1';
  id: string;
  revision: number;
  sessionId: string;
  projectId: string;
  canvasId: string;
  state: ProductionPlanState;
  request: {
    originalPrompt: string;
    userDirectiveHash: string;
    referencedNodeIds: string[];
    targetDurationSeconds: number | null;
    aspectRatio: string | null;
    requestedProvider: string | null;
  };
  baseline: {
    canvasRevision: number;
    settingsRevision: number;
    graphHash: string;
    capabilityRevision: string;
  };
  routing: RoleAssignmentPlan;
  artifacts: {
    storyId: string | null;
    assetBibleId: string | null;
    editPlanId: string | null;
    shotPlanIds: string[];
    promptPackageIds: string[];
  };
  approvals: ApprovalRef[];
  reviewIds: string[];
  issueDispositions: IssueDisposition[];
  planHash: string;
};
```

### 10.3 `StoryPlan`

兼容并扩展现有 `AgentStoryProposal`：

- 片名、logline、总时长、画幅；
- 人物、角色功能、目标、阻碍和风险；
- 核心冲突、stakes、反转与结局；
- 至少三个带开始/结束时间的 beats，每个 beat 有动作、目的和情绪变化；
- 对白、声音、视觉风格基线、镜头语言基线、制作限制；
- 用户提供的事实与 Agent 假设分开保存；关键假设必须有确认状态。

### 10.4 `AssetBible`

- `characters[]`：稳定 `continuityKey`、身份来源、视觉描述、行为/声音、是否需要基础三视图；
- `costumes[]`：所属人物、剧情场景、服装与随身物、来源引用、正侧背要求；
- `locations[]`：对应 scene locationId、空间结构、GEO、灯光、轴线、环境声、状态变化；
- `props[]`：是否跨镜、是否交互、是否特写、固定结构/尺度、状态 0/1、触发动作；
- `referenceAssignments[]`：每个素材的 `style / subject / scene / keyframe / motion / audio` 职责；
- `continuityGraph[]`：人物、服装、地点、道具与镜头之间的必需连接。

只有跨镜复用、推动剧情、手持交互、状态变化、特写或结构错误会破坏动作的物件才建立独立道具锚点。

### 10.5 `EditPlan / BeatMap`

- 项目总时长、帧率或时间基准；
- 连续且不重叠的 beat 区间；
- 每个 beat 的叙事目标、情绪强度、信息密度、声音事件；
- 镜头顺序、镜头时长、进入/退出原因、转场意图；
- 节奏变化说明，避免所有镜头机械等长；
- 画外音乐和模型内声音的职责边界。

时间以整数毫秒或整数帧存储，UI 才格式化为秒，禁止使用浮点累加作为门禁依据。

### 10.6 `ShotPlan`

每个镜头同时描述“成片剪辑段”和“Provider 生成母片”，必须包含：

- `shotId`、顺序、地点 ID、`editRange`、`editDurationMs`、叙事目的；
- `generationDurationMs` 与 `sourceRange`；`sourceRange` 位于生成母片内，长度必须等于 `editDurationMs`；
- 实际出场人物及其状态、服装、道具和 continuityKeys；
- 0 秒已成立的 blocking、朝向、手中物、动静状态；
- 覆盖完整生成母片、连续且不重叠的 `generationTiming` 与动作预算；
- 单一主动作链、唯一主运镜或固定机位、表演和对白；
- 上一镜 END_STATE、当前 START_STATE、当前 END_STATE；
- 声音事件与最后约 0.5 秒稳定终态；
- 是否需要 `camera.preview` 及原因。

成片镜头可以短于 Provider 最小时长，当前合同支持 0.4–15 秒；生成母片使用 Provider 能力表允许的离散时长，当前默认 5–15 秒。系统通过 `sourceRange` 从母片中选择成片所需区间，禁止为了满足 Provider 最小时长而机械拉长最终剪辑。短反应/插入镜头通常使用 5–6 秒母片，普通单动作 6–8 秒，双节拍互动 8–11 秒，12–15 秒只用于确有必要的完整长动作。

### 10.7 `PromptPackage`

每个生成节点保存结构化源字段和编译后的可见提示词，不只保存一大段不可解释字符串。

图片包必须具备：

- 生成目的、地点与背景、主体、服装/道具、姿态与构图；
- 景别、视角、镜头/焦段意图、光线、色彩和视觉质感；
- continuityKeys 与参考素材职责；
- 需要保留的事实、禁止项、文字/水印/额外肢体等负约束；
- aspect ratio、`size`、`resolution`、Provider/模型和数量；
- 用户可编辑的 `{{node:节点ID}}` 引用及 mentions。

MiniMax H3 视频包必须按顺序具备六段：

1. `subject_definitions`
2. `summary`
3. `retention_analysis`
4. `detailed_description`
5. `overall_soundscape`
6. `non_diegetic_music`

此外必须绑定精确的 `generationDurationMs`、地点/GEO/灯光/轴线、0 秒首帧调度、覆盖完整母片的连续时间段、动作预算、主运镜、表演/对白、声音、稳定终态和输入媒体编号。`editRange` 与 `sourceRange` 作为确定性剪辑映射保存到生成节点配置，不混写成 Provider 时长。H3 结构和镜头动作使用清晰英文，对白保留原语言。

### 10.8 `ReviewReport`

```ts
type ReviewReport = {
  id: string;
  planId: string;
  targetArtifactId: string;
  targetContentHash: string;
  reviewType: 'STORY' | 'ASSET' | 'EDIT' | 'SHOT' | 'PROMPT' | 'FINAL_PREFLIGHT';
  reviewerRole: 'CRITIC';
  reviewerThreadId: string;
  verdict: 'PASS' | 'PASS_WITH_WARNINGS' | 'CHANGES_REQUIRED';
  issues: Array<{
    id: string;
    severity: 'BLOCKER' | 'MAJOR' | 'MINOR';
    code: string;
    message: string;
    targetPath: string;
    suggestedFix: string | null;
  }>;
  createdAt: string;
};
```

`IssueDisposition` 必须记录问题如何处理、对应的新 Artifact Hash、处理人和理由；`waived` 仅允许非结构类问题，并必须留理由。

## 11. 状态与失效规则

### 11.1 ProductionPlan 状态

```text
DRAFT
  → ANALYZING
  → AWAITING_STORY_APPROVAL（按需）
  → PLANNED
  → REVIEWING
  → READY_TO_COMMIT
  → COMMITTING
  → COMMITTED
```

任意非终态可进入 `INVALIDATED` 或 `FAILED`。该状态机是 `AgentSessionStatus` 内部的制片状态，不替换现有会话状态。

### 11.2 依赖失效

| 变化 | 必须失效 |
| --- | --- |
| 故事人物、冲突、节拍、结局 | Story 批准、Asset、Edit、Shot、Prompt、Review、Compile |
| 总时长或画幅 | Edit、Shot、Prompt、相关 Review、Compile |
| 人物/场景/道具素材 | Asset、受影响 Shot/Prompt/Review、Compile |
| 单镜动作或机位 | 对应 Shot、Prompt、Review、Compile |
| Provider/模型/能力版本 | 对应 Prompt、Provider Review、Compile |
| 仅改节点显示名称 | Compile；不应失效故事和镜头 |

服务端根据 `basedOn` Hash 计算陈旧性，不能依赖 Agent 自己记得重新评审。

## 12. 确定性门禁

提交前按顺序运行：

1. **G0 Schema**：版本受支持，字段严格校验，无未知关键字段。
2. **G1 Approval**：需确认的 Story Hash 有当前用户批准；改变故事后旧批准不可复用。
3. **G2 Role Completion**：路由声明的所有必需角色均有已接受且未失效 Artifact。
4. **G3 Temporal**：BeatMap 与镜头覆盖总时长，无空档/重叠；镜内时间段覆盖精确镜头时长。
5. **G4 Continuity**：每镜人物、服装、地点和实际道具都有稳定 key 与直接引用；首尾状态可衔接。
6. **G5 Prompt**：图片字段、H3 六段、时间、动作预算、单一主运镜、声音和终态齐全。
7. **G6 Provider**：时长、画幅、分辨率、输入数量、audio/motion/静态图职责和引用角色符合能力表。
8. **G7 Independent Review**：reviewer 与 author 不同；阻塞问题已解决；报告绑定当前 Artifact Hash；采纳证据绑定当前 planHash。
9. **G8 Compile**：生成图无环、无悬空边、节点/组数量合法，编译 Hash 可复现。
10. **G9 Commit Safety**：用户/项目/画布绑定正确，Root thread、项目锁、lease、base revision 和 requestId 均有效。

任何 G0–G9 失败都返回稳定错误码、目标字段和可修复建议，不写画布。

## 13. Provider 能力与参考帧设计

### 13.1 统一能力表

每个 Provider/模型版本注册：

- 支持的 duration、aspect ratio、resolution；
- 图片、视频、音频最大输入数量；
- 支持的 reference roles；
- 是否支持严格 first-frame、last-frame、motion reference 和 audio continuation；
- 媒体槽位排序规则与标签编译器；
- 能力版本和生效日期。

计划保存 `capabilityRevision`。能力变化后旧计划必须重新预检，不允许静默降级到其他 Provider。

### 13.2 参考语义

| referenceRole | 含义 | 时间保证 |
| --- | --- | --- |
| `style` | 视觉风格 | 无 |
| `subject` | 人物、服装、道具身份/结构 | 无 |
| `scene` | 地点、空间与布景事实 | 无 |
| `keyframe` | 构图和视觉状态参考 | 默认无首帧/尾帧保证 |
| `motion` | 来自视频的运动参考 | 由 Provider 能力决定 |
| `audio` | 声音参考 | 由 Provider 能力决定 |

当前 ComfyUI 路径继续禁止伪造 `first-frame` 和 `last-frame`。关键帧“这样设计”是合理的，但它应被表述为构图/状态参考；0 秒真实状态由 `firstFrameBlocking` 和视频提示词定义。将来只有能力表明确支持时，才增加严格时序参考角色。

## 14. 画布编译与提交

### 14.1 高层工具

Root Director 使用一组小而明确的制片工具：

- `production.inspectPlan`：读取路由、Artifact 摘要、Review 和 Gate 状态；
- `production.prepareAssignment`：为指定角色签发 assignmentId，并由后端启动应用托管的隔离 worker thread；该线程只有受限上下文、固定 Role Profile、服务端输出 Schema，且不暴露动态工具；
- `production.adoptPlan`：引用已验证 Artifact 与 IssueDisposition，创建新的 ProductionPlan revision；
- `canvas.commitProductionPlan`：预览或提交已通过门禁的计划。

角色任务中的 assignmentId 由服务端签发并写入 `AgentRoleAssignment`。完成事件必须来自与该 assignment 绑定的真实应用 worker thread，否则其输出不能成为 Artifact。Director 与专家都不能通过模型输出伪造 authorThreadId。

唯一能写生产画布的高层工具是：

```ts
canvas.commitProductionPlan({
  requestId,
  planId,
  planHash,
  baseRevision,
  lease,
  mode: 'preview' | 'commit'
})
```

Responses runtime 使用等价别名 `canvas_commit_production_plan`。

`preview` 返回节点/组/边变化摘要和门禁，不写入；`commit` 只接受最近一次成功预览对应的 planHash、compileHash 和 baseRevision。

### 14.2 编译输出

```ts
type CanvasMutationPlan = {
  schemaVersion: 'canvas-mutation-plan.v1';
  planHash: string;
  compileHash: string;
  baseRevision: number;
  operations: CanvasOperation[];
  stableKeyMap: Record<string, string>;
  warnings: GateIssue[];
  summary: {
    createNodes: number;
    updateNodes: number;
    deleteNodes: number;
    createGroups: number;
    connectEdges: number;
    totalDurationSeconds: number;
  };
};
```

编译器负责：

- 将 AssetBible 映射为人物/穿搭/场景/道具锚点；
- 将每个 ShotPlan 映射为一对 `shot.keyframe` 与 `shot.video`，按需增加 `camera.preview`；
- 将 project → scene → group → node 的字段放到正确继承层级；
- 生成 continuityKeys、mentions、HTML mention、边和 referenceRole；
- 根据实际输入顺序生成 `<Subject N>`、`<Picture N>`、`<Video N>`、`<Audio N>`；
- 调用现有生产上下文与 H3 编译函数，不复制另一套提示词逻辑；
- 在内存应用全部操作并校验最终 graph，再由数据库事务写入单一 revision。

低层 `canvas.create/group/apply` 的 6 节点/12 操作限制继续用于兼容路径；内部编译提交不让模型分批处理，但仍受整图规模限制。

### 14.3 幂等与冲突

- `(sessionId, requestId)` 唯一；相同 requestId 与相同 planHash 返回原结果。
- 相同 requestId 携带不同 planHash 返回 `IDEMPOTENCY_CONFLICT`。
- baseRevision 不匹配返回 `STALE_PLAN` 和只读 diff 摘要，不自动覆盖用户修改。
- lease 变化、Stop 或项目锁丢失返回 `SESSION_LEASE_EXPIRED`。
- 编译或事务失败时 graph、revision、AgentOperation 均不改变。

## 15. Prompt 架构

### 15.1 Director Prompt

只保留：角色边界、用户请求、上下文摘要、路由结果、Artifact 状态、门禁错误和高层工具说明。节点格式、H3 编号、引用 HTML、Provider 参数和低层操作类型从 Director Prompt 移入 Schema、Role Prompt 和编译器。

目标不是单纯缩短字符，而是让 Director 的有效上下文只包含“需要做决定的信息”。

### 15.2 Role Prompt

每个角色配置：

- 角色目标与禁止事项；
- 允许读取的 Artifact kinds；
- 当前任务的 scoped context；
- 严格输出 JSON Schema；
- 质量检查表和稳定错误码；
- 最大重试次数 1 次，第二次 Schema 失败即回到 Director。

### 15.3 Compiler Prompt

不存在。画布编译器完全是 TypeScript 代码，不调用模型。

## 16. API、存储与事件

### 16.1 建议数据模型

在现有 `AgentSession / AgentOperation / AgentEvent` 基础上新增：

- `AgentProductionPlan`：当前 revision、state、baseline、routing、planHash；
- `AgentRoleAssignment`：角色、输入 Hash、Role Profile 版本、任务 Prompt Hash、子线程、状态和重试次数；
- `AgentArtifact`：通用信封与 JSON content；
- `AgentArtifactReview`：目标 Hash、reviewer、verdict、issues；
- `AgentPlanApproval`：用户、批准对象 Hash、决定、时间；
- `AgentPlanCommit`：requestId、planHash、compileHash、base/result revision、idMap。

Canonical MySQL schema 是来源，生成 SQLite/PostgreSQL schema；三套 migrations 必须同步验证。

### 16.2 外部 API

保留现有会话 API，并新增只读接口：

- `GET /agent-sessions/:sessionId/production-plan`
- `GET /agent-sessions/:sessionId/artifacts`
- `GET /agent-sessions/:sessionId/reviews`
- `GET /agent-sessions/:sessionId/commit-preview`

用户批准继续使用现有 answer 流程，但服务端额外写入绑定 Story Hash 的 append-only approval。Artifact 写入和编译提交仅由内部 Root 工具处理，不开放普通客户端任意 POST。

### 16.3 SSE 事件

新增：

- `production.routing.completed`
- `production.role.started/completed/failed`
- `production.artifact.accepted/rejected/invalidated`
- `production.review.completed`
- `production.gate.failed/passed`
- `production.preview.ready`
- `production.commit.started/completed/failed`

事件只包含摘要、ID、Hash 和可见问题，不泄露隐藏 reasoning、密钥或完整内部 Prompt。

## 17. 前端体验

`AgentPanel` 保留单一主对话，并增加可折叠的“制片计划”区：

- 当前档位和已启用角色；
- Story / Asset / Edit / Shot / Prompt 的状态与版本；
- 总时长覆盖条和镜头节奏概览；
- 阻塞问题、负责人和处理状态；
- 画布提交预览：新增、修改、删除、连接数量；
- `等待确认 / 专家处理中 / 需修订 / 可提交 / 已提交` 状态；
- 专家详情沿用现有子 Agent 详情入口，不把所有内容重复铺到主消息流。

删除既有节点、覆盖用户手工提示词或改变项目级制作常量时，预览必须明确标出并等待确认。纯新增、Story 已批准且其余门禁均通过的计划可由 Director 直接提交。

## 18. 权限、安全、停止与撤销

- 动态写工具处理时继续验证 `toolContext.threadId === directorThreadId`。
- 所有 Artifact、Review、Approval 和 Commit 按 userId/projectId/sessionId 绑定，禁止跨租户引用。
- 子 Agent 只收到必要摘要，素材凭据、Provider 密钥和无关节点不进入上下文。
- Stop 先切换状态并递增 lease，再取消问题并停止或脱离该会话的应用 worker threads；任何迟到 Artifact 或 Commit 都因 lease 失效被拒绝。
- Undo 恢复到本次 Commit 的 startRevision，并标记 commit undone；Artifact 历史保留供审计，不能作为下一次提交的新鲜结果。
- 续聊建立新 plan revision；如果用户手工改画布，必须重新读取当前 graph 并执行 stale/rebase 检查。

## 19. 异常与边界情况

| 场景 | 处理 |
| --- | --- |
| 子 Agent 输出非 JSON/Schema 错误 | 仅剥离完整根 JSON 对象之外的 Provider 尾随标记；内部 JSON 或 Schema 错误带精确路径重试 1 次，仍失败则角色失败并返回 Director |
| 子 Agent 超时或中断 | 保留已接受 Artifact；未完成角色可重试或由用户停止 |
| 两个角色事实冲突 | 不自动拼接；Director 选择或询问用户，并记录 decision reason |
| 故事批准后用户改结局 | 旧批准和全部下游失效，重新评审与确认 |
| 用户只改一个 Shot | 仅失效该 Shot、Prompt、相关 Review、Edit 受影响区间和 Compile |
| Provider 不支持请求时长/引用 | 阻塞提交；给出改时长、拆镜头、改引用或改 Provider 选项，禁止静默替换 |
| 静态关键帧被写成首帧保证 | Prompt Gate 报 `UNSUPPORTED_TEMPORAL_REFERENCE` |
| 时间合计因小数误差不等 | 使用整数毫秒/帧；禁止浮点累计 |
| 画布在预览后被用户修改 | `STALE_PLAN`，重新预览；不覆盖 |
| 编译产生环或悬空边 | 编译失败，不写 revision |
| 提交事务中断 | 整体回滚；重复 requestId 安全重试 |
| Agent brain 未配置 | UI 明确阻塞在启动前；不创建假进度或假 Artifact |
| 用户要求无需确认 | 可跳过故事等待；不能跳过权限、Schema、引用、审查与编译门禁 |
| 旧会话没有 ProductionPlan | 只读兼容；续聊时按当前 graph 建立首个 v1 plan，不回填伪造历史 |

## 20. 可观测性

至少记录：

- 每类任务的路由档位与角色数量；
- 每个角色耗时、Token、Schema 重试和失败率；
- Artifact invalidation 原因；
- Review 问题数量、严重度和采纳率；
- Gate 失败码分布；
- 编译耗时、操作数量、节点/边数量、冲突和回滚率；
- 从请求到 `READY_TO_COMMIT`、从预览到提交的耗时；
- 用户修改/放弃计划的阶段；
- P1 的建议再生成率、实际再生成率和额外成本。

日志禁止记录密钥、完整私有素材、隐藏 reasoning 或未经脱敏的外部响应。

## 21. 兼容与迁移

1. 新增 `AGENT_PRODUCTION_PLAN_V1` Feature Flag，默认只在开发环境打开。
2. 先落 Artifact 与只读计划，不改变现有画布写路径，验证双写/影子门禁结果。
3. 引入编译器 `preview`，与现有 Director 手工操作对比语义图快照。
4. 编译提交稳定后，生产型请求切到高层工具；简单编辑仍可暂用兼容路径。
5. 指标稳定且无数据回滚后关闭生产型低层写工具；保留紧急回退一个发布周期。
6. 不改写旧 AgentEvent/AgentOperation；新表通过 sessionId 关联。

## 22. 验收标准

### 22.1 P0 功能验收

- [ ] 从 30 秒短剧请求得到 Story、AssetBible、EditPlan、2 个或更多 ShotPlan、PromptPackage 和独立 Review。
- [ ] Story 需要确认时，未批准 Hash 不能写任何生产节点。
- [ ] 子 Agent 尝试调用动态画布工具时稳定返回拒绝，且 graph/revision 不变。
- [ ] Director 上下文不再包含全部低层节点操作、H3 编号和 HTML mention 规则。
- [ ] 同一 planHash + baseline + capabilityRevision 编译两次得到相同 compileHash 与语义图快照。
- [ ] 30 秒 EditPlan 精确覆盖 30 秒，无空档、重叠或浮点误差。
- [ ] 各镜时长符合 Provider 能力并有节奏差异；统一无理由拉满 15 秒会触发警告或阻塞。
- [ ] 每镜只直接连接实际使用的穿搭、场景、道具、关键帧，不递归扇入锚点制作来源。
- [ ] 图片 Prompt 字段齐全；H3 Prompt 包含六段、0 秒状态、连续时间段、单一主运镜、声音和稳定终态。
- [ ] 当前 ComfyUI 静态关键帧只编译为 `keyframe`，不会伪造 first/last frame。
- [ ] Critic 不能评审自己创建的 Artifact；Review 绑定旧 Hash 时门禁拒绝。
- [ ] Blocker/Major 问题未处置时不能提交；waive 必须留理由且不能豁免结构/权限问题。
- [ ] 提交前 revision 变化返回 `STALE_PLAN`，用户手工编辑不丢失。
- [ ] Commit 成功只产生一个最终 canvas revision；失败产生零变更；重复 requestId 不重复写入。
- [ ] Stop、续聊、Undo、SSE 断线续传和聚焦模式行为与 ADR-0006 一致。
- [ ] MySQL、SQLite、PostgreSQL schema 和 migrations 均通过。
- [ ] 旧会话与旧 AgentOperation 可读取，Feature Flag 关闭后行为回到当前路径。

### 22.2 P1 验收

- [ ] 图片 QC 检查身份、穿搭、道具、构图、光线、禁用项和明显瑕疵。
- [ ] 视频 QC 检查时长、镜头连续性、动作完整性、首尾状态、轴线、闪烁和音画问题。
- [ ] QC 建议能定位到 shotId、promptPackageId 和具体字段。
- [ ] 再生成前展示受影响节点、次数上限和预估成本，并取得用户明确批准。
- [ ] 单镜失败只重做该镜及必要下游，不默认重做全片。

## 23. 已完成的可行性验证

2026-09-04 已在当前分支和本地 Docker 环境完成两层真实验证。API、Web、Worker 与 MySQL 容器均运行且健康；本次 API 的 `/setup/status` 明确报告 `databaseKind=sqlite`，因此下述 Agent/Provider 结果属于 Docker + SQLite 运行时验证，不宣称已经在 MySQL 运行时复现。

### 23.1 真实 Agent Brain 全流程

- 使用 DeepSeek `deepseek-v4-flash`，从空画布完成一个 8 秒、16:9、两镜头、无对白短片；依次运行 Story Editor、Editor、Continuity Designer、Cinematographer、Prompt Author、Critic。
- Editor 首次因多余字段未通过严格 Schema，Continuity Designer 首次因 JSON 解析失败；两者都收到精确错误并在同一依赖集上重试一次成功。其余角色首次成功。
- 产出 1 个 Story、1 个 EditPlan、1 个 AssetBible、2 个 ShotPlan、4 个 PromptPackage；Critic 对 9 个目标给出 9 个 `PASS`，无未处置问题。
- 两个成片镜头各 4000ms；两个 Provider 母片各 6000ms。镜头二通过 `sourceRange=800–4800ms` 映射到成片 `editRange=4000–8000ms`，跨镜纸船状态、屏幕方向和地点 ID 逐字闭合。
- 图片包绑定已配置 `gpt-image-2`；视频包绑定 AutoDL `minimax_h3_lightx2v_v5_15s`。每个视频包均有 H3 六段、6000ms、16:9、768p 和 `CANVAS_NODE` keyframe 引用，不把 continuityKey 伪装为真实素材 ID，也不伪造严格首帧/尾帧能力。
- 第一次预览使用旧 planHash 被服务端拒绝；Director 重新读取计划后，确定性预览通过。最终一次原子提交生成 7 个节点、10 条带 `scene / subject / keyframe` 语义的边，画布校验无警告。
- 另一条长会话已实测触发 Director 上下文压缩：下一轮输入从约 147.8k 降至约 11.7k token，证明主导演不会无限携带全部历史；这只证明上下文治理有效，不代表模型调用本身更快。

### 23.2 真实图片与视频 Provider

- 经用户明确授权，从“镜头 02 · 视频”执行到依赖根：2 张锚点图、1 张镜头关键帧和 1 条视频，共 4 个素材。
- 首次生图结果被 SSRF 允许列表正确拦截，因为历史设置缺少 APIMart 已知返回主机 `getapib.org`；只加入该精确主机后重试成功，没有放开通配符或关闭安全检查。
- 关键帧人工检查通过：16:9 雨夜霓虹水洼、白色纸船、女孩手部入画与近景俯角符合 ShotPlan；道具结构、光色与场景锚点一致。
- AutoDL H3 收到 3 张有序图片输入：场景 `scene`、纸船 `subject`、镜头图 `keyframe`；Provider prompt 含 6 个规定段名、`<Picture 1..3>` 和 `<Subject 1..2>`，未静默改 Provider 或模型。
- 运行总耗时约 7 分 33 秒，其中视频阶段约 5 分 24 秒。视频产物为 H.264 + AAC、1344 × 768、24fps；抽查 0、0.8、2、4、4.8、6 秒画面，动作连续完成“靠近—触水—托起—稳定端详”，未见明显纸船形变、跳切或闪烁。
- Provider 元数据记录 6 秒，实际文件经 ffprobe 为 6.583 秒；本例取用区间仍完全位于有效范围内，但也证明 P1 Media QC 必须读取真实媒体元数据，不能只信请求参数。

### 23.3 自动化与构建

- Contracts：81 通过；API：379 通过、1 跳过；Web：152 通过；合计 612 通过、1 跳过。
- Playwright：3/3 通过，覆盖主画布交互、四层制作上下文/撤销和受限 Agent 编排；完整 ProductionPlan 与 DIRECT_EDIT 浏览器路径仍属于发布前 AP-412。测试期间 Vite 输出一次非阻断 `ResizeObserver` 通知，没有造成页面错误或断言失败。
- `pnpm typecheck` 与 `pnpm build` 通过。Web 构建仅保留既有的大 chunk 警告。

结论是 `FEASIBLE`：职责拆分、受限专家、结构化 Artifact、审查、门禁、确定性编译和真实生成链已经闭环。它仍不能称为“完美”：单样本视觉通过不等于统计稳定，真实时长存在 Provider 漂移，自动 Media QC、30 秒以上规模案例、Shadow 指标和完整 Stop/Undo/stale 浏览器自动化仍是发布前工作。

## 24. 发布门槛

只有同时满足以下条件才可从影子模式切到默认路径：

1. P0 验收项全部通过；
2. 至少 10 个固定制片 Fixture（单镜、短剧、MV、多地点、人物参考、状态道具、Provider 不兼容、续聊变更、Stop、revision 冲突）稳定通过；
3. 使用真实已配置 Agent brain 完成至少一次不付费的完整计划 E2E；
4. 使用测试额度完成至少一条图片和一条视频真实生成并由人工复核 Prompt/参考绑定；
5. Feature Flag 回退、数据库回滚、Stop 和 Undo 演练通过；
6. 无跨用户、跨项目、子 Agent 写入或静默 Provider 替换问题。

## 25. 产品判断

- **子 Agent 能不能产出好剧本、场景、调度和节奏？** 可以显著提高稳定性，但前提是角色输入受限、输出结构化、存在独立评审和确定性门禁；仅靠“多叫几个 Agent 聊一遍”不能保证质量。
- **要不要专人专事？** 要，采用条件式专家，而不是每个请求固定启动全员。
- **主导演负责什么？** 负责用户、意图、冲突取舍、确认、采纳和汇报，不负责机械画布协议。
- **画布要不要专门角色？** 要专门组件，但应是无创造性的确定性编译器，不是另一个自由行动的智能体。
- **当前提示词是否完美？** 结构层已经完整覆盖全局节奏、能力矩阵、评审采纳、图片画面字段、H3 六段、真实引用与两层时间，并有一组真实产物通过；仍不能称为完美，因为模型输出有随机性、Provider 实际时长会漂移，自动真实产物 QC 尚未完成。
- **参考帧设计是否合理？** 合理。场景锚点、主体/道具锚点和逐镜关键帧分别以 `scene / subject / keyframe` 进入 Provider，真实样本已生成成功；当前 AutoDL 多参考模式把 keyframe 当构图参考，除非能力表明确支持，否则不宣称严格首帧/尾帧。

## 26. 用户使用方式

1. 管理员先在“系统设置”配置默认生文、生图、生视频服务，并维护精确的模型服务允许主机；普通项目不需要重复填写密钥。
2. 创建项目和画布；跨镜复用的人物、地点、声音或视觉常量优先写入“制作设置”。
3. 在 Agent 面板直接描述成片目标。建议明确总时长、画幅、平台、故事、禁用项、已有参考素材和是否允许直接编排；修改已有内容时使用 `@` 引用目标节点。
4. Director 自动判断 `DIRECT_EDIT / SINGLE_SHOT / MULTI_SHOT / STORY_TO_PRODUCTION`，只启动必要角色。用户不需要逐个点名专家，也不需要手写 H3 六段、媒体编号或节点连线。
5. 需要故事确认时先确认 Story Hash；不需要确认或用户已明确授权时，系统完成审查、预览和原子提交。Agent 面板展示角色状态、Artifact、Review、Gate、镜头时长和提交摘要。
6. 提交只生成可检查的画布，不自动花费生成额度。先用“运行到此节点”验证一条关键镜头链，满意后再“运行画布”；失败节点保留明确错误，可修正设置后局部重试。
7. 续改时描述创意变化即可；“重试/重新运行但不要改计划”只重跑操作，不应使已确认 Artifact 失效。涉及故事、时长、画幅、Provider 或参考素材的实质变化会生成新计划 revision 并只重做受影响下游。
