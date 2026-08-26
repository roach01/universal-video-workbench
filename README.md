# 全能视频工作台

pnpm Monorepo 全栈工作流应用：React/Vite 前端、NestJS API、Prisma/MySQL 单 Worker、Cloudflare R2 私有素材库，以及 DeepSeek / APIMart Provider 适配。

## 工程结构

```text
apps/
  web/                 React + Vite，端口 55000
  api/                 NestJS API，端口 55001；同工程独立 Worker 入口
    prisma/            schema 与可部署 migration
packages/
  contracts/           前后端共享 Zod 画布、节点与 API DTO
compose.local.yml      可选本地 MySQL；不包含 Redis
```

核心边界：

- 一个用户可拥有多个项目，每个项目只有一个画布；
- 素材和声明式 Skills 属于用户，可跨项目复用；
- `Run` 本身承担 MySQL 中的待执行状态，不存在 BullMQ、Redis 或通用 Queue 表；
- `@nestjs/schedule` 单 Worker 扫描并原子认领 Run，默认并发 2；当前明确不支持 Worker 横向扩容；
- 视频文件可上传和真实预览；ComfyUI 视频节点可从工作流 JSON 动态识别提示词、参考媒体、时长和分辨率，LibTV 节点暂只允许配置。

## 本地启动

要求 Node.js 20+、pnpm 11+、可访问的 MySQL 8/MariaDB，以及按需配置的 R2 / Provider 凭据。

```bash
pnpm install
copy .env.example .env
```

在根目录 `.env` 中填写真实值。`.env` 已被 Git 忽略；`.env.example` 只保留占位符。对话、日志或版本库中出现过的正式密钥应在部署前轮换。

执行数据库 migration 并同时启动 Web、API 和单 Worker：

```bash
pnpm db:deploy
pnpm dev
```

- Web：<http://127.0.0.1:55000>
- API：<http://127.0.0.1:55001/api/v1>
- 健康检查：<http://127.0.0.1:55001/api/v1/health>

如果不使用已有 MySQL，可启动仅供本地测试的 Docker MySQL：

```bash
pnpm infra:up
# DATABASE_URL=mysql://root:local-only-password@127.0.0.1:33060/video-generator
pnpm db:deploy
```

素材存储只支持 Cloudflare R2，必须在 `.env` 填入真实 `R2_*` 配置；没有本地对象存储替代。项目没有 Redis 服务，也不需要启动 Redis。

## 常用命令

```bash
pnpm dev              # Web + API + Worker
pnpm typecheck
pnpm test             # Vitest / Testing Library / MSW / AWS SDK mock
pnpm build
pnpm test:e2e         # Playwright；默认使用本机 Chrome
pnpm db:generate
pnpm db:migrate       # 开发 migration
pnpm db:deploy        # 部署已有 migration
pnpm db:studio
```

真实 DeepSeek / APIMart 付费冒烟测试不属于自动测试，必须另行明确授权。自动测试不会发起付费请求。

## Cloudflare R2 配置

R2 对象 Key 固定为 `users/{userId}/assets/{assetId}`。上传流程是“创建上传意图 → 浏览器预签名 PUT → API HEAD 和文件头验证 → READY”。推荐的 Bucket CORS：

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

默认限制为图片 25 MiB、音频 200 MiB、视频 2 GiB，可在环境变量中覆盖。

## Worker 语义

- 定时扫描 `QUEUED` Run，并用条件 `updateMany` 从 `QUEUED` 原子切换到 `RUNNING`；
- 同一运行按依赖图调度：仅等待直接/间接依赖，互不依赖的分支通过 `p-limit` 并行；单 Run 并发由 `WORKER_NODE_CONCURRENCY` 控制，不同 Run 并发由 `WORKER_CONCURRENCY` 控制；
- “运行到此节点”在同一冻结画布版本内复用已成功的上游输出，只补跑缺失上游并始终重跑目标节点；
- DeepSeek / APIMart 付费提交固定只调用一次；状态查询和结果下载才使用安全重试；
- APIMart 已有 `task_id` 的超时任务继续轮询同一任务；
- 卡在 `SUBMITTING` 且没有任务 ID 时进入 `NEEDS_REVIEW`，禁止自动重提；
- 前端通过 TanStack Query 每 2 秒轮询，不使用 WebSocket。

## 主要 API

所有业务接口位于 `/api/v1`：

- `auth/*`：注册、登录、刷新、退出、当前用户；
- `projects/*`：创建、切换、重命名、软删除、恢复、revision 画布保存；
- `assets/*`：分页、预签名上传、完成验证、签名访问、引用保护删除；
- `runs/*`、`batches`：运行、暂停、恢复、取消和人工重试；
- `skills/*`：ZIP / 公开 HTTPS Git 安装、更新、启停；
- `capabilities`：文本和图片模型能力，以及视频节点禁用原因。

错误统一为 `{ code, message, details?, requestId }`。

现有视觉规范与产品文档仍见 [docs/DESIGN.md](docs/DESIGN.md) 和 [docs/PRD.md](docs/PRD.md)。
