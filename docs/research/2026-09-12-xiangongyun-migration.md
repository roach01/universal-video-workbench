# 仙宫云执行链路迁移调研

日期：2026-09-12。状态：调研完成，功能尚未实施。

## 范围与版本

- 主项目：`D:/project/universal-video-workbench`，`main` / `0b335b2`。已执行 `git pull --ff-only`，远端无新提交。
- 参考项目：`D:/project/ScailWebPlatform`，`main` / `f84e3ee`。仅执行 `git fetch origin` 核对版本，`HEAD` 与 `origin/main` 一致；未修改参考项目代码。
- 用户已确认：只迁移仙宫云申请机器、执行推理、进度、结果获取及相关资源生命周期；继续使用主项目的 ComfyUI 工作流。
- 外部必填配置只有镜像 ID、仙宫云操作 Token。SCAIL 专用工作流、人物/动作迁移参数、节点中文映射和计费页面不在范围内。

## 结论

参考项目用 Python/FastAPI 编排仙宫云和原生 ComfyUI；主项目用 NestJS/TypeScript，已具备工作流编译、素材上传、推理提交、history 轮询、产物存储及运行恢复。适合将云 API 和机器生命周期移植为 TypeScript 服务，并扩展现有 ComfyUI 执行器的启动等待和进度能力，不需要另起 Python 服务。

建议在现有 ComfyUI 配置中增加“固定地址 / 仙宫云自动启动”连接方式。视频节点仍使用 `provider: comfyui` 和原来的工作流配置 ID，避免把同一套推理协议拆成两种视频 Provider。

## 参考实现的完整流程

| 阶段 | 当前参考行为 | 主要源码位置（相对参考项目） |
| --- | --- | --- |
| 入队与预检 | 保存任务、参数和随机种子，受并发上限约束 | `backend/app/orchestrator.py:808` |
| 取得机器 | 优先复用空闲实例；否则先建本地实例记录再发申请。明确无卡时等待重试 | `backend/app/orchestrator.py:1113` |
| 机器启动 | 取得 provider instance ID 后立即持久化；轮询实例状态，就绪后验证 GPU/显存并取得访问地址 | `backend/app/integrations/cloud.py:296`、`backend/app/orchestrator.py:1180` |
| ComfyUI 就绪 | 分别请求 `/system_stats`、`/object_info`，允许启动期间的临时 502/503 和连接错误 | `backend/app/integrations/comfy.py:144`、`backend/app/integrations/service.py:332` |
| 上传与提交 | 上传素材，按目标实例的节点 schema 编译；先保存提交标记，再提交 `/prompt`，保存返回的 prompt ID | `backend/app/integrations/service.py:332`、`backend/app/orchestrator.py:1000` |
| 推理进度 | WebSocket 监听执行节点、采样步数、节点产出和错误；独立 HTTP history 轮询判定终态 | `backend/app/integrations/adapter.py:218`、`backend/app/integrations/comfy.py:332` |
| 结果保存 | 解析 history，用 `/view` 流式下载，临时文件完成后替换；保存本地结果记录，最后才标记成功 | `backend/app/integrations/comfy.py:432`、`backend/app/orchestrator.py:1252` |
| 机器回收 | 成功后进入空闲池，默认 300 秒后销毁；取消或已确认失败会清理任务所属机器 | `backend/app/orchestrator.py:1339`、`:1391`、`:1494`、`:1644` |
| 重启恢复 | 用持久化的 instance ID、prompt ID 重连原任务；提交结果未知时不重复提交 | `backend/app/orchestrator.py:576` |

### 云 API 协议

以下来自参考代码与模拟测试，尚未以用户的真实镜像和 Token 联调。

- 基地址：`https://api.xiangongyun.com`。
- 鉴权：`Authorization: <操作 Token>`，值直接使用 Token。
- 申请：`POST /open/instance/deploy`。必需请求字段包括 `gpu_model`、`gpu_count`、`image`、`image_type`、`storage_mount_path`；参考编排另传实例名称，可选数据中心。
- 查询：`GET /open/instance/{id}`、`GET /open/instances`。
- 镜像与余额只读检查：`GET /open/image/{imageId}`、`GET /open/balance`。
- 释放：`POST /open/instance/shutdown_destroy`，请求体 `{ "id": "..." }`。
- 默认 ComfyUI 地址模板：`https://{instance_id}-8188.container.x-gpu.com`。
- HTTP 成功不等于操作成功，还需检查业务响应并解析返回的实例 ID。申请和销毁没有已知的幂等键保证，不能把本地 request ID 当成上游去重机制。

### 进度与完成的边界

提交和 WebSocket 重连使用同一个持久化 `clientId`，并按 `prompt_id` 过滤消息。WebSocket 断开或持续不关闭都不能决定任务是否完成，history 的终态是完成判据。

