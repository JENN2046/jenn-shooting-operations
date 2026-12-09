# 看板娘 · 事务协作 R1

日历只负责展示。这里补「能不能办、由谁确认、结果是什么」，不复述日历。

## A · 隔离只读候选
- 现有 Board 中的轻量入口。可看插单空档，缺时长只追问时长。按 JSO 工作窗口、已排时段、已锁时段与拍后缓冲估算；只展示两个候选，不承诺接单。同一轮没有指定拍摄类别时用配置中最大的拍后缓冲；有未知占用时宁可返回不可核实。查验结果不会写入排程，不打模型 API。
- 公开查询只回时段和估算用缓冲。客户字段、订单明细、阻塞来源和浏览器历史不会进入结果；聊天仅本页内存，独立浏览器互不可见。
- 单场次的提前影响走原 `previewShift`，必须先用现有业务权限登录。匿名点击不能执行；回包只给差分时间和结果，不暴露他单明细。现有用户登录权限维持原样。
- `createHttpApp` 中隔离测试显式启用；正式 server 没有启用路径，也没有新增正式凭据。
- 定向入口：`node --test tests/studio-coordination-read.test.mjs`。Chrome 双端：`JSO_PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/verify-studio-coordination-browser.mjs`。测试用的都是合成工单。

## B · 隔离协调闭环
- 现有公开看板仍免登录、只读。空档旁可直接选用时段；也可手填插单或改期需求。核对卡片显示工单号（如有关联）、北京时间、时长、紧急程度和原因。首次确认前核验同事身份，表单不跳走，不会清空。通过可信服务端签发 15 分钟单次验证码，成功后设可复用、可撤销的 7 天同事会话；同事不获得管理员权限。
- 不从姓名或工单号推断权限。没有 JSO 权威提供的本人订单权限时拒绝关联订单请求；新插单可不关联旧单。HTTP 层可注入 `mayUseOrder` 对接既有订单授权，隔离验收使用合成映射。默认未接线时不允许任何私有订单。
- 同事确认后才冻结结构化申请；JSO 原事项 ID 对齐 Core requestId。仅第一次尝试接纳，回包丢失只查原回执；跨浏览器身份不能看到他人回执。未确认的回执不会显示为已派发。可从原浏览器刷新查最后一笔已确认申请。
- Core 入口仅允许可信内部服务提交/查回执，不接受浏览器来源、目标或传入正文。指定 Kaka 原生人格及固定「JSO 事务协调」Topic，通过现有 Work/History/回执处理。执行前重新向 JSO 核对身份、订单和最新事实。此联络回合仅生成建议，不带工具权限、私人话题历史或自动记忆结算；Kaka 原私人会话不受影响。JSO 只投影协调状态，不回传内部正文。
- 隔离入口：现有 `createHttpApp` 注入 `studioCoordinationEnabled`、`studioCoordinationRuntime`；默认关闭。Core 同样默认关闭。真实同事身份来源和订单权限绑定、内部网络与正式渠道需要上线前联验。未部署、未对外开放。
- 验证：JSO `node --test tests/studio-coordination-{read,submit}.test.mjs`；在 VCP 仓库用 Node 24 执行 `JSO_TEST_ROOT=<JSO工作树> JSO_PLAYWRIGHT_MODULE=<playwright/index.mjs> node --test --test-force-exit tests/native/core-studio-coordination.test.cjs`。测试启动同一隔离 Core、真实 JSO HTTP 和本地合成 Provider；Playwright 走 Chrome 394×734、1920×1080。

## C · 隔离决策闭环
- 工作台的「同事协调申请」只对已获 Jenn 资源管理权限的现有管理员显示。服务端通过窄入口读取这笔 Work 的 Kaka 正式建议；不读取整条话题，不给同行回传建议正文，建议文本也不参与执行。
- 改期只接受这笔申请关联工单唯一的既有场次，保留其原时长，沿用 `proposeReschedule → reschedule`。新插单先关联已就绪的真实 JSO 工单，复用 `generateProposal → adoptProposal`，只选这一单，不擅自建工单、不自动采用同批其他安排。两路都展示原/拟安排和实际缓冲。
- 人工确认绑定一次预览、操作者、排程/投影版本和原生预览的配置/指纹。发现变化、撤权、工单关闭或硬排程冲突即停止，重新预览后还须再确认；不会因 Kaka 回答或页面刷新自动改动。
- 决策先预留原操作号；随后只调用一次原生执行。请求超时、断线或中途无法确定结果只能读原回执。校验正式回执后才给提报人显示「工作室已确认」和该次时间；没有回执提示待核对，不能替代实时日历。
- 通过 `enableDecisions: true` 在既有隔离 Runtime 上启用；默认关闭。验证：`node --test tests/studio-coordination-decision.test.mjs`，带 `JSO_PLAYWRIGHT_MODULE` 可一并跑 Chrome 桌面、手机视口；VCP 侧 B/C 配对测试使用真实原生 Work + 本地合成 Provider。禁止把本地验证当作正式身份绑定、真实模型联验或上线许可。


## 申请状态卡与管理员时间对照
- 提交后折起空档查询及旧选择提示，只显示当前申请的状态卡。浏览器只保留原事项号；刷新与短时更新只读提报人本人回执，不会补发 POST。无法核实时不显示他人或过期会话的申请详情。
- 工作台将提报期望、原安排和可采用的时间放在同一预览旁；按钮写明将要确认的时段，私有建议可按需展开。现场审批和原生写入没有改变。
