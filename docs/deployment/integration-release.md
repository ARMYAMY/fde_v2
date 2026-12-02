# 固定版本 integration 运行包（A）

关联 [Issue #141](https://github.com/ARMYAMY/fde_v2/issues/141)。本工具只生成新服务器联调候选包，不修改旧 main 正式发布工具，不部署或初始化任何服务器。A 的可搬迁包、B 的新库初始化、C 的完整运行与恢复演练、D 的服务器落地分别验收。

## 先固定代码，再生成包

读取根 AGENTS、团队开发流程及在途 PR，使用独立任务分支。PR 回 dev-architecture 时，专用 `Isolated integration runtime package` 工作流构建实际合并候选，并记录 HEAD、目标、候选 SHA 与 tree。既有 foundation CI 仍须通过，不能由本工作流取代。源码、数据库和业务测试不在本机执行。

工作流合入后，手工构建输入必须是完整 40 位 SHA，且该提交可从远端 dev-architecture 追溯。默认分支还没有此 workflow 时，不能宣称手工入口已启用；如需 main 仅同步工具入口，另按流程审批。PR 生成的候选包用于评审，不是 main 正式发布包，也不自动获得发布授权。

Node 固定为 runtime-lock.json 所列补丁版本和官方归档 SHA-256；Ubuntu 固定 amd64 镜像摘要。准备阶段只安装 OS 前置项、下载 Node 和按锁安装依赖，不执行项目或依赖生命周期。构建阶段断网、非 root、只读输入、限制 CPU/内存/进程及时间；仅在临时副本离线构建 SQLite 原生模块，使用包内 Node 的头文件，不回退主机 Node。

包名包含完整提交和构建 run/attempt，不覆盖历史产物。包内包含：

```text
runtime/node                  固定 Node，可离开构建镜像运行
app/boot.js                   应用；原业务实现不改
app/public/                   正式前端产物
app/document-parser-child.js  正式解析子进程
node_modules/.fde/            运行依赖闭包，保留各版本和 peer 上下文
node_modules/<包名>           只指向包内的相对链接
tools/legacy/                 package.json 已登记工具，只打包、不自动执行
tools/bootstrap/              仅当同一固定源码包含 B 时打包，不借未合并分支
tools/parser-probe.mjs        使用正式解析适配器的诊断
tools/verify.mjs              文件、链接、模式、来源核验
bin/fde                       固定物理目录、核验后启动
meta/                         Node 许可、运行锁及 OS 前置项
release-manifest.json         来源、依赖、资源、构建和文件摘要
```

所有生成入口额外执行 Node 语法核查，防止构建横幅与 CLI 的具名导入重名；专项回归在隔离 CI 中复现旧横幅冲突并验证新横幅。不复制源码目录、开发依赖、真实 .env、数据库、客户上传资料或历史 Caddy/recovery。应用内原本引用的内置资料可能进入前端或服务构建，本任务不将其冒称为空白资料环境或擅自删除。

## 再搬迁，核对运行结果

构建后核对归档与 manifest 摘要、成员路径/类型、内部链接和完整文件清单。manifest 记录 runtimeNodeVersion、原生模块版本/ABI/平台、实际系统库摘要、OS 版本清单、锁摘要、run/attempt 和构建镜像 ID。摘要用于完整性与版本对应，不代替可信下载渠道或数字签名。

从归档解出一份新目录，以只读挂载进入独立 Ubuntu 24.04 容器。容器无 Node/npm/pnpm、源码、构建工具或依赖缓存；只挂候选包、合成测试数据及独立测试驱动，断网、非 root，不映射端口。驱动由包内 Node 执行，验证：

1. SQLite 原生模块真实读写、Canvas 原生绘图。
2. 经正式子进程适配解析合成 DOCX、Excel、PDF 和图片 OCR；PDF.js、Tesseract worker/WASM/中文语言资源从包内解析，不联网获取。
3. 从包启动正式应用，验证首页、带摘要静态资源和 API 错误路由；停止自己创建的进程。
4. 运行后再次核对清单，发布目录没有写入。OCR 默认缓存落在专用可写工作目录，不能靠可写 release 通过测试。
5. 若固定源码带 B，打包其 CLI/SQL/清单并执行重复 init/verify。若未带 B，报告明确 `pending-B`，不能拿空库 HTTP 静态启动冒充登录或业务验收。

产物上传同时保留 `release-checksums.json` 与 `rehearsal-report.json`。只有工作流成功且指定 PR Agent 复审通过，才进入集成合并决策。目标分支/源码变化时重新核对候选及适用 CI；旧包不能代表新提交。

## 在隔离运行包里验证业务和恢复（C 第一批）

同一次 Actions 作业继续使用已校验并解压的归档。正式应用在断网 Ubuntu 容器内用包内 Node 启动；另一个容器里的 Chromium 只通过共享的回环地址访问它。浏览器看不到数据库、附件卷和备份。

1. 从全新的测试库登录，按页面提示修改初始密码，再用新密码登录。浏览器用当前会话调用真实客户和项目创建接口，到项目列表打开对应项目。这一步覆盖后端建档和前端读取；外部 AI 生成知识包的交互需单独验收。
2. 通过项目资料库页面上传一张合成图片，再从页面下载原件，比较下载字节和摘要。
3. 停止应用确认退出，用只读源卷建立同一时点的 SQLite、附件及配置副本。恢复实例只挂载新数据目录和只读恢复材料。用新浏览器重新登录，打开原项目，下载同一份附件并复核字节。
4. 查看 Actions 日志中两个阶段的 `FDE_BUSINESS_BROWSER` 记录，以及同一联调包产物下的 `business-rehearsal-report.json`。报告对应提交、代码树与压缩包摘要；只在两次浏览器核验均通过后生成。初始/新密码、原始备份、Cookie 和浏览器会话都留在临时 runner。

该演练使用一个已停写的合成项目和一份附件，服务通过 HTTP 回环访问。包内 A/B 探针的 login 字段只描述该探针自身；业务验收以本节的独立报告为准。手工重建历史版本时，包含本节演练之前的提交仍按其原有范围验收。

## 后续部署演练与服务器操作

运行前由受控环境提供绝对 DATABASE_PATH、PROJECT_FILE_ROOT、TMPDIR、DOTENV_CONFIG_PATH 和 APP_SECRET，数据/配置必须在 release 外。启动器默认关闭后台处理、项目 AI、GitHub 写入和中台自动沉淀；这不等于全应用不存在其他外部接口，启用能力前逐项确认凭据、网络和授权。

本包携带 Node 与 JS/原生运行依赖，不携带 Linux 内核、glibc 等 OS 库；目标须匹配记录的 Ubuntu 24.04 x86_64 前置项。后续 C 演练仍需覆盖 Nginx 或集团入口、systemd 与挂载保护、运行账号权限、Worker 停止恢复，以及对应部署拓扑的联合备份恢复。

D 需要单独服务器授权。当前工具不创建 /data/fde，不改服务配置、端口、账号或防火墙，不切 current，不重启任何真实服务。未合入可修订任务分支；合入后通过反向 PR 撤回，保留旧包，不自动删除工作树或备份。
