# 报价软删除（回收站）— 2026-11-17 lane: quote-delete-pi

## 语义

- **软删除**：只写 `quotes.deleted_at` / `deleted_by` / `deleted_from_status`，报价行、修订版本、事件与审计全部保留，不做物理删除。
- **可删状态**：只有「草稿 / 测算中」可删。系统里没有独立的 `calculating` 状态，草稿就是测算中阶段；`QUOTE_DELETABLE_STATUSES` 定义在 `contracts/quote.ts`，之后要放开其它状态只改这一处（前端隐藏按钮与服务端校验共用同一份定义）。
- **不可删状态**：`pending_approval` 及之后的 `sent / accepted / rejected / expired / archived` 一律拒绝，返回 `BAD_REQUEST` + 中文 message，提示改用归档。
- **恢复**：清空三个删除列，状态还原为 `deleted_from_status`（原状态），列表回显。

## 数据与迁移

- `db/quote-delete-schema.ts`
  - `migrateQuoteDeleteSchema(db)`：迁移前先 `wal_checkpoint(TRUNCATE)` 再把主库文件复制成 `<db>.pre-20261117_quote_soft_delete_v1.bak`，然后 `ALTER TABLE quotes ADD COLUMN ...` + `idx_quotes_deleted`，最后写 `schema_migrations`。
  - `rollbackQuoteDeleteSchema(db)`：删索引 → `DROP COLUMN` → 清迁移标记，报价数据一条不丢。
  - 回滚命令（用目标库路径）：`DATABASE_PATH=<db> pnpm exec tsx db/rollback-quote-delete.ts`（仓库内其它 `db/*` 脚本同样用 tsx）。若环境没有 tsx，可先 `pnpm exec esbuild db/rollback-quote-delete.ts --bundle --platform=node --format=esm --outfile=dist/rollback-quote-delete.js "--external:better-sqlite3"` 再 `DATABASE_PATH=<db> node dist/rollback-quote-delete.js`。
  - 迁移前建议额外做一份在线备份：`SOURCE_DATABASE_PATH=<db> BACKUP_DATABASE_PATH=<backup> node dist/backup-sqlite.js`。
- 迁移是懒执行的：`quoteService.ensureWriteSchema()`、客户维度列表和报价经验列表都会先调一次，旧库缺列不会直接报错。

## 查询口径

- `quote.list`：默认 `deleted_at IS NULL`，`total`、`totalPages` 与回收站数量同口径；`status="deleted"` 反转成回收站视图（只返回已删除）。
- `quote.get`：已删除报价返回 `NOT_FOUND` + 中文提示（提示去「已删除」恢复）。
- `quote.listByCustomer`（客户维度）与报价经验检索（`quoteMemory.search`）默认排除已删除报价。
- 写入路径（`revise` / `changeStatus` / `updateMeta` / `updatePresentation` / `recordExport` / `duplicate`）遇到已删除报价统一 `PRECONDITION_FAILED`，必须先恢复。

## 合并到 feat/quote-list-ui 时的注意事项

该分支在 `listQuotes` 里新增了首页统计条聚合（`summary`：全部/草稿/待审批/红线/累计含税金额/平均毛利），**这段聚合必须补上删除过滤**，否则回收站里的报价会继续计入首页统计：

```ts
  const [summaryRow] = await db
    .select({ /* 与 feat/quote-list-ui 一致 */ })
    .from(quotes)
    .leftJoin(quoteRevisions, and(eq(quoteRevisions.quoteId, quotes.id), eq(quoteRevisions.revisionNo, quotes.currentRevisionNo)))
    // ↓ 合并时新增这一行：统计与列表同一口径
    .where(isNull(quotes.deletedAt));
```

同理，前端统计条不要直接复用回收站视图下的 `summary`，应在「全部状态」下展示。

## 接口

| 接口 | 说明 |
| --- | --- |
| `quote.delete({ quoteId, note? })` | 软删除；仅草稿（测算中）+ 负责人/管理员；写 `quote_events(type=deleted)` 与 `audit_logs(action=quote.deleted)` |
| `quote.restore({ quoteId })` | 恢复；还原原状态；写 `quote_events(type=restored)` 与 `audit_logs(action=quote.restored)` |
| `quote.deletedCount()` | 「已删除」徽标数量，与列表同口径 |

## 前端

- 报价列表行操作：`快速预览` + `删除`（仅 `canDeleteQuoteStatus(status)` 为真时渲染，危险动作仅红色 hover）；二次确认弹窗含报价名称与「可从已删除恢复」说明。
- 状态筛选新增 `已删除（N）`，该视图下每行只提供 `恢复`，且不做行跳转（详情已 404）。
- 服务端拒绝时：弹窗内 `role="alert"` 展示中文原因；列表级错误用同样的行内提示条。
