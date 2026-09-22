# ADR-0020: AutoDL 文生视频工作流接入

## Status

Accepted

## Context

AutoDL Art 的 ComfyUI 工作流按 `uuid` 暴露，各自固定自己的输入参数集合与输出规格。既有三个工作流都是图生 / 参考生视频，节点必须传 `resolution`（形如 `768p横`）。

新工作流 `minimax_h3_z0901`（页面标题「H3 文生视频（高质量创意直出）」）是纯文生视频：只接受 `prompt`、`duration`、`resolution`，没有图片、视频或音频参考槽。它与其他 H3 工作流有两点差异，必须按工作流自己的声明处理，不能靠猜测：

- `duration` 合法区间是 1–15 秒，而非图生工作流的 5–15 秒。
- `resolution` 的取值是**把输出尺寸写进标签本身**的 8 个枚举，例如 `768p竖(768*1344)`、`1440p横(2560*1440)`；其他 H3 工作流用的是 `768p横` 这种不带尺寸的写法。清晰度档位也不同：它有 1088p，没有 720p / 1080p。

AutoDL 提供工作流自描述接口 `GET /api/v1/comfyui/workflows/{uuid}`（前端工作流详情页即读它），返回 `input_rules`：每个参数的 `type`、`required`、默认值、`min`/`max` 或 `options`（含 `label` 与要写回的节点值），以及 `input_example`、`endpoint_info`、`billing_config`。这是唯一权威来源，`docs/comfyui_api` 也明确要求「请求参数在网页端工作流弹窗中查看」。

## Decision

- 接入方式与该接口对齐，不硬编码推测值：
  - `AUTO_DL_MODEL_CAPABILITIES.minimax_h3_z0901` 登记 `maxImages: 0`、`maxAudio: 0`、`minDurationSeconds: 1`、`maxDurationSeconds: 15`、`resolutions: ['480p','768p','1080p','1440p']`、`aspectRatios: ['16:9','9:16']`（工作流只声明这两种画幅）。
  - 新增 `AUTO_DL_RESOLUTIONS` 表：工作台档位 → AutoDL 标签 + 真实像素。H3 的 2 MP 档在 AutoDL 叫 **1088p**，工作台仍沿用 `1080p`，由 `autoDlResolutionPreset()` 做映射。
  - `autoDlResolutionLabel()` 统一生成标签，`{ labelledOutputSize: true }` 时输出 `1088p横(1920*1088)` 形式。`autoDlWorkflowLabelsOutputSize(model)` 标明哪些工作流使用带尺寸的标签。
  - `autoDlVideoOutput()` 返回生效画幅、分辨率档位、真实像素与要发送的 `providerLabel`；节点输出、Asset metadata、运行输入快照都记录它。
- 节点画幅与分辨率选择器对 z0901 保持可用，选项按能力表过滤（画幅只有 16:9 / 9:16；分辨率只有 480p / 768p / 1080p / 1440p），下拉描述直接显示将要发送的 AutoDL 标签。
- 提交前检查（`runs.service`）与 Worker 执行前检查都用能力表校验分辨率与画幅，不再存在“固定尺寸模型跳过校验”的分支。
- `videoResolutionSchema` 增加 `1440p`，`VIDEO_RESOLUTION_MEGAPIXELS` 增加 `1440p: 3.55`（与 AutoDL 声明的 3.55 MP 一致）。
- `AUTO_DL_DEFAULT_MODEL` 不变，`autoDlConfigSchema.models` 的长度改为跟随枚举长度，新增工作流只有用户显式选择时才使用。

工作流还声明了可选的 `seed`（整数 1–999999999999999，节点 `129.inputs.noise_seed`）。本次不接入：画布契约没有该字段，接入需要数据库迁移与可视化改动，留作后续可选项。

## Consequences

### Positive

- 分辨率、画幅、时长三项都按工作流自描述校验，用户能选的组合就是服务端接受的组合，不会出现「提交后才知道参数不对」。
- 单测断言标签与像素（`768p竖(768*1344)`、`1440p横(2560*1440)`、1080p→1088p）以及请求体形状，防止回退成图生工作流的写法。
- 能力表成为唯一事实来源，工作台设置、节点检查器、提交前检查、Worker 与产物元数据共用它。

### Negative

