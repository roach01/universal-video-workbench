# 全能视频工作台

面向多模态内容生产的可视化工作流：React/Vite 前端、NestJS API、Prisma 多数据库、用户级素材库、节点运行历史与独立 Worker。

## 当前能力

- 画布节点支持文本输入、参考素材、生文、提示词优化、生图、视频生成和 Skill Prompt。
- 生文支持 DeepSeek 官方接口与 OpenAI 兼容接口；配置和密钥按用户隔离。
- 生图支持服务器级 APIMart 异步协议与 OpenAI Images 兼容协议。
- 视频支持 ComfyUI、AutoDL，以及宿主机 Wan / LibTV CLI 和 Scail Web 服务。
- 系统设置可以分别指定生文、生图、生视频默认项，新建节点自动带入且不会覆盖旧节点。
- 图片结果支持渐进加载、放大预览与浏览器原生右键另存为；视频使用原生播放、暂停、拖动、音量和全屏控制。
- 单个 Run 的无依赖节点可并发执行，节点状态彼此隔离。
- 顶栏或画布右键可一键运行画布；选中分组后，可从组标题、右侧面板、右键菜单或 Ctrl/⌘ Enter 运行组。运行前自动保存，按依赖顺序执行并复用已有结果；运行组包含必要的组外上游，不运行无关节点。
- 节点输出连线拖到空白处可选择新节点并自动引用来源；右键提供添加、复制、运行、分组等操作，选中文字使用浏览器原生复制。

### 画布 Agent 与制作 Skill

当前画布 Agent 支持 Codex 和 DeepSeek，使用共享工具读取画布、按需获取制作指南、编辑节点与真实素材引用。生成仍由用户在画布中触发。会话和协作机制见 [画布 Agent](docs/adr/0016-canvas-agent-harness.md)。

内置 `ai-drama`、`mv-production`、`h3-prompt-writing`，以及 ONEIRIC 的 `tig-scene-engine`、`cinedance`、`tig-blocking-map`、`tig-acting-task`，在 Skill 列表中始终可用。Agent 基础指令只携带简介，再用 `skill_read` 读取本轮需要的正文或单个资源；普通节点编辑不自动加载整套制作方法。

`ai-drama` 包含故事与序列诊断、人物表演、身份/服装/场景/道具资产、位置图、摄影光照、动作因果、视频提示词、连续性与返工方法，以及两份制作模板。方法已经适配为现有节点和行内引用。可在画布 Agent 中直接提出：

- “用 ai-drama 检查选中的这场戏，按 Tig 方法指出一个最大弱点，给最小修改；先不创建生成节点。”
- “用 ai-drama 把这个故事做成角色参考、场景和分镜视频草稿，复用已有人物，逐镜核对站位、视线和手中道具。”
- “用 ai-drama 修正选中的双人对话，写清各自策略、倾听反馈和反打连续性，只修改相关节点。”

普通生文节点也可选择该 Skill，或通过 Skill Prompt 节点运行文字任务；这种方式使用生文服务输出文本，不具备画布 Agent 的操作工具。需要按阶段读取资料并编辑画布时使用 Agent。更早的会话如果没有 `skill_read` 工具，需要新建会话。详见 [AI 剧方法接入](docs/adr/0019-ai-drama-production-skill.md)。

ONEIRIC 的四个源 Skill 可以独立调用，也可由 `ai-drama` 在需要时按制作阶段读取。例如：“用 tig-scene-engine 检查这一场戏”“用 tig-acting-task 写两人的表演任务”“用 tig-blocking-map 为参考帧准备位置图”“用 cinedance 编写这一镜的视频提示词”。[源站流程与工作台用法](docs/guides/oneiric-skills.md) 说明每项的输入、输出和衔接方式；[原包、原文与校验清单](docs/references/oneiric-source-skills/INDEX.md) 保留完整来源。

