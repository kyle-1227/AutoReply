# AutoReply 文档索引

**2026-12-26**　统一 AI 运营平台已完成第一阶段三店模拟巡查。现有安装版继续通过插件侧栏、Windows 本机组件和可选评价接收端工作。

## 产品和开发决策

| 入口 | 回答的问题 |
| --- | --- |
| [第一阶段三店离线验收](架构/统一AI运营平台分阶段开发与验收计划.md#02-前十个工作日的验证任务) | 怎样启动管理页、自动复验、检查故障恢复和区分模拟范围 |
| [产品定位](../PRODUCT_POSITIONING.md) | 平台为谁服务，哪些日常操作应当消失，哪些必须由运营处理 |
| [项目需求](../项目需求文档.md) | 当前开发版、试点需求 R01 至 R08 与单独验收的范围 |
| [统一 AI 运营平台与 BitBrowser 架构改造方案](架构/统一AI运营平台与BitBrowser架构改造方案.md) | 第 01 至 07 节讲工具选用、进程连接和专用工作页，第 08 至 12 节讲迁移、任务、MCP 和数据控制 |
| [统一 AI 运营平台分阶段开发与验收计划](架构/统一AI运营平台分阶段开发与验收计划.md) | 唯一现行排期参考。前十个工作日做离线样机，再按八周试点估算评审，包含 T01 至 T15 和 G0 至 G4 |
| [实店访问约定](../AGENTS.md) | 进入真实店铺的代理配置、权限与人工接管边界 |

## 现有功能与证据

| 主题 | 当前说明 | 验收和迁移重点 |
| --- | --- | --- |
| 安装和连接 | [安装说明](../安装说明.md) · [评价接收端](../platform/README.md) | 原生通信、比特环境管理和企业数据配对是三种不同连接 |
| 评价 | [评价工作流与评价库](商品评分页运营自动化.md) | 保留历史差额、跟进版本和人工决定。新平台草稿不触发原发布队列 |
| 模型和成本 | [评价接入约定](../评价接入约定.md) · [Prompt 中文稿](../server/prompts.zh-CN.md) | 按店铺、单款资料、任务代次和调用尝试核算。规则文本与工具授权分离 |
| 商品与档案 | [商品链接与档案核对](产品/商品管理页与本地资料核对.md) · [商品管理试用与模板](产品/真实商品管理试用与验收.md) | 保留商品 ID 绑定、规格选择、原值校验、编辑锁及内部发品单 |

## 维护和回归入口

| 要改动的部分 | 先看实现 | 隔离检查 |
| --- | --- | --- |
| 后台入口与任务 | [扩展后台](../extension/app/background/worker.js)、[任务协调](../extension/core/tasks/task-coordinator.js) | 店铺任务、断点恢复 |
| 本机通道 | [原生客户端](../extension/core/native/native-client.js)、[主机](../server/native-host.js)、[比特连接](../server/bitbrowser.js) | 原生通信、更新 |
| 评价同步和费用 | [评价存储](../extension/storage/archive.js)、[上传字段](../extension/sync/payload.js)、[接收端](../platform/receiver.mjs) | [评价同步](../tests/operations.test.mjs)、费用 |
| 商品与发品 | [商品服务](../extension/app/background/listings.js)、[商品通道](../extension/features/listings/integration/channel.js) | 商品操作、[商品自动化](../tests/listing-automation.test.mjs) |

先执行 [项目检查](../README.md#源码与开发检查)。浏览器回归在独立配置中使用脱敏样例，按需执行 `npm.cmd run check:operations`、`npm.cmd run check:operations:edge`、`npm.cmd run check:listings` 和 `npm.cmd run check:listing-automation`。测试页不得连接外部店铺。

**维护原则**　规划变化更新架构与排期，功能实际交付后再更新需求状态及操作指南。保留原始观测时间、证据、未确认项与授权边界。安装包副本、测试快照、历史报告和第三方文档不参与现行产品决策。

[返回项目首页](../README.md)
