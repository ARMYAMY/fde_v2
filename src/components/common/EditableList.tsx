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
}: EditableListProps<T>) {
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const confirmDialog = useConfirm();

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

  return (
    <div className={cn('space-y-3', className)}>
      {/* Header */}
      <div className="flex items-center justify-between">
        {title && <span className="text-xs text-[#6b7280]">{title}</span>}
        {!isEditing && (
          <button
            onClick={() => { setIsAdding(true); setEditingIndex(null); setExpandedIndex(null); }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#3b82f6] text-white text-xs rounded-lg hover:bg-[#2563eb] transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            {addLabel}
          </button>
        )}
      </div>

      {/* Add Form */}
      {isAdding && (
        <div className="p-4 bg-blue-50/50 rounded-xl border border-blue-200">
          <EditForm item={null} onSave={handleSave} onCancel={handleCancel} />
        </div>
      )}

      {/* Edit Form (inline) */}
      {editingIndex !== null && !isAdding && (
        <div className="p-4 bg-blue-50/50 rounded-xl border border-blue-200">
          <EditForm item={items[editingIndex]} onSave={handleSave} onCancel={handleCancel} />
        </div>
      )}

      {/* Items */}
      {items.length === 0 && !isAdding ? (
        <div className="text-center py-8 text-[#9ca3af] text-sm">{emptyText}</div>
      ) : (
        <div className="space-y-2">
          {items.map((item, index) => {
            const isExpanded = expandedIndex === index;
            const isItemEditing = editingIndex === index;

            // When editing this item, show the form above (already rendered), skip the card
            if (isItemEditing) return null;

            return (
              <div
                key={index}
                className="rounded-xl border border-[#e5e5e0] bg-white hover:border-[#3b82f6]/30 hover:shadow-sm transition-all"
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
                          className="p-1.5 rounded-md hover:bg-black/5 text-[#9ca3af] transition-colors"
                          title={isExpanded ? '收起' : '展开'}
                        >
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                      )}
                      <button
                        onClick={() => { setEditingIndex(index); setIsAdding(false); setExpandedIndex(null); }}
                        className="p-1.5 rounded-md hover:bg-black/5 text-[#3b82f6] transition-colors"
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
                    </div>
                  </div>

                  {/* Expanded detail — only shows EXTRA fields, not the summary again */}
                  {isExpanded && renderExpand && (
                    <div className="mt-3 pt-3 border-t border-[#f0f0ec]">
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
      <label className="block text-xs font-medium text-[#374151]">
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
      className="w-full px-3 py-2 text-sm rounded-lg border border-[#e5e5e0] bg-white focus:outline-none focus:ring-2 focus:ring-[#3b82f6] focus:border-transparent"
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
      className="w-full px-3 py-2 text-sm rounded-lg border border-[#e5e5e0] bg-white focus:outline-none focus:ring-2 focus:ring-[#3b82f6] focus:border-transparent resize-vertical"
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
      className="w-full px-3 py-2 text-sm rounded-lg border border-[#e5e5e0] bg-white focus:outline-none focus:ring-2 focus:ring-[#3b82f6] focus:border-transparent"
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
        className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#3b82f6] text-white text-xs rounded-lg hover:bg-[#2563eb] transition-colors"
      >
        {saveLabel}
      </button>
      <button
        onClick={onCancel}
        className="inline-flex items-center gap-1.5 px-4 py-2 border border-[#e5e5e0] text-[#6b7280] text-xs rounded-lg hover:bg-[#f5f5f0] transition-colors"
      >
        取消
      </button>
    </div>
  );
}
