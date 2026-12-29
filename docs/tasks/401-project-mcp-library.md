# 项目资料库只读 MCP（#401）

工作台 5 负责 [#401](https://github.com/ARMYAMY/fde_v2/issues/401)，父单为 #398。起点为 `a80889903e7d8de18713039b816d8d5cc0ccd717`，已快进到 #403 合入点 `f583cb0f72b6d3081a34174d073db5e06b59903c`。本单只增加项目侧工具，未向公共注册表发布。

## 接入与调用

[项目统一导出](../../api/application/project/projectMcpTools.ts)从 [libraryQueries.ts](../../api/application/project/mcp/libraryQueries.ts) 引入 `projectMcpLibraryTools: readonly McpTool[]` 。佳琪按[接入约定](../mcp-access.md)更新项目工具白名单。调用只接受公共认证传入的 SessionUser，要求 `project:read` 和项目空间开关。工具名与[严格输入](../../contracts/projectMcpLibrary.ts)如下。

| 工具 | 参数 | 结果 |
| --- | --- | --- |
| list_project_files | projectId，可选 search、format、stage、limit、cursor | 按资料 ID 降序，默认 20、最多 50 条。展示名按字面部分匹配，格式为无点小写扩展名。用 nextCursor 原样续查，空值表示结束。counts.total 和 counts.stages 统计筛选前全部有效资料。 |
| get_project_file | projectId、sourceDocumentId | 同列表的业务标识、展示名、原件格式、字节数、阶段、上传人、上传时间，另含项目名及 readMode。metadata_only 表示仅有资料信息权限，unsupported 表示当前无可用正文。 |
| read_project_file | 同详情，可选 offset、limit、version、locatorOffset | 从 0 开始，默认 4000、最多 16000 个 UTF-16 单元。成功返回 status=ok、text、mode、version、start、end、done、nextOffset 和定位。 |

同名资料用两项 ID 区分，#402 下载也使用这两项。历史文字、链接等有效来源和工作台一样纳入统计，缺少原始格式或字节数时保留空值。不会抓取链接。下载、票据、传输、校验落盘归 #402。读取版本只用于分段一致性，不授予下载权限。

## 实际格式范围

| 原始格式 | 浏览器现有预览 | MCP 正文 |
| --- | --- | --- |
| MD、TXT | 文本预览有截断上限 | 从服务端完整性校验过的原件读 UTF-8 或带 BOM 的 UTF-16LE/BE，保留换行 |
| PDF、PNG、JPG、JPEG、WEBP | PDF 或图片 | 只读已保存的解析文本或已获确认的 OCR 结果 |
| DOCX、PPTX、XLS、XLSX | 下载 | 只读已保存的解析文本与定位 |
| MP3 | 音频播放 | 无现成语音转写 |
| DOC、PPT、HTML、ZIP | 下载 | 无现成正文解析，不执行、不解压 |

16 种都能查元数据。以上是基线的解析能力，单份资料能否读还取决于权限和有效结果。历史纯文本可读服务端已保存正文。只有最新提取版本与来源校验值相符、状态 ready 且无需复核或已 confirmed、正文非空时才使用。定位仅投影页、段、幻灯片、表格区域、图片块等公开字段。每次最多 50 条，locatorsTruncated 为真时保持同一 offset、limit 和 version，传入 locatorOffset=nextLocatorOffset 续取本段剩余定位，不重复返回正文。没有偏移的旧定位仅首段返回，绝不推算。done 表示本次正文已读完，解析结果可能没有覆盖整份原件。

## 数据与权限

[只读仓储](../../db/repositories/project/projectMcpLibrary.ts) 在同步 SQLite 快照里复核当前账号、projectScope、有效成员及来源归属。保持工作台 canReadRaw 口径，项目只读授权不能解锁正文。非成员不返回原始文件名。列表复用 libraryCounts、libraryStage 和 libraryDisplayName，按需翻查有限批次，详情不返回正文。回收、归档、永久删除和跨项目统一拒绝。

[应用入口](../../api/application/project/mcp/libraryQueries.ts) 在事务外复用[原件用例](../../api/application/project/libraryDownload.ts)，每段校验整份文本原件，文件 I/O 后复核账号、权限、来源修订和原件身份。响应按段限制，原件校验的磁盘开销仍按整份文件计算。既有公共审计记录工具、令牌记录编号、用户和结果，不附查询词、正文、令牌或内部路径。文件名、定位和文本一律按非可信业务数据处理。

[版本处理](../../api/core/project/libraryText.ts) 绑定账号、项目、资料、来源修订、读取方式、内容及解析定位。[分段规则](../../domain/project/projectMcpLibrary.ts) 使用左闭右开区间，边界不拆代理对，limit=1 遇到代理对会取完整两单元。只用上次返回的 nextOffset 与 version 续读。version_changed 时丢弃旧片段从头读取，invalid_offset 时核对断点，unavailable 表示原件缺失、校验或解码失败，unsupported 表示无可用正文。上述结果均无正文。无权限或对象不可见走公共拒绝，不根据返回值推测资料是否存在。

## 验收和回退

[隔离集成测试](../../tests/integration/projectMcpLibrary.test.ts) 对照[预期清单](../../tests/support/projectMcpQueries.ts)检查正式注册表中的 12 项项目查询，走真实合成 PAT、注册器、RPC、SQLite 和临时原件。[单元测试](../../tests/unit/projectMcpLibrary.test.ts) 覆盖中文、代理对、定位白名单及异常编码。结果以 PR 记录的提交与隔离 CI 为准。正式注册后按接入文档复验两账号、撤权、文件回收恢复、分段和 #402 文件身份衔接。

本次无业务写入、迁移或公共入口改动。回退时按接入顺序先移除后续注册和聚合引用，再反向提交本单，原件、解析结果及审计记录保留。后续权限政策变化与新增来源需在整合时按工作台重新比对。
