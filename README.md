# 全能视频工作台

pnpm Monorepo 全栈工作流应用：React/Vite 前端、NestJS API、Prisma、多项目画布、用户级素材库，以及单 Worker 节点执行器。

## 当前部署边界

- Web 监听 `55000`，API 监听 `55001`。
- 数据库可在首次启动时选择 SQLite、MySQL/MariaDB 或 PostgreSQL。
- 素材可保存到服务器本地文件夹或 Cloudflare R2。
- 生图支持多条服务器级配置：APIMart 异步任务协议，以及 OpenAI Images 兼容协议。
- 生文配置属于用户；ComfyUI 配置属于系统视频能力。
- Worker 使用 `@nestjs/schedule` 扫描数据库中的 `Run`，不使用 Redis、BullMQ、MinIO 或自研通用队列。
- 当前只支持一个 Worker 实例。画布内无依赖分支可并发，单个 Run 的并发由 `WORKER_NODE_CONCURRENCY` 控制。

## 工程结构

```text
apps/
  web/                  React + Vite
  api/                  NestJS API 与独立 Worker 入口
    prisma/             MySQL 主 schema 与各数据库 migration
    prisma/providers/   SQLite、PostgreSQL provider migration
packages/
  contracts/            前后端共享 Zod DTO 与画布协议
data/                   本机运行数据，已被 Git 忽略
Dockerfile              API/Worker 与 Web 多阶段镜像
compose.yaml            API + Worker + Caddy Web
```

## 本机首次启动

要求 Node.js 22、pnpm 11。使用默认 SQLite 与本地素材目录时，不需要预装数据库、Redis 或对象存储。

```powershell
corepack enable
pnpm install
Copy-Item .env.example .env
pnpm dev
```

打开 <http://127.0.0.1:55000>。配置未完成时应用会强制进入服务器初始化页：

1. 选择 SQLite、MySQL/MariaDB 或 PostgreSQL；
2. 选择本地文件夹或 Cloudflare R2；
3. 分别测试连接；
4. 完成初始化，系统执行对应数据库 migration；
5. 注册第一个账号，该账号自动成为管理员。

根命令会自动创建 `data/runtime-secrets.yml`，无需手写 JWT 密钥。实际服务器配置保存在 `data/server.yml`。这两个文件及本地素材目录均已被 Git 忽略；请备份整个 `data/`，并限制其文件系统访问权限。

生产式本机启动：

```powershell
pnpm start
```

## Docker Compose 一键启动

Docker 模式同样不内置 MySQL、PostgreSQL、Redis 或 MinIO。默认可直接选择容器持久卷中的 SQLite 和本地素材目录。

```powershell
docker compose up -d --build
docker compose logs -f
```

然后打开 <http://127.0.0.1:55000> 完成首次初始化。`uvb_data` 命名卷同时保存运行密钥、服务器配置、SQLite 与本地素材。普通的 `docker compose down` 不会删除该卷。后续更新代码并重新启动时，API 会在接收请求前自动部署 pending migrations，Worker 会等待 API 就绪后再启动。

若容器需要连接宿主机上的 MySQL/PostgreSQL，连接地址中的主机名应使用 `host.docker.internal`，不能使用容器自身的 `127.0.0.1`。

停止服务：

```powershell
docker compose down
```

## 数据库兼容方式

Prisma schema 的 provider 在生成阶段分别产生 SQLite、MySQL 和 PostgreSQL 客户端；运行时按 `data/server.yml` 选择官方驱动适配器：

- SQLite：`@prisma/adapter-better-sqlite3`
- MySQL/MariaDB：`@prisma/adapter-mariadb`
- PostgreSQL：`@prisma/adapter-pg`

首次初始化会先测试连接，再执行对应 migration，只有迁移成功才写入服务器配置。已有 MySQL 部署仍可使用原连接地址；不要对已有数据库运行 reset、truncate 或手工删表。

## 素材存储

本地存储与 R2 共用同一业务接口：上传意图、签名 PUT、HEAD/文件头验证、签名读取、Range 视频读取、生成产物落库和永久删除保护。

- 本地模式保存到 `data/assets`，访问令牌使用 HMAC 签名并带过期时间。
- R2 模式使用 AWS S3 SDK 和预签名 URL，不自行实现 S3 协议。
- 发送参考图给外部生图服务时，本地素材会转为短期请求中的 Base64 Data URL；R2 素材使用短期预签名 URL。
- 默认限制为图片 25 MiB、音频 200 MiB、视频 2 GiB，可通过环境变量覆盖。

R2 Bucket CORS 示例：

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

## 生图 Provider

管理员可在“系统设置”添加多条服务，并在每个生图节点选择服务与模型。

- `APIMart 异步任务`：调用 `/images/generations`，保存 `task_id`，再轮询 `/tasks/{task_id}`。支持 APIMart 的 `size`、`resolution` 与最多 16 张 `image_urls`。
- `OpenAI Images 兼容`：文生图调用 `/images/generations`；存在参考图时调用 `/images/edits`，使用标准 `images[].image_url` 请求结构。

APIMart 的提交路径看起来兼容 OpenAI Images，但其异步 `task_id`、任务轮询、分辨率字段和结果结构是额外协议，因此不能只把 APIMart URL 换成任意服务地址。只有实现对应协议的服务才可复用同一配置类型。参考：[APIMart GPT-Image-2](https://docs.apimart.ai/cn/api-reference/images/gpt-image-2/generation)、[OpenAI Images API](https://developers.openai.com/api/reference/resources/images)。

Provider API Key 在 `server.yml` 中以 AES-256-GCM 密文保存。旧版 `.env` 中的 `APIMART_*` 仍作为兼容回退，但新部署应优先使用系统设置。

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

自动测试会 mock R2 与付费 Provider，不会调用真实付费接口。真实 DeepSeek、APIMart 或 ComfyUI 冒烟测试必须单独授权。

## 健康检查

- 存活：<http://127.0.0.1:55001/api/v1/health/live>
- 就绪：<http://127.0.0.1:55001/api/v1/health/ready>
- 初始化状态：<http://127.0.0.1:55001/api/v1/setup/status>

配置缺失时业务 API 返回 `SETUP_REQUIRED`；配置文件或数据库不可用时返回独立的降级状态，不会把用户送进一个不可工作的画布。

未预期的 HTTP 5xx 会在 API 容器日志中记录请求 ID、方法、路径、异常类型、Prisma 错误码和堆栈，但不会记录请求体、Cookie 或 Token。可用 `pnpm docker:logs` 按响应中的 `requestId` 定位。

更多产品与视觉说明见 [docs/DESIGN.md](docs/DESIGN.md) 和 [docs/PRD.md](docs/PRD.md)。