旧制片角色流水线、MV 工作台和制作变量入口仍已移除；当前使用节点正文与显式引用，保留已有项目、素材和生成历史。旧表结构及 migration 用于数据兼容。参见 [旧编排废弃决定](docs/adr/0014-retire-agent-orchestration.md) 和 [节点画布决定](docs/adr/0015-node-canvas-only.md)。

## 数据与配置边界

服务器首次初始化和管理员设置保存在 `data/server.yml`：

- 数据库类型与连接地址；
- 本地素材或 Cloudflare R2 配置；
- 服务器级生图 Provider 与加密凭据。

自动生成的 JWT 与凭据加密密钥保存在 `data/runtime-secrets.yml`。SQLite、服务器本地素材也位于 `data/`。这些文件已被 Git 忽略；部署时应备份整个 `data/` 并限制目录访问权限。

以下配置保存在数据库并按用户隔离：

- 生文 Provider 与加密 API Key；
- ComfyUI 服务及 Workflow JSON；
- 生文、生图、生视频默认选择；
- 项目、画布、素材、运行记录和 Skill。

## 本机首次启动

要求 Node.js 22、pnpm 11。默认 SQLite 与本地素材模式不需要预装数据库、Redis 或对象存储。

```powershell
corepack enable
pnpm install
Copy-Item .env.example .env
pnpm dev
```

打开 <http://127.0.0.1:55000>。首次启动会进入服务器初始化页：

1. 选择 SQLite、MySQL/MariaDB 或 PostgreSQL；
2. 选择服务器本地素材目录或 Cloudflare R2；
3. 测试数据库和存储连接；
4. 自动部署对应数据库 migration；
5. 注册第一个账号，该账号自动成为管理员。

生产式本机启动：

```powershell
pnpm start
```

## Docker Compose

Compose 默认启动 API、Worker 和 Caddy Web。数据库与本地素材可直接使用 Docker 命名卷中的 SQLite 和文件目录。

```powershell
docker compose up -d --build
docker compose logs -f
```

打开 <http://127.0.0.1:55000> 完成首次初始化。`uvb_data` 同时保存服务器配置、运行密钥、SQLite 和本地素材；普通的 `docker compose down` 不会删除该卷。

更新代码后再次运行 `docker compose up -d --build`，API 会先执行 pending migrations，再开始接收请求；Worker 会等待 API healthy 后启动。无需进入容器手工调用 Prisma。

容器连接宿主机上的 MySQL、PostgreSQL、ComfyUI 或模型服务时，应使用 `host.docker.internal`，不能使用容器自身的 `127.0.0.1`。

```powershell
docker compose ps
docker compose down
```

## 系统设置

### 画布音频识别

智能体可调用 `canvas_analyze_audio` 读取画布中实际的音频文件，分析对白、歌词、音乐、音效、节奏及情绪。设置 → 生文模型中，连接支持音频理解的 OpenAI 通用服务，获取模型后勾选对应模型的“音频输入”。普通文本模型或仅提供语音转写的接口不适用。然后在画布对话中 `@` 引用音频节点，例如“分析这段音频的音乐、音效、节奏变化和情绪”。升级前的会话若没有新工具，需新建对话。

