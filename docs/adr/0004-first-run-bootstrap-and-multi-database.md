# ADR-0004: 首次启动引导与多数据库运行时

## Status

Accepted

## Context

应用需要同时支持命令行与 Docker Compose 启动，并允许部署者在首次启动时选择 SQLite、MySQL/MariaDB 或 PostgreSQL。数据库连接不存在或配置损坏时，API 仍必须能够启动并提供初始化页，不能在 NestJS bootstrap 阶段直接退出。

Prisma schema 的 datasource provider 是生成时配置，不能用同一个生成客户端在运行时任意切换数据库方言。

## Decision

- API 先加载 `data/server.yml`。文件缺失时进入 `REQUIRED`，文件损坏或数据库不可用时进入 `DEGRADED`；只有 `READY` 才开放业务 API。
- `/setup/status`、数据库测试、存储测试、初始化与 liveness 路由在未初始化时保持可用。
- 初始化顺序固定为连接测试、存储测试、对应 provider migration、原子写入服务器配置、建立运行时 Prisma 连接。
- SQLite、MySQL 和 PostgreSQL 使用同一领域 schema 源文件生成三份 provider-specific schema、migration 和 Prisma Client。
- 运行时分别使用 Prisma 官方维护的 `better-sqlite3`、`mariadb` 与 `pg` driver adapter。
- 根命令和容器入口先生成 `runtime-secrets.yml`，再启动 API/Worker。首次注册的用户成为管理员。
- Docker Compose 不内置数据库服务。SQLite 是零依赖默认方案；外部数据库使用初始化页输入连接地址。

## Consequences

### Positive

- 全新机器无需先准备 MySQL 即可打开配置页。
- 三种数据库都使用对应方言的 migration，不依赖运行时替换 schema 文本。
- 命令行和 Docker 共用完全相同的初始化状态机与数据目录。
- 配置错误有独立状态，不会误导用户反复登录或进入不可工作的画布。

### Negative

- 构建产物包含三份 Prisma Client 与 migration，镜像体积增加。
- 切换已有安装的数据库类型不属于本期能力，需要显式数据迁移流程。
- 当前单 API、单 Worker 约束下，配置写入没有实现分布式锁。

## Alternatives Considered

**只通过环境变量选择数据库**

- Rejected: 缺少配置时 API 无法提供首次启动页面，也不满足 Docker 零依赖启动。

**运行时修改一个 Prisma schema 的 provider**

- Rejected: Prisma Client 和 migration 都与 provider 相关，运行时文本替换会产生不可审计的构建结果。

**Compose 同时启动 MySQL 和 PostgreSQL**

- Rejected: 浪费资源并扩大维护范围；SQLite 已覆盖一键启动，外部数据库由部署者选择。

## References

- https://docs.prisma.io/docs/orm/v7/core-concepts/supported-databases/database-drivers
- https://docs.prisma.io/docs/orm/v7/reference/supported-databases
- https://docs.docker.com/compose/how-tos/startup-order/
