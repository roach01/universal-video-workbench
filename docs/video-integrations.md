# 宿主机视频服务

Wan CLI 和 LibTV CLI 在运行 Docker 的宿主机执行，容器不安装 CLI，也不读取它们的登录凭据。两者使用宿主机当前登录账号，工作台用户提交的任务会消耗该账号积分。

1. 按 `@wan-ai/cli` 随包的 `README.zh-CN.md` / [LibTV 官方 CLI](https://www.liblib.tv/cli) 文档安装并登录。当前验证版本为 Wan 0.0.3、LibTV 1.1.3。
2. 在项目根目录运行 `pnpm host-cli:start`，保持进程运行，再运行 `pnpm docker:up`。
3. 设置 → 视频服务可以检查三个服务状态，配置 Scail Web 外部 API Token。
4. 视频节点选择相应 Provider、模型、模式及参数，然后连接参考素材运行。

桥接服务默认监听 55102，所有请求要求随机 Bearer Token。首次启动生成 `.host-cli/access-token`，Docker 通过只读挂载读取。`.host-cli` 被 Git 忽略，包含任务日志和生成文件，请勿公开。只接受固定业务操作，不提供任意命令或任意文件读取接口。宿主机 CLI 路径可通过 `WAN_CLI_ENTRY`（JavaScript 入口）、`LIBTV_CLI_PATH`（可执行文件）指定。非 Windows 环境的 Wan 默认通过 PATH 调用。

可配置 `HOST_CLI_HOST`、`HOST_CLI_PORT`、`HOST_CLI_DATA_DIR`；API/Worker 对应配置 `HOST_CLI_BRIDGE_URL` 和 `HOST_CLI_BRIDGE_TOKEN_FILE`。服务绑定地址必须能从 Docker 访问。

## 参数与引用

- LibTV 模型目录和 schema 由 `libtv model search -t video` / `libtv model <id>` 实时取得，缓存一分钟。按各模式的 `settings`、`advancedSettings` 展示字段，尊重枚举、默认值、范围、步长和 `originalField`。每抽只提交一次，每次建独立画布，不修改宿主机现有项目绑定。素材用 `upload` 导入，连线后把 `{{node:...}}` 改为 `{{Node ...}}`。
- Wan 3.0 支持文生、首尾帧、主体参考、全能参考和视频编辑。图片、视频、音频按实际媒体序号转换为站点对应标签。参考视频/音频不自动截短；可明确填写时间范围，累计参考时长、输出时长和素材数量在提交前校验，官方 CLI 再做完整校验。
- Scail 使用外部 API 的原始二进制上传，必须连接一张参考图片和一个驱动视频；支持动作迁移、人物替换、短边、帧率、种子、采样参数、检测提示词及滑动窗口。外部 Token 以 `scail_pat_` 开头，仅加密存储在服务器数据目录中。Docker 连接宿主机服务时地址通常是 `http://host.docker.internal:8000`。

## 费用与恢复

Wan CLI 当前能返回可用积分，但没有参数组合报价命令；LibTV CLI 返回部分模型的计价规则，未提供完整报价或账户余额命令。界面随参数变化显示官方可获得的信息；没有数值报价时明确标注不可预估，不用套餐价格推算。Scail 外部 API 不开放报价，完成后记录 `billing` 实际费用。

桥接任务先持久化后执行，重发相同业务键返回同一任务。LibTV `--run` 自行阻塞等待终态，桥接层不额外轮询或给它设置超时。Scail 持久化上传后的原始请求与幂等键。响应丢失或宿主机重启后的不确定任务需人工核对远端记录，不自动重发付费调用。暂停/取消工作台运行会停止本地等待；这些 CLI/Scail 外部接口未开放取消能力，已提交的远端任务可能继续执行和扣费。

验证：`node --test scripts/host-cli/adapters.test.mjs`，以及 API/Web 对应集成测试。CLI 登录检查和模型查询不提交付费任务。
