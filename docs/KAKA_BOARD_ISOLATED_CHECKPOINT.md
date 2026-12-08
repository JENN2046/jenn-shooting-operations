# 隔离试用检查点：JSO Board / Kaka
本地专用分支，基于 Board 预览 529bceb。不是正式发布候选。正式看板、Core 与固定公开/私有预览未修改。
保存范围：Board 双角色对话、原生 Core Topic/Work 回执、DS 表情包分段渲染、同会话鉴权，以及接口和浏览器测试。
使用 Core 5ca5341。此检查点不包含生产/试用密钥、Kaka 人格原文、真实表情包素材、对话、SQLite、日志、node_modules 或 Core 目录。合成日历和样例图片来自预览基线。

## 恢复
1. 运行 `scripts/prepare-kaka-preview-core.sh <VCP 仓库> <兼容测试运行时 node_modules 的绝对路径>`。
2. 以独立 HOME、无日用环境变量启动。例：`root=$PWD; mkdir -p "$root/home"; (cd core-src/apps/server && env -i PATH="$PATH" HOME="$root/home" LANG=C.UTF-8 node "$root/preview.mjs")`。无试用配置时只有 fixture，不能称为 Kaka。
3. 真 Kaka 需要另行提供受限模型通道、受保护的人格源及与源匹配的 DS 表情包素材。配置通过 `JSO_KAKA_TRIAL_CONFIG` 指向 owner-only 的本机文件；不把该文件或其依赖写入 Git。服务只监听回环。不要开放到公网，也不要用正式身份或客户记录。测试环境允许后再运行 `live-smoke.mjs` 或 `sticker-browser-test.cjs`，它们会实际调用模型。
4. 浏览器测试默认用现有本机 Chrome 与 Puppeteer 测试环境。Windows 测试只走本人授权的临时本机连接，不属于发布环境。

## 本轮验收
- 实际角色对话独立、跨会话和切错角色读取失败、原请求回执可读。
- 真 Kaka 返回真实 DS 表情图，Chrome 成功解码；QLL 同一试用地址实际读到图片。
- 不公开 Git 分支、不合并、不发版。