进度包含阶段、当前节点、节点名称、`step / stepTotal`、当前节点百分比、已完成节点数和活动时间。节点内的采样百分比不等于整个视频任务完成百分比。参考项目下载阶段主要反馈开始、下载完成、保存完成，并非连续字节进度。

参考项目面向浏览器另有持久化事件和 WebSocket 订阅，断线后按事件序号补读。主项目已经每 2 秒刷新活动节点状态，可先复用这个刷新链路展示持久化进度，避免为本次迁移重建前端事件总线。

## 主项目现状与接入点

| 模块 | 已有能力 | 本次应增加的内容 |
| --- | --- | --- |
| `apps/api/src/providers/comfyui.service.ts` | 原生和 API v2 自动识别，上传、提交、history、下载、取消 | 云实例内 ComfyUI 就绪等待；稳定 client ID；WebSocket 节点/步数进度回调；保留独立 history 终态判断 |
| `apps/api/src/worker/run-executor.service.ts` | 冻结工作流、动态素材绑定、抽卡/种子复现、断点保存、产物入库 | 执行前取得云实例；持久化实际 endpoint 与实例绑定；阶段进度；完成/异常后的资源处置 |
| `apps/api/src/worker/run-worker.service.ts` | 队列领取、心跳、失联恢复、未知提交进入 `NEEDS_REVIEW` | 云实例租约恢复、空闲清理、申请/销毁结果核对；避免失联任务另起一台机器 |
| `apps/api/src/runs/runs.service.ts` | 提交前检查、ComfyUI 配置快照、结果和节点运行 DTO | 冻结连接方式、镜像与配置版本；返回执行阶段和节点进度 |
| `apps/api/src/comfyui-configs/` | 用户隔离的工作流及固定服务地址 | 连接方式字段；云模式不要求手填服务器地址；旧配置默认固定地址 |
| `apps/api/src/server-config/server-config.service.ts` | 服务器级配置、凭据加密、热加载与网络策略 | 建议承载仙宫云的两项配置，沿用管理员设置权限和凭据脱敏 |
| `packages/contracts/src/index.ts` | 配置、节点状态和工作流契约 | ComfyUI 连接类型、云设置 DTO、执行进度 DTO |
| `apps/api/prisma/schema.prisma` | Run/NodeRun/Asset/Artifact | 云实例及占用记录、提交阶段、进度和关联字段；同步三种数据库迁移 |
| `apps/web/src/components/ComfyUiSettings.tsx` | 已有配置编辑入口 | 连接方式选择和两项云配置入口，沿用原有表单尺寸与分组 |
| `apps/web/src/components/WorkbenchNode.tsx`、`apps/web/src/pages/CanvasPage.tsx` | 节点状态、成片数量进度、定时刷新 | 原位显示申请中/启动中/推理节点及步数/下载中；复用现有结果预览 |

主项目的 `Run.progress` 目前按已完成节点或生成份数累计；`NodeRun` 没有推理阶段/采样步数。因此只增加云申请接口不能满足进度展示需求，需要一起贯通数据库、DTO 和节点界面。

## 推荐配置与数据设计

### 两项外部配置

| 配置 | 建议字段 | 处理方式 |
| --- | --- | --- |
| 镜像 ID | `imageId` | 校验非空，创建运行时冻结；作为机器复用的匹配条件 |
| 操作 Token | `operationToken` | 仅后端使用；利用现有凭据加密保存；读取接口仅返回已配置状态和掩码 |

建议放入管理员系统设置和 `server.yml`，与主项目服务器级配置习惯一致。用户的“外部配置”尚未指定必须使用环境变量；本建议不把存储方式当作已确认要求。参考项目环境变量名为 `XIANGONGYUN_IMAGE_ID`、`XIANGONGYUN_API_KEY`，后者语义就是操作 Token。

其余参数先采用参考项目内部默认值：私有镜像、单卡 `NVIDIA GeForce RTX 4090 D 48G`、显存至少 48 GiB、端口 8188、云查询 3 秒、history 查询 2 秒、启动等待 1200 秒、任务等待 21600 秒、空闲保留 300 秒、销毁确认 180 秒。并发受主项目 Worker 配置和独立实例池上限共同约束，不能按画布并发数无上限开机。

两项配置能成立的前提是镜像内已安装当前工作流所需节点和模型，并会自动启动可访问的 ComfyUI 服务。镜像 ID 本身不包含工作流 JSON，也不能保证适配任意工作流；不同镜像类型、GPU 或启动端口需要自动识别或调整内部部署策略。

### 持久化与所有权