- 工作台档位命名与 AutoDL 不同（1080p ↔ 1088p），需要靠映射表对齐；新增工作流若再引入新档位，要同步更新该表。
- 工作流文档里的 `input_example` 文案写的是 `768p竖(768*1376)`，与 `options` 和实测尺寸（768×1344）不一致，属上游文案笔误；实现以 `options` + 实测为准。
- z0901 不支持 1:1 画幅，方形视频在该模型下不可选。
- 本次未接入 `seed`，因此该工作流仍无法在工作台内做确定性复现。

## Alternatives Considered

**只传 `prompt` 与 `duration`，由工作流出默认尺寸**

- Rejected: 实测工作流支持 8 档分辨率，放弃它会让用户无法选择清晰度与横竖屏。

**把 AutoDL 标签直接当工作台枚举值**

- Rejected: 会把上游文案（含像素尺寸）渗进画布、运行快照与产物元数据，上游改文案就会污染历史记录。

**新增 `1088p` / `1440p` 到工作台分辨率枚举原样使用**

- Rejected: `1088p` 会与其他 provider（ComfyUI、Wan、LibTV）的档位体系冲突；工作台保留自己的档位，由映射表负责转换。

## 本轮验证记录

2026-09-22，使用已保存的 AutoDL Token 与运行中的 55000 实例。

工作流自描述接口给出 8 档分辨率与 1–15 秒时长区间。逐档实测（`duration: 2`，8 条任务，产物经 `ffprobe` 核对）：

| 发送的 `resolution` | 实测输出 | 实测时长 |
| --- | --- | --- |
| `480p竖(480*864)` | 480 × 864 | 2.334 s |
| `480p横(864*480)` | 864 × 480 | 2.334 s |
| `768p竖(768*1344)` | 768 × 1344 | 2.334 s |
| `768p横(1344*768)` | 1344 × 768 | 2.334 s |
| `1088p竖(1088*1920)` | 1088 × 1920 | 2.334 s |
| `1088p横(1920*1088)` | 1920 × 1088 | 2.334 s |
| `1440p竖(1440*2560)` | 1440 × 2560 | 2.334 s |
| `1440p横(2560*1440)` | 2560 × 1440 | 2.334 s |

端到端验收：新建一次性账号 → 画布 `provider: autodl` + `minimax_h3_z0901`、`resolution: 1080p`、`aspectRatio: 16:9`、`durationSeconds: 5` → `POST /runs`。结果 `SUCCEEDED`；节点输出与 Asset metadata 为 `aspectRatio 16:9`、`dimensions 1920 × 1088`、`providerResolution 1088p横(1920*1088)`；落盘文件 `ffprobe` 为 1920 × 1088、24 fps、含 AAC 音轨、5.175 秒。验收后已删除一次性账号、画布、运行与产物文件。

### 一次错误结论及其原因（留给后续排查参考）

第一轮探测曾得出「该工作流不接受 `resolution`」的错误结论。原因是探测脚本把候选值经 `docker exec` 作为命令行参数传入，中文（横/竖）在 Windows PowerShell → docker 这段编码转换中被破坏，服务端收到的是乱码，于是对所有候选都返回「不在 options 列表中」；而不带该字段的提交能成功，进一步误导了判断。教训：**跨 shell 传中文参数一律走 stdin 或文件，不要走命令行 argv**；工作流的参数面优先读 `GET /api/v1/comfyui/workflows/{uuid}`，不靠试错。

测试：`pnpm --filter @uvb/contracts test` 91 passed；`apps/api` 相关 4 个文件 115 passed；`pnpm --filter @uvb/web exec vitest run src/test/node-inspector.test.tsx` 27 passed；三包 `typecheck` 全过。整个 API 套件需串行运行（共享 SQLite 临时库并行会互相干扰）。

## References

- https://autodl.art/large-model/comfyui/minimax_h3_z0901
- https://autodl.art/docs/comfyui_api/
- `GET https://autodl.art/api/v1/comfyui/workflows/{uuid}`（工作流自描述，`input_rules` / `billing_config`）
- `packages/contracts/src/index.ts`（`AUTO_DL_MODEL_CAPABILITIES`、`AUTO_DL_RESOLUTIONS`、`autoDlVideoOutput`）
- `apps/api/src/providers/autodl.service.ts`、`apps/api/src/worker/run-executor.service.ts`
