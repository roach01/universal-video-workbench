# 案例依据与适用边界

本技能为独立整理的制作方法，依据 2026-09-16 至 2026-09-17 对 Higgsfield ONEIRIC 的研究及可复用的制作判断编写。累计读取 33 条生成记录的提示词（第二轮新增 16 条，其中一对使用相同提示词），查看目录、Canvas、两张作者展示的角色表和若干生成图。此前对 4 段视频抽帧；第二轮另对一组输入视频与续接输出抽帧，共涉及 6 个视频文件。没有遍历全库、完整审片或系统核听声音。

2026-09-17 后续追查已取得项目列出的四个原始 `.skill` 附件。浏览器观察到原项目 Brief 编辑器快照请求，从返回内容的附件描述与文件字段匹配出真实 CDN 地址，再下载原件。四包 ZIP CRC 检查通过，含 7 份 UTF-8 Markdown、71,467 字节；已完整读取，解压件与包内文件逐字节一致。原件没有被改写、安装或执行；本技能是据此修正的独立中文制作方法，不是把源站四个技能原样拼接。这里的工具型号是案例记录，不是当前能力或价格承诺。

## 已取得的原始附件

| 原件与原始地址 | 包内内容 | 本技能采用的位置 |
|---|---|---|
| [tig-scene-engine.skill](https://d2ol7oe51mr4n9.cloudfront.net/user_3CJPreqcNMXMgR5BsQfXBILXuTo/a937b465-0825-4d58-81fb-dd0a86267fdb.skill) | `tig-scene-engine/SKILL.md` | 故事参考中的 Tig 五项定义、序列范围、信息回报、观众判断与修复幅度 |
| [CINEDANCE HIGGSFIELD SKILL.skill](https://d2ol7oe51mr4n9.cloudfront.net/user_3CJPreqcNMXMgR5BsQfXBILXuTo/bac62792-edda-4b0a-82da-c02f56a6ab97.skill) | `cinedance/SKILL.md`（V4）；`references/blocking.md`、`optics.md`、`physics-lighting.md` | 提示词组织、首帧与切镜、摄影光学、曝光关系、参考职责与局部限制 |
| [tig-diagram.skill](https://d2ol7oe51mr4n9.cloudfront.net/user_3CJPreqcNMXMgR5BsQfXBILXuTo/c1d328d6-3db2-4da5-b77b-cd9ad94e2a84.skill) | `tig-blocking-map/SKILL.md`（v2）；附件名与包内名不同 | 空间参考中的图像/文字/引用结构三层排查、颜色与字母映射、连接块 |
| [tig-acting-task.skill](https://d2ol7oe51mr4n9.cloudfront.net/user_3CJPreqcNMXMgR5BsQfXBILXuTo/83b4f3cb-0ec9-41ba-af13-858a40d24ba6.skill) | `tig-acting-task/SKILL.md` | 全场及结尾先读、共同事件/方向/活动的区分、动机约束、策略断点、双人对照 |

来源项目为下文链接的原始 Brief，快照资源为 `dam-editor-worker.higgsfield.ai/brief/85a0f627-285b-4c8a-ac20-bcfd309d54c5/snapshot`。此处的“全部取得”只涵盖上述四包及其内全部文件，不涵盖网站或项目全量素材。

原件 SHA-256（按上表顺序）：

1. `e2fd199e2796bf2d8a86b75fde0aca92bfc8af80ee4912392c2adf85992f358b`
2. `cb72983b6ff0598476a5b2610edea594ab57f09d783d62ab42776a402e18b4f7`
3. `558582f8279772243d774707587fd6ef073c87b9ddc8ca34981833734c97ec9a`
4. `a6ec342b63701b6fc8b6c71c7261c443324597f91aae9f2fb3674b60283884a8`

## 源文件带来的重要修正

- **Value Shift 定义纠正：** 上一版以关系、权力等状态变化概括；原文特指反转引发的观众对人物的重新判断。技能现将通用状态检查与 Tig 定义分开，不再混称。
- **序列不是单场：** 原法的至少一次反转针对已经解决的序列；单场可以只升级压力。失败策略应带回新信息，不把每次失败都当成坏写作。
- **表演从全场与结尾理解：** 共同事件、共享方向、个人动机、具体活动不是同一字段；目光承担判断任务，而非按秒编舞。沉默和昏睡人物也不能被排除在导演理解之外。
- **位置图 v2 的三层方法：** 图像减填色但保留可见线条；视频连接文字专讲职责；允许时正式资产在前、位置图最后。效果是作者经验，未做对照成功率验证。
- **CINEDANCE 并非禁用所有否定：** V4 明确允许保护局部规则的否定句及必要的负面约束。位置图连接段的特殊用词建议不宜推广到所有提示词。
- **摄影方法补全：** 原包有六档对角视场角示例、机位、焦点、光源和曝光取舍。技能保留可见结果原则，不把示例距离、短句数量、遮挡比例或精确角度当作模型保证。
- **作者偏好与用户任务分开：** 固定总目标、英文输出、硬切偏好、分步等候、写实效果是原文中的方法或默认偏好；不能覆盖用户指定的类型、语言、剪辑方式、风格和已经授权的范围。

## 支持关键决策的样本

| 样本 | 读到或看到的事实 | 可转用的判断及限制 |
|---|---|---|
| [作者的角色表说明](https://higgsfield.ai/generate?projectId=85a0f627-285b-4c8a-ac20-bcfd309d54c5&brief=1) | 分开做脸与服装，展示大脸加全身的组合表 | 分配参考职责；原脸像素保留是作者要求，未做像素验证 |
| [Sam 选角图](https://higgsfield.ai/generate?projectId=4bf94998-b78b-46b7-b02c-305bbabe7f2a&preview=d5992252-98c8-4ae9-acb2-a9a4a2087aec) | Soul Cinema 生成带性格表情的头肩近景 | 身份探索不必全是无表情证件照；未认定该图最终定版 |
| [法师服装图](https://higgsfield.ai/generate?projectId=85a0f627-285b-4c8a-ac20-bcfd309d54c5&preview=ccae2e84-3527-50c9-aa98-8262d6e94267) | Soul 2.0 提示词要求同尺度正背面与完整鞋脚 | 全身、材质和服装连续性应有可检查要求 |
| [Sam 服装局部修改](https://higgsfield.ai/generate?projectId=4bf94998-b78b-46b7-b02c-305bbabe7f2a&preview=fd746792-6150-4be8-b9f4-55e6955f8f3c) | GPT Image 2 使用短俄语指令修改举枪姿势 | 已有视觉输入时可集中写差异，不强制长英文 |
| [Bob 日常服装探索](https://higgsfield.ai/generate?projectId=4af7f396-ecc5-446a-b70e-0f5187a11d38&preview=879f44e5-4018-42ee-8e2b-b9ece0bcf9cc) | 文字要求全身，结果仍裁切腿脚 | 提示词与高分辨率标签不能代替验收 |
| [Scene 10 群戏](https://higgsfield.ai/generate?projectId=a69d889d-6d5d-40f9-96c5-4298bc2948fa&preview=37c0e59e-64ee-44bf-9edd-3e6c0fb28b75) | 文字要求空手，位置图与视频都保留抱吉他姿势 | 先消除图文冲突；一个案例不能证明模型永远优先听图 |
| [Rudy 厨房试镜](https://higgsfield.ai/generate?projectId=e8cf1d41-c30a-4bd4-9311-b7a05d921285&preview=8a8f659d-5b83-493a-8cec-6daafe68e38e) | 分别附厨房与肖像，另写动作、机位、声音 | 绑定实际输入并分配职责；未完成该段视听验收 |
| [眼部推进镜头](https://higgsfield.ai/generate?projectId=1009030a-482d-4876-ae6e-df5db14b96fe&preview=5d2bbad2-2294-4013-b94b-4d86a3d97ec5) | 请求约 8 秒，文件约 10.04 秒；抽帧见推进到眼部 | 时间码需用实际结果校准 |
| [驾驶舱转场](https://higgsfield.ai/generate?projectId=0843bbb7-0e46-4ecb-a24f-11573900598f&preview=842920c0-cef5-43c5-9d7c-4e584b033ed5) | 提示词安排骤停、惯性前扑和回头；抽帧能见主要动作 | 转场可先设计动作与声音；没有确认全部细节与后续剪接 |
| [追逐返工](https://higgsfield.ai/generate?projectId=55bded4f-3b81-497d-a3fd-9916e60e2221&preview=94ada58a-1dd3-437e-a0cd-34065add5475) | 优先列出数量、外形和绑定条件，使用否定要求 | 不把“绝不使用否定词”写成通用规则；无成功率对照实验 |

## 第二轮新增记录与修正

以下为生成记录中的要求或可见结果，不代表全部进入最终成片。

| 新样本 | 发现 | 对技能的影响 |
|---|---|---|
| [特洛伊攀梯 A](https://higgsfield.ai/generate?projectId=473439b8-d055-4933-977e-d569d5a3df9d&preview=f726607d-162d-4ae3-907e-9398d177f7a4) / [B](https://higgsfield.ai/generate?projectId=473439b8-d055-4933-977e-d569d5a3df9d&preview=283319c8-bfd1-4ddd-ac04-adc1aab48c34) | 两条使用相同主体提示词：杆推动梯子、先慢后加速、下坠拉扯衣料、在下坠时说台词。文字有 16:9、10 秒和另一种口音 | 写动作因果与对白触发；相同提示词不算改写实验；不要把该口音覆盖到日常声线 |
| [法师送行与俯冲](https://higgsfield.ai/generate?projectId=a1c08dd8-b278-401b-8ca1-ad55f9b5efdb&preview=ee5a6013-a5c6-49d6-bbf3-c2d17b4dc043) | 六图职责；前排四名固定法师与额外人群分开；卷轴收进包并关好后才转身切镜，展翼留到下一镜 | 身份层级、动作依赖、角色与坐骑尺度、跨镜拆解；未验证所有动作成功 |
| [VO Sam 文件夹中的镜头](https://higgsfield.ai/generate?projectId=e06bf00e-bc30-482e-b36f-60968be06458&preview=703d591d-f6ea-4b51-8987-25ff3d35ea8a) | 实际是宽景切 Sam 近景说话的指令；逐句安排质疑、嘲弄和观察对方 | 潜台词与逐句策略；目录名不能证明这是独立配音文件 |
| [童话转场前段](https://higgsfield.ai/generate?projectId=7e556458-78ac-4d40-a5da-2e7980d59da2&preview=fc3b3bbd-ebd9-46d7-8266-054f7989599d) | 表演块要求全程闭嘴，正文却要求前段张嘴大笑；画外声音驱动搜索目光和坠落 | 加入部位与时间范围的矛盾检查；不照抄整条长提示词 |
| [童话转场续接](https://higgsfield.ai/generate?projectId=edee51b6-1925-433a-ab19-bdf42ff791be&preview=ddd53b0c-96e9-419f-9dad-66462bc19cba) | 实际绑定 3.072 秒视频，用短俄语要求人物继续环顾、坐稳；输出 10.041667 秒，抽帧见相应主要状态变化 | 视频输入能提供时间上下文；短续写不同于无输入的独立镜头。不能仅凭两个文件证明无缝衔接 |
| [实验室至标题](https://higgsfield.ai/generate?projectId=7cad0654-d532-484e-ac2a-044faacab8db&preview=9a62b62d-5d19-4a46-bb62-0cfbe2832b86) | 视频续接加标题图，灯光闪亮处切到神经图形，刺激后反应逐渐衰减 | 叙事原因驱动图形运动，分别控制摄影机、文字与装饰 |
| [标题静态设计](https://higgsfield.ai/generate?projectId=98656089-5721-4241-ac34-26570996e0bf&preview=de9ecf07-f793-4eef-aca7-04ba8a35f491) | Soul Cinema；单词、字形、线缆网络、背景色和焦点分层一起设计 | 先验收文字与静态布局，再安排动画；未认定该图就是后续绑定图 |
| [狮鹫造型](https://higgsfield.ai/generate?projectId=87520f71-3787-4368-9fe9-00c79b994adb&preview=8cbc980b-c890-4ed5-a544-b9b8ac2dd6fa) | 定义四足、双翼、翼根、尾巴和鞍具位置；Soul Cinema 记录里出现其他平台风格的参数后缀 | 生物结构先于运动；提示词中的开关不等于工具实际支持 |
| [狮鹫飞行试镜](https://higgsfield.ai/generate?projectId=bb7a9a8c-6ac5-427d-b64f-3313b8751f68&preview=db42b12f-2a85-42de-a3cf-0ebc3897008a) | 环境与生物分图；俯冲、展翼减速、贴地、近水和爬升；要求草叶和水花响应；页面为 1080p | 静态资产还需运动试验，检查外界响应；没有成功率或费用对照 |
| [四名法师参考图](https://higgsfield.ai/generate?projectId=3bdbfccc-7efa-4911-a81f-a9ad3c310611&preview=c9d2d228-2803-4831-bca5-fae5ca5101a2) | 年龄、体型、服装材料与位置逐人区分；成图所见下肢仍被裁切 | 组合表展示差异；完整性按用途验收，不因文字写全身便视作合格 |
| [花粉袋道具表](https://higgsfield.ai/generate?projectId=13893828-eb4c-4936-9db7-099242efddd6&preview=d7b3cee7-97be-45fa-83f2-e8b00623a343) | Seedream 4.5；关闭、打开、侧面和抽绳/装饰局部，强调同一道具 | 补道具的开合、操作接口与跨视图一致性 |
| [位置图生成](https://higgsfield.ai/generate?projectId=a69d889d-6d5d-40f9-96c5-4298bc2948fa&preview=57b8f562-33cc-42cc-a45d-0e242a104eee) | 有真实构图输入，要求蓝/橙/黄轮廓，原裁切、姿态、道具不变，禁止图中文字 | 从实际图核对颜色和几何；不能沿用别条提示词里的绿线映射 |
| [位置图修改](https://higgsfield.ai/generate?projectId=a69d889d-6d5d-40f9-96c5-4298bc2948fa&preview=40bfe2cc-9d4b-41b6-b517-39d7d4669d86) | 短句要求黄色人物变矮，附图是此前的线稿；未测量实际缩短量 | 作者建议回原帧，素材中也存在线稿派生；保留原帧校验，不把一种方法说成唯一规范 |
| [年轻医护近景](https://higgsfield.ai/generate?projectId=a5b37f00-4629-41e6-8a07-9c3836680f79&preview=a00463d5-d85c-46d5-8a56-f75c7a6a17f3) | 只拍脸和上身，擦拭工作延伸到画外，句间抬眼看医生，列出三句对白 | 画外动作保持角色正在工作；只要求镜头需要可见的复杂度 |
| [医护退场与病人俯拍](https://higgsfield.ai/generate?projectId=a5b37f00-4629-41e6-8a07-9c3836680f79&preview=889aa3bf-42bd-498a-8103-e75db8864e15) | 最后擦拭、丢纱布、记完数据、离开后升至俯拍；泪水方向与平躺姿态绑定。文本末尾残留聊天修改说明 | 道具去向、动作依赖和姿态物理；提交前移除修订旁白 |

续接的两个本地文件实测均为 4398×1886、24 fps，输出页面显示 4032×1728。页面信息与实际文件可能不同，应分别记录；音轨存在不等于已经核听过。

## 说明与实践的边界

- [作者 Brief](https://higgsfield.ai/generate?projectId=85a0f627-285b-4c8a-ac20-bcfd309d54c5&brief=1) 说明场景压力测试、共同事件、角色任务、图解颜色连接、路径、固定声音块和五阶段剪辑。前两轮依据 Brief 与样本整理；本轮补读全部附件原文后已纠正定义并补齐细节。独立模板与作者原文分别保存。
- Brief 强调模块顺序、正向表达和回原帧；记录里也有短句、不同分块、负面词、直接编辑线稿及互相矛盾的限制。技能保留其目的，按实际问题选择做法。
- “每镜独立”针对没有历史输入的生成。真正绑定了视频的续接拥有部分可见时间上下文；仍需确认工具能力及末端状态，不能只写“和前面一样”。
- 按颜色精确点名有助于编辑定位，但不能保证厘米级几何变化。原图、文字要求、实际图与验收结果需要分开保存。

## 不应从案例推导的结论

- 参考图必须去头、必须九宫格、必须指定分辨率或固定生成张数。
- 全部题材都适合 2.39:1、变形镜头、固定视线角度或同一段时长。
- 某个模型名等于永远最佳，某种强调格式可以永久锁脸或锁声。
- 资产总数等于失败次数、最终镜头数、成本或成功率。
- `.skill` 文件名、提示词标签、文字中的“100% 一致”等于平台已实现对应能力。

引用具体项目时链接到支持该说法的记录；解释通用建议时标明是根据观察提出的做法。日后新证据推翻局部方法时修改对应参考，不把新失败案例继续叠成普遍禁令。
