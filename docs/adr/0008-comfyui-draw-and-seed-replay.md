# ADR-0008: ComfyUI 抽卡与固定随机种高清复现

## Status

Accepted

## Context

ComfyUI 视频生成质量不稳定。用户需要先用低分辨率、多个随机种快速抽取候选，再选中其中一个候选，用该候选实际提交时的随机种生成单条高清视频。

随机种属于一次 Provider 提交，而不是视频节点的静态配置。一次节点运行可包含多次提交，每次提交也可能返回多个视频；Worker 还必须在进程重启后继续等待已提交的任务。仅在前端保存一个 seed 会把候选与 seed 的对应关系打散，也无法覆盖恢复执行。

## Decision

- ComfyUI 视频节点提供两种模式：
  - `draw`：固定以 480p 运行，可执行 1–10 抽；同一节点运行内，每次提交排除此前已经使用的随机种。
  - `replay`：选择一个已有视频资产作为复现源，固定以 1080p、单次提交运行。
- Provider 适配层在提交前识别工作流中名称以 `seed` 或 `_seed` 结尾的数值输入：
  - 抽卡时生成并返回本次实际提交的完整 seed map。
  - 复现时把已记录的完整 seed map 精确写回当前冻结工作流；节点或输入不匹配时在提交前失败，不静默改用新随机种。
- Worker 把每次提交的 seed map 与 `providerTaskId` 一起写入 NodeRun checkpoint。产物写入后，同时把以下来源信息保存到不可变 Asset metadata：模式、抽次序号、完整 seed map，以及复现源资产 ID（如有）。
- Artifact 的 `jsonContent` 复制对应 Asset metadata，使画布侧栏无需额外请求即可判断某个候选能否复现。
- 画布只保存 `replaySourceAssetId`，不保存或允许前端编辑 seed。创建 Run 时，API 校验该视频属于当前用户、可用且含有效 seed，然后把 seed map 冻结进 `Run.inputSnapshot`；Worker 不在执行时读取可变的前端状态。
- 高清复现只固定随机种。提示词、参考素材和 ComfyUI 工作流使用发起高清复现时的当前节点与冻结 Run 输入。分辨率改变及工作流自身的非确定性意味着结果追求视觉接近，不承诺逐像素一致。

## Consequences

### Positive

- 每个候选与其真实提交 seed 一一对应，支持多抽、多个 seed 输入和 Worker 恢复。
- 用户只需在走马灯中选视频，不需要理解或手工复制随机种。
- 无需数据库迁移；已有的 Asset metadata、Artifact JSON 和 Run snapshot 足以承载来源信息。
- 当前工作流不兼容旧 seed map 时会明确失败，避免生成一个看似“复现”但实际换了种子的结果。

### Negative

- 旧产物没有 seed metadata，不能直接用于高清复现，需要重新抽卡。
- 480p 改为 1080p 后，即使 seed 相同也可能因尺寸、显存路径或自定义节点实现而出现细节差异。
- NodeRun output 会保留少量内部 seed checkpoint 数据，运行详情体积略有增加。

## Failure Modes and Controls

- 候选资产被删除或不属于当前用户：创建 Run 前拒绝。
- 候选没有 seed：创建 Run 前提示重新抽卡。
- 当前工作流删除或改名了 seed 输入：Provider 提交前返回 `COMFYUI_REPLAY_SEED_MISMATCH`。
- Worker 在任务执行中重启：从 NodeRun 中的 `providerTaskId` 与 seed checkpoint 恢复，不重新抽 seed。
- 随机数碰撞：抽卡提交携带此前 seed 排除集；工作流内多个 seed 输入也保证互不重复。

## Alternatives Considered

**把 seed 直接保存到视频节点配置**

- Rejected：多抽时一个节点对应多个候选，单一 seed 无法表达对应关系，也容易被后续编辑覆盖。

**由前端从日志中提取并回传 seed**

- Rejected：日志不是稳定契约，且不能保证资产归属、任务恢复和输入可信度。

**复现时读取来源 Run 的完整旧工作流与所有旧输入**

- Rejected for now：实现和存储成本显著增加，而当前产品接受固定 seed 后的近似复现；本次只锁定明确要求的随机种。

## References

- ADR-0001: ComfyUI 视频 Provider 边界
- ADR-0002: ComfyUI 动态输入模板
