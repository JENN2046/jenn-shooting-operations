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

## C · 接回现有最终决策
- JSO 记录最新可确认提案、对应排程版本及最终业务回执。Jenn 确认的对应版本仍有效才允许执行；过期重算并重新确认。看板娘只反馈业务状态，不返回 Kaka 完整内部回复。
- C 段的正式执行确认与旧版本冲突还未验收。生产及真实 Provider 均未动，不绕过现役 Core 的既有未结清操作。