优先使用已启用音频输入的默认生文模型，否则从已勾选的模型中选择；也可要求 Agent 使用指定供应商和模型。真实音频以 WAV 通过 Chat Completions `input_audio` 发送，协议参见 [Gemini 的兼容接口](https://ai.google.dev/gemini-api/docs/openai#listening_to_audio_input)。单次最多读取 120 秒，长音频分段处理，返回实际覆盖范围；时间戳、BPM 和剪辑点属于模型估计。没有配置音频模型时会明确提示，不用元数据伪装听音结果。源文件上限为 256 MB。

画布工具栏左右两端的面板图标可分别收起、展开左侧素材栏与右侧节点／智能体栏。收起后仍保留选中节点、聊天草稿及画布缩放位置。

### 默认生成配置

系统设置顶部可以分别保存：

- 生文服务与模型：用于新建的文字生成、提示词优化和 Skill Prompt 节点；
- 生图服务与模型：用于新建的图片生成节点；
- 生视频 Provider 与 ComfyUI 工作流：用于新建的视频生成节点。

默认项只影响保存之后新建的节点。配置被删除、停用或模型失效时，默认项会显示为未配置，不会偷偷回退到其他服务。

### 网络访问

API 的 CORS 放行所有网页 Origin，并支持携带登录凭据的跨域请求。

Skill 可从任意 HTTP(S) Git 仓库安装，支持本机、内网和自定义端口，无需登记主机白名单。

旧版 `server.yml` 中的 `networkPolicies` 配置及对应环境变量不再生效，系统设置中的“网络与安全”入口已移除。

### 模型服务

模型服务与产物下载直接使用配置或服务返回的 HTTP(S) 地址，支持本机、内网、任意外部主机及正常重定向，无需登记主机白名单。旧版 `server.yml` 中的模型网络白名单和对应环境变量不再生效。

生文配置属于当前用户：

- DeepSeek：只填写 API Key，官方地址和模型发现接口自动处理；
- OpenAI 兼容：填写名称、Base URL、API Key，自动发现模型失败时可登记手动模型 ID。

生图配置只有管理员可以修改，所有用户可以在节点中选择已启用的服务：

- APIMart 异步任务：提交 `/images/generations`，轮询 `/tasks/{task_id}`；
- OpenAI Images 兼容：调用 `/images/generations` 或 `/images/edits`。

生图 API Key 使用 AES-256-GCM 加密保存在 `server.yml`。生文 API Key 使用同一套独立凭据密钥加密入库；接口、日志和运行快照都不会返回或保存明文密钥。

ComfyUI 配置包含服务地址和 API Format Workflow JSON。系统运行时写入提示词、时长、画幅、分辨率和直接连接的参考素材，不修改原始模板。

参考文档：[DeepSeek API](https://api-docs.deepseek.com/)、[OpenAI API](https://developers.openai.com/api/reference/)、[APIMart GPT-Image-2](https://docs.apimart.ai/cn/api-reference/images/gpt-image-2/generation)。

## 环境变量

`.env` 只保留必须在进程启动前确定的参数，以及少量运行调优项。完整模板见 `.env.example`。

| 分类 | 参数 |
| --- | --- |
| 运行位置 | `NODE_ENV`、`SERVER_DATA_DIR`、`SERVER_RUNTIME`、`TRUST_PROXY` |
| 监听地址 | `WEB_HOST`、`WEB_PORT`、`API_HOST`、`API_PORT`、`VITE_API_BASE_URL` |
| 外部托管密钥 | `JWT_ACCESS_SECRET`、`JWT_REFRESH_SECRET`、`TEXT_PROVIDER_ENCRYPTION_KEY` |
| 登录策略 | `JWT_ACCESS_TTL`、`JWT_REFRESH_TTL`、`COOKIE_SECURE` |
| 签名链接与素材限制 | `R2_*_URL_TTL_SECONDS`、`ASSET_*_MAX_BYTES` |
| Provider 超时 | `TEXT_PROVIDER_TIMEOUT_MS`、`APIMART_*_MS`、`COMFYUI_*_MS` |
| Worker 调优 | `WORKER_SCAN_INTERVAL_MS`、`WORKER_CONCURRENCY`、`WORKER_NODE_CONCURRENCY`、`WORKER_HEARTBEAT_MS`、`WORKER_STALE_AFTER_MS` |
| Skill 容量 | `SKILL_MAX_ARCHIVE_BYTES`、`SKILL_MAX_EXTRACTED_BYTES`、`SKILL_MAX_RESOURCE_BYTES` |

以下旧环境变量已废弃并从 `.env.example`、Compose 和运行代码中移除：

- `DEEPSEEK_*`；
- `APIMART_BASE_URL`、`APIMART_API_KEY`、`APIMART_MODEL`；
- `DATABASE_URL` 和旧 `R2_ACCOUNT_ID`、`R2_ENDPOINT`、`R2_ACCESS_KEY_ID` 等初始化凭据；
- 模型网络白名单变量 `TEXT_PROVIDER_ALLOWED_PRIVATE_HOSTS`、`COMFYUI_ALLOWED_HOSTS`、`APIMART_RESULT_ALLOWED_HOSTS`。
- 网页和 Skill 来源白名单变量 `CORS_ORIGINS`、`SKILL_GIT_ALLOWED_HOSTS`。

数据库、R2 和模型服务应在网页设置中维护。

## 数据库与迁移

Prisma 在构建阶段分别生成 SQLite、MySQL 和 PostgreSQL 客户端；运行时根据 `server.yml` 选择官方驱动适配器：

- SQLite：`@prisma/adapter-better-sqlite3`
- MySQL/MariaDB：`@prisma/adapter-mariadb`
- PostgreSQL：`@prisma/adapter-pg`

首次初始化会先测试连接，再执行 migration。已有数据库不要运行 reset、truncate 或手工删表。

如果 SQLite 提示 `database is locked`，先确认没有旧 API、Worker、Prisma Studio 或手工迁移容器仍在占用同一个数据库。正常 Docker 更新应交给 API 启动流程自动迁移，避免在服务运行时重复执行 `migrate deploy`。

## 素材存储

- 本地模式保存到 `data/assets`，访问 URL 使用带有效期的 HMAC Token；
- R2 模式使用 AWS S3 SDK 与预签名 URL；生成图片和视频会先从 Provider 下载并立即上传 R2，不保存或展示 Provider 临时地址；
- 参考图发送给外部生图服务时，本地素材转为短期请求中的 Base64 Data URL，R2 素材使用短期预签名 URL；
- 默认限制为图片 25 MiB、音频 200 MiB、视频 2 GiB。

R2 Bucket CORS 仍需在 Cloudflare 控制台配置，它与本应用 API 的 CORS 是两件事：

```json
[
  {
    "AllowedOrigins": ["http://127.0.0.1:55000", "http://localhost:55000"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["Content-Type", "Range"],
    "ExposeHeaders": ["ETag", "Content-Range"],
    "MaxAgeSeconds": 3600
  }
]
```

## 错误诊断

外部模型、ComfyUI、R2 和初始化连接失败时，界面会显示：

- 本应用错误分类；
- 上游 HTTP 状态；
- 上游响应中的 `message`、`detail` 或错误原因；
- 针对鉴权、地址、限流、超时、DNS、拒绝连接等情况的解决办法。

凭据、URL 中的账号密码和疑似 API Key 会在写入日志或错误文字前脱敏。付费 Provider 提交结果不确定时不会自动重提，界面会要求先去 Provider 控制台核对任务和扣费状态。

未预期的 HTTP 5xx 会在 API 日志中记录请求 ID、方法、路径、异常类型、Prisma 错误码和堆栈，但不会记录请求体、Cookie 或 Token。可按响应中的 `requestId` 使用 `pnpm docker:logs` 定位。

## 常用命令

```powershell
pnpm dev
pnpm start
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
pnpm db:generate
pnpm db:migrate
pnpm db:deploy
pnpm db:studio
pnpm docker:up
pnpm docker:down
pnpm docker:logs
```

自动测试会 mock R2 与付费 Provider，不会发起真实付费任务。真实 DeepSeek、APIMart 或 ComfyUI 冒烟测试必须单独授权。

## 健康检查

- 存活：<http://127.0.0.1:55001/api/v1/health/live>
- 就绪：<http://127.0.0.1:55001/api/v1/health/ready>
- 初始化状态：<http://127.0.0.1:55001/api/v1/setup/status>

配置缺失时业务 API 返回 `SETUP_REQUIRED`；配置文件或数据库不可用时返回独立降级状态。

更多产品与视觉说明见 [docs/DESIGN.md](docs/DESIGN.md) 和 [docs/PRD.md](docs/PRD.md)。