- 增加云实例记录：本地 ID、provider instance ID、镜像/配置版本、状态、实际 endpoint、所属用户、当前 NodeRun、Worker 租约与心跳、空闲时间、申请/销毁标记及错误。
- 在 NodeRun 关联本次实例、持久化 client ID 与 prompt ID、执行阶段及最新进度；保留现有产物断点记录。
- Token 不写入画布、Run 快照、NodeRun 输入/输出、事件或日志。凭据更新后，已有实例仍需保留可用于查询和清理的加密凭据版本，直到资源确认释放。
- 原子领取、续租和销毁领取放在数据库，不能直接复制参考项目的进程内锁；API 与 Worker 是不同进程，并可能增加 Worker。
- 复用按用户、镜像、凭据版本和部署规格匹配，避免跨用户残留素材和不匹配镜像复用。先取得所有权再发送云操作。
- 云端动态地址需按当前持有实例验证。现有 `comfyUiAllowedHosts` 会拒绝未登记地址，应为受管实例增加精确校验路径，不能直接关闭整个 ComfyUI 地址检查。

## 必须保留及需要适配的行为

1. **双层就绪检查**：机器 running 后继续等 ComfyUI 可用，否则镜像刚启动时会误报失败。
2. **申请和推理提交的未知状态分开记录**：请求超时可能已创建机器或已开始推理；未知时接入主项目 `NEEDS_REVIEW`，禁止自动重发。仅明确没有创建机器的库存不足可自动重试，并设置等待上限/退避。
3. **先记录再操作，返回 ID 后立即落库**：覆盖申请/提交期间取消、进程退出及租约丢失；清理动作也需要唯一领取。
4. **恢复原任务**：保存了 prompt ID 就查询原实例上的原任务；申请已开始但未拿到实例 ID 时先核对，不能创建替代机器。
5. **下载成功后才释放占用**：用主项目 `AssetsService.storeGeneratedFile` 保存到本地或 R2，再提交 Asset/Artifact 和节点成功状态；下载中断可以重新获取，不能重新推理。
6. **销毁须确认**：上游接受销毁请求后还要检查实例是否消失。历史详情仍显示 destroyed 时，参考实现会额外核对活动实例列表。未确认不回到空闲池。
7. **取消与停止调度保持区别**：停止调度仅阻止新任务；明确取消才中断推理并回收专属实例。取消和完成竞争时必须用条件更新，避免取消后又显示成功。
8. **输出节点保持通用**：不复制参考项目写死的成片节点 `2341`。沿用主项目通用视频产物提取；如后续需要排除预览，可在工作流配置中增加输出选择，不能硬编码 SCAIL 节点号。
9. **只迁移通用预检**：按当前 workflow 的 `class_type` 等检查运行时 schema，复用主项目工作流编译；不复制 SCAIL 的 UI 子图展开器和固定节点参数。
10. **资源安全行为与业务计费分开**：迁移资源归属、去重和自动清理；不引入参考项目的价格、预算账本及独立计费展示。

## 实施顺序与验证

1. 配置契约、加密保存、连接方式和三种数据库迁移；旧固定地址配置保持兼容。
2. 仙宫云 HTTP 客户端、实例池及数据库租约；覆盖申请、复用、无卡、未知状态、销毁核对。
3. 接入现有 RunExecutor；补双层就绪、稳定 client ID、WebSocket 进度和 history 并行监听、恢复与产物保存。
4. DTO 和现有节点界面展示阶段/步数；正常状态尺寸和视觉权重与同屏元素一致。
5. 模拟端到端验收：排队 → 申请/复用 → 启动 → 上传 → 推理 → 下载入库 → 空闲 → 回收，以及中途取消/重启/断网/下载失败。
6. 使用实际镜像和操作 Token 进行真实链路验收，并确认实例最终释放。本轮未进行真实开机或推理。

## 本轮验证记录

参考项目使用 `python -B` 并禁用 pytest 缓存，测试临时文件使用系统临时目录，没有修改参考项目源码：

```powershell
$env:PYTHONDONTWRITEBYTECODE = '1'
python -B -m pytest -p no:cacheprovider backend/tests/integrations/test_cloud.py backend/tests/integrations/test_comfy.py backend/tests/integrations/test_service.py backend/tests/test_orchestrator.py -q
```

结果：**45 passed**。覆盖云端鉴权和申请响应、未知状态、机器消失确认、启动重试、WebSocket/history 并行判终态、下载、复用、取消竞争和重启恢复。

主项目先更新共享契约构建产物，再执行现有相关测试：

```powershell
pnpm --filter @uvb/contracts build
pnpm --filter @uvb/api exec vitest run test/comfyui.service.test.ts test/comfyui-configs.service.test.ts test/run-executor.service.test.ts test/run-worker.service.test.ts
```

结果：**4 个测试文件，57 passed**。首次直接运行时本地 `contracts/dist` 早于源码，导致缺少导出函数；重新构建后全部通过，没有修改功能代码。这些是现有代码的模拟测试，不代表仙宫云迁移已实现或真实镜像兼容性已验证。
