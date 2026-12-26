# AutoReply

当前源码版本为 **0.10.5.0**。项目正从单店浏览器侧栏扩展到统一 AI 运营平台。目标是让运营在一个工作台选择多家已开的 BitBrowser 店铺，一次派单，按店查看进度，仅在需要时回到原窗口。

**第一阶段三店离线巡查已通过。** 开发工作区提供本机管理页、Windows 执行器、模拟 BitBrowser 环境识别和无侧栏任务调度。真实客户端、实店和 AutoReply MCP 均未接入。现有安装包继续使用插件与配套 Windows 组件。

## 从这里开始

| 我想了解 | 阅读入口 |
| --- | --- |
| 复跑三店巡查或查看结果 | [第一阶段三店离线验收](docs/架构/统一AI运营平台分阶段开发与验收计划.md#02-前十个工作日的验证任务) · `npm.cmd run check:agent` 自动验收 · `npm.cmd run demo:agent` 手动演示 |
| 产品定位和当前交付 | [产品定位](PRODUCT_POSITIONING.md) · [项目需求与功能边界](项目需求文档.md) |
| 统一平台如何连接已开环境 | [架构改造方案](docs/架构/统一AI运营平台与BitBrowser架构改造方案.md) 第 02 至 07 节 |
| 开发顺序与验收 | [开发与验收计划](docs/架构/统一AI运营平台分阶段开发与验收计划.md) · [全部项目文档](docs/README.md) |
| 安装、升级与配置模型 | [Windows 安装说明](安装说明.md) · [正式发布记录](https://github.com/kyle-1227/AutoReply/releases) |
| 评价与人工处理 | [评价库操作](docs/商品评分页运营自动化.md) · [本机通信与回复规则](评价接入约定.md) |
| 商品、SKU 和发品单 | [商品管理试用](docs/产品/真实商品管理试用与验收.md) |
| 本地联调与业务授权 | [评价同步接收端](platform/README.md) · [实店访问约定](AGENTS.md) |

`docs/`、`platform/` 和测试资料随源码工作区维护。安装版用户直接查阅同目录的安装说明、项目需求和评价接入约定。

## 目标架构

1. **统一平台**负责选店、预览、批准、进度、复核与审计。AI 通过 AutoReply MCP 调用受限业务工具，按钮与 AI 共用业务规则。
2. **Windows 本机执行器**计划按设备授权主动领取任务，通过 BitBrowser Local API 匹配已绑定环境。由插件主动建立的 Native Messaging 连接与本机桥接进程传递任务。
3. **插件后台**在允许范围内核验站点和店铺 ID，在独立标签中工作。日常无需打开侧栏。原页面保留给运营，身份变化或人工接管时暂停该店。
4. **数据与迁移**先用获准的快照、报表和离线模拟页。按店、按业务对账后再切换编辑权。Playwright/CDP 无插件驱动单独验证，不能在失败后自行接管。

三店离线演示中，MY-A 读取 3 条评价，SG-C 读取 2 件商品，MY-B 因模拟登录异常暂停。侧栏打开 0 次，业务写请求 0 次，未保存的编辑内容保持不变。

## 当前版本的使用范围

- 在 Windows 10 或 11 x64 上安装同版本组件，使用 Chromium 142 及以上内核。保留原扩展条目及浏览器资料。旧版升级和 BitBrowser 扩展分发详见 [安装说明](安装说明.md)。
- 评价任务、待人工和评价库从侧栏进入。**「开始生成并发布」会尝试公开回复。** 单纯测试连接、同步、资料或草稿时不要启动该流程。原插件定稿入队也可能触发发布。
- 商品工作台支持本店读取、档案维护、批量预览、内部发品单和独立演示。MY 和 SG 的真实商品提交均未开放。后台勾选、差异预览和店铺真实结果要分开核对。
- Native Messaging 负责插件和组件通信。版本弹窗的 BitBrowser 设置供环境识别与更新使用，不能由此推断平台已经配对或店铺已登录。企业评价同步需单独授权。
- 真实网页访问、数据上传、向模型发送内容和对外提交分别核对授权。登录或验证交给运营处理。

## 源码与开发检查

| 位置 | 当前职责 |
| --- | --- |
| `extension/app/` | 扩展后台、侧栏和页面路由 |
| `extension/core/` | 店铺校验、页面上下文、任务协调、原生通信、更新 |
| `extension/features/` | 评价、商品资料、订单和商品管理 |
| `extension/storage/`、`extension/sync/` | 本地记录、版本、防重、费用、评价待传队列 |
| `server/` | 原生主机、模型、翻译、凭据、费用、更新与评价上传 |
| `agent/` | 本机执行器、环境发现、任务租约、检查点和原生桥接 |
| `platform/` | 本机巡查管理页及独立的 v1 评价接收端 |
| `installer/`、`scripts/`、`tests/` | 安装交付、构建和隔离回归 |

项目使用 Node.js 24.14.0 或更高版本。以下命令在项目根目录执行。

```powershell
node scripts/version.mjs --check
npm.cmd run check
npm.cmd test
```

浏览器回归另需可用的 `playwright-core` 和对应浏览器。详见 [文档索引](docs/README.md)。构建扩展、安装包和统一安装器分别使用 `npm.cmd run package`、`npm.cmd run package:installer`、`npm.cmd run package:bootstrapper`。

软件版本来源是 `package.json`。发布前运行 `npm.cmd run version:sync -- 新版本号`，保持清单、协议和交付文档一致。模型规则、能力和存储版本分别管理。`output/`、`releases/` 中的历史记录、打包副本和测试夹具不作为当前开发计划。

- [下载统一安装器](https://github.com/kyle-1227/AutoReply/releases/latest/download/AutoReply-Install.exe)
- [查看本机通信、费用与回复约定](评价接入约定.md)
- [查看 Prompt v4.1 中文规则](server/prompts.zh-CN.md)
