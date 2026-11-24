import { useState, type ComponentType } from 'react';
import { Plus, Pencil, Trash2, ChevronDown, ChevronUp } from 'lucide-react';
import { useConfirm } from '@/components/common/AppConfirm';
import { cn } from '@/lib/utils';

interface EditableListProps<T> {
  items: T[];
  renderItem: (item: T, index: number) => React.ReactNode;
  renderExpand?: (item: T, index: number) => React.ReactNode;
  EditForm: ComponentType<{ item: T | null; onSave: (item: T) => void; onCancel: () => void }>;
  onAdd: (item: T) => void;
  onUpdate: (index: number, item: T) => void;
  onDelete: (index: number) => void;
  createEmpty: () => T;
  title?: string;
  addLabel?: string;
  emptyText?: string;
  className?: string;
  /** 列表因筛选/搜索换序时传入新的值，清空按下标记录的编辑/展开态，避免错位 */
  resetKey?: string | number;
  /** 只读：隐藏新增/编辑/删除控件（仍可展开查看详情）。传函数时按条目判定。 */
  readOnly?: boolean | ((item: T, index: number) => boolean);
}

export default function EditableList<T>({
  items,
  renderItem,
  renderExpand,
  EditForm,
  onAdd,
  onUpdate,
  onDelete,
  createEmpty: _createEmpty,
  title,
  addLabel = '添加',
  emptyText = '暂无数据，点击添加',
  className,
  resetKey,
  readOnly = false,
}: EditableListProps<T>) {
  // 记录下标时带上当时的筛选标识；resetKey 变化后旧下标自动失效，避免筛选换序错位。
  const [editing, setEditing] = useState<{ key?: string | number; index: number } | null>(null);
  const [expanded, setExpanded] = useState<{ key?: string | number; index: number } | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const confirmDialog = useConfirm();
  const editingIndex = editing && editing.key === resetKey ? editing.index : null;
  const expandedIndex = expanded && expanded.key === resetKey ? expanded.index : null;
  const setEditingIndex = (index: number | null) =>
    setEditing(index === null ? null : { key: resetKey, index });
  const setExpandedIndex = (index: number | null) =>
    setExpanded(index === null ? null : { key: resetKey, index });

  const handleSave = (item: T) => {
    if (isAdding) {
      onAdd(item);
      setIsAdding(false);
    } else if (editingIndex !== null) {
      onUpdate(editingIndex, item);
      setEditingIndex(null);
    }
  };

  const handleCancel = () => {
    setIsAdding(false);
    setEditingIndex(null);
  };

  const isEditing = isAdding || editingIndex !== null;
  const listReadOnly = readOnly === true;
  const displayEmptyText = listReadOnly ? emptyText.replace('，点击添加', '') : emptyText;

  return (
    <div className={cn('space-y-3', className)}>
      {/* Header */}
      <div className="flex items-center justify-between">
        {title && <span className="text-xs text-[#71717a]">{title}</span>}
        {!isEditing && !listReadOnly && (
          <button
            onClick={() => { setIsAdding(true); setEditingIndex(null); setExpandedIndex(null); }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#ed1c24] text-white text-xs rounded-lg hover:bg-[#d00018] transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            {addLabel}
          </button>
        )}
      </div>

      {/* Add Form */}
      {isAdding && (
        <div className="p-4 bg-red-50/50 rounded-xl border border-red-200">
          <EditForm item={null} onSave={handleSave} onCancel={handleCancel} />
        </div>
      )}

      {/* Edit Form (inline) */}
      {editingIndex !== null && !isAdding && (
        <div className="p-4 bg-red-50/50 rounded-xl border border-red-200">
          <EditForm item={items[editingIndex]} onSave={handleSave} onCancel={handleCancel} />
        </div>
      )}

      {/* Items */}
      {items.length === 0 && !isAdding ? (
        <div className="text-center py-8 text-[#a1a1aa] text-sm">{displayEmptyText}</div>
      ) : (
        <div className="space-y-2">
          {items.map((item, index) => {
            const isExpanded = expandedIndex === index;
            const isItemEditing = editingIndex === index;
            const itemReadOnly = typeof readOnly === 'function' ? readOnly(item, index) : listReadOnly;

            // When editing this item, show the form above (already rendered), skip the card
            if (isItemEditing) return null;

            return (
              <div
                key={index}
                className="rounded-xl border border-[#e4e4e7] bg-white hover:border-[#ed1c24]/30 hover:shadow-sm transition-all"
              >
                <div className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      {renderItem(item, index)}
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      {renderExpand && (
                        <button
                          onClick={() => setExpandedIndex(isExpanded ? null : index)}
                          className="p-1.5 rounded-md hover:bg-black/5 text-[#a1a1aa] transition-colors"
                          title={isExpanded ? '收起' : '展开'}
                        >
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                      )}
                      {!itemReadOnly && (
                        <>
                          <button
                            onClick={() => { setEditingIndex(index); setIsAdding(false); setExpandedIndex(null); }}
                            className="p-1.5 rounded-md hover:bg-black/5 text-[#ed1c24] transition-colors"
                            title="编辑"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => {
                              void confirmDialog({
                                title: '删除这一项？',
                                description: '删除后需要重新添加才能恢复。',
                                confirmLabel: '确认删除',
                                tone: 'danger',
                                icon: Trash2,
                              }).then(confirmed => {
                                if (confirmed) onDelete(index);
                              });
                            }}
                            className="p-1.5 rounded-md hover:bg-red-50 text-[#ef4444] transition-colors"
                            title="删除"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Expanded detail — only shows EXTRA fields, not the summary again */}
                  {isExpanded && renderExpand && (
                    <div className="mt-3 pt-3 border-t border-[#f4f4f5]">
                      {renderExpand(item, index)}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Form Input Components ─────────────────────────────────

interface FormFieldProps {
  label: string;
  children: React.ReactNode;
  required?: boolean;
}

export function FormField({ label, children, required }: FormFieldProps) {
  return (
    <div className="space-y-1">
      <label className="block text-xs font-medium text-[#3f3f46]">
        {label}
        {required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      {children}
    </div>
  );
}

export function FormInput({
  value,
  onChange,
  placeholder,
  type = 'text',
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
}) {
  return (
    <input
      type={type}
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full px-3 py-2 text-sm rounded-lg border border-[#e4e4e7] bg-white focus:outline-none focus:ring-2 focus:ring-[#ed1c24] focus:border-transparent"
    />
  );
}

export function FormTextarea({
  value,
  onChange,
  placeholder,
  rows = 3,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
}) {
  return (
    <textarea
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      rows={rows}
      className="w-full px-3 py-2 text-sm rounded-lg border border-[#e4e4e7] bg-white focus:outline-none focus:ring-2 focus:ring-[#ed1c24] focus:border-transparent resize-vertical"
    />
  );
}

export function FormSelect({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      className="w-full px-3 py-2 text-sm rounded-lg border border-[#e4e4e7] bg-white focus:outline-none focus:ring-2 focus:ring-[#ed1c24] focus:border-transparent"
    >
      {options.map(opt => (
        <option key={opt.value} value={opt.value}>{opt.label}</option>
      ))}
    </select>
  );
}

export function FormActions({ onSave, onCancel, saveLabel = '保存' }: { onSave: () => void; onCancel: () => void; saveLabel?: string }) {
  return (
    <div className="flex gap-2 pt-2">
      <button
        onClick={onSave}
        className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#ed1c24] text-white text-xs rounded-lg hover:bg-[#d00018] transition-colors"
      >
        {saveLabel}
      </button>
      <button
        onClick={onCancel}
        className="inline-flex items-center gap-1.5 px-4 py-2 border border-[#e4e4e7] text-[#71717a] text-xs rounded-lg hover:bg-[#fafafa] transition-colors"
      >
        取消
      </button>
    </div>
  );
}
