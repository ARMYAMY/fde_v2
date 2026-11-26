import { useState, useMemo } from 'react';
import { Link } from 'react-router';
import { HelpCircle, Search, AlertTriangle } from 'lucide-react';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { Input } from '@/components/ui/input';
import EditableList from '@/components/common/EditableList';
import { FaqEditForm } from '@/components/customer/EditForms';
import CopyButton from '@/components/common/CopyButton';
import RiskBadge from '@/components/common/RiskBadge';
import type { FaqItem } from '@/types/customer';
import { customerPath } from '@/lib/customerPath';
import { normalizeRiskLevel } from '@/lib/riskLevel';
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";

export default function FaqCenter() {
  const utils = trpc.useUtils();
  const { user, isAdmin } = useAuth();
  const apiRisk = (value: unknown): 'low' | 'medium' | 'high' => {
    const normalized = normalizeRiskLevel(value);
    return normalized === 'unknown' ? 'low' : normalized;
  };
  const { data: dbFaqs, isLoading } = trpc.aggregate.listAllFaqItems.useQuery(undefined, {
    retry: false,
  });
  const { data: customers } = trpc.customer.list.useQuery(undefined, { retry: false });
  const writableCustomers = useMemo(
    () => (customers ?? []).filter(c => isAdmin || c.userId === user?.id),
    [customers, isAdmin, user?.id]
  );

  const createMut = trpc.aggregate.createFaqItem.useMutation({
    onSuccess: () => utils.aggregate.listAllFaqItems.invalidate(),
  });
  const updateMut = trpc.aggregate.updateFaqItem.useMutation({
    onSuccess: () => utils.aggregate.listAllFaqItems.invalidate(),
  });
  const deleteMut = trpc.aggregate.deleteFaqItem.useMutation({
    onSuccess: () => utils.aggregate.listAllFaqItems.invalidate(),
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [riskFilter, setRiskFilter] = useState('all');
  const [customerFilter, setCustomerFilter] = useState('all');
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [showCustomerSelect, setShowCustomerSelect] = useState(false);
  const [pendingAdd, setPendingAdd] = useState<FaqItem | null>(null);

  const faqs = useMemo(() => {
    if (!dbFaqs) return [];
    return dbFaqs.map(f => ({
      id: String(f.id),
      question: String(f.question ?? ''),
      answer: String(f.answer ?? ''),
      risk: normalizeRiskLevel(f.risk),
      needs_internal_confirmation: !!f.needsInternalConfirmation,
      customerId: String(f.customerSlug ?? ''),
      customerName: String(f.customerName ?? ''),
      canWrite: f.canWrite,
    }));
  }, [dbFaqs]);

  const customers_list = useMemo(() => {
    const set = new Set(faqs.map(f => f.customerName));
    return ['all', ...Array.from(set)];
  }, [faqs]);

  const filtered = useMemo(() => {
    return faqs.filter(f => {
      const matchSearch = !searchQuery ||
        f.question.toLowerCase().includes(searchQuery.toLowerCase()) ||
        f.answer.toLowerCase().includes(searchQuery.toLowerCase()) ||
        f.customerName.toLowerCase().includes(searchQuery.toLowerCase());
      const matchRisk = riskFilter === 'all' || f.risk === normalizeRiskLevel(riskFilter);
      const matchCustomer = customerFilter === 'all' || f.customerName === customerFilter;
      return matchSearch && matchRisk && matchCustomer;
    });
  }, [faqs, searchQuery, riskFilter, customerFilter]);

  const highRiskCount = faqs.filter(f => normalizeRiskLevel(f.risk) === 'high').length;

  const handleAdd = (item: FaqItem) => {
    if (writableCustomers.length === 0) return;
    if (writableCustomers.length === 1) {
      createMut.mutate({
        customerId: writableCustomers[0].id,
        question: item.question,
        answer: item.answer,
        risk: apiRisk(item.risk),
        needsInternalConfirmation: item.needs_internal_confirmation,
      });
    } else {
      setPendingAdd(item);
      setSelectedCustomerId(writableCustomers[0].id);
      setShowCustomerSelect(true);
    }
  };

  const confirmAdd = () => {
    if (!pendingAdd || !selectedCustomerId) return;
    createMut.mutate({
      customerId: selectedCustomerId,
      question: pendingAdd.question,
      answer: pendingAdd.answer,
      risk: apiRisk(pendingAdd.risk),
      needsInternalConfirmation: pendingAdd.needs_internal_confirmation,
    });
    setShowCustomerSelect(false);
    setPendingAdd(null);
  };

  const handleUpdate = (index: number, item: FaqItem) => {
    const target = filtered[index];
    if (!target || !target.id) return;
    updateMut.mutate({
      id: Number(target.id),
      question: item.question,
      answer: item.answer,
      risk: apiRisk(item.risk),
      needsInternalConfirmation: item.needs_internal_confirmation,
    });
  };

  const handleDelete = (index: number) => {
    const target = filtered[index];
    if (!target || !target.id) return;
    deleteMut.mutate({ id: Number(target.id) });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <span className="text-sm text-[#71717a]">加载FAQ数据中...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-bold text-[#18181b]"><span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.faq} size={20} /></span>FAQ中心</h1>
          <p className="text-sm text-[#71717a] mt-1">帮助FDE快速回答客户问题，支持编辑和新增</p>
        </div>
        {highRiskCount > 0 && (
          <div className="flex items-center gap-2 px-3 py-2 bg-red-50 rounded-lg border border-red-100">
            <span className="text-red-600"><GameIcon svg={presetIconSvg.highRisk} size={16} /></span>
            <span className="text-xs text-red-700">{highRiskCount}个高风险FAQ需特别注意</span>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#a1a1aa]" />
          <Input
            placeholder="搜索问题或回答..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="pl-9 bg-white"
          />
        </div>
        <div className="flex gap-2">
          <select
            value={customerFilter}
            onChange={e => setCustomerFilter(e.target.value)}
            className="px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm text-[#3f3f46] focus:outline-none focus:ring-2 focus:ring-[#ed1c24]"
          >
            {customers_list.map(c => (
              <option key={c} value={c}>{c === 'all' ? '全部客户' : c}</option>
            ))}
          </select>
          <select
            value={riskFilter}
            onChange={e => setRiskFilter(e.target.value)}
            className="px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm text-[#3f3f46] focus:outline-none focus:ring-2 focus:ring-[#ed1c24]"
          >
            <option value="all">全部风险</option>
            <option value="high">高风险</option>
            <option value="medium">中风险</option>
            <option value="low">低风险</option>
          </select>
        </div>
      </div>

      {/* Customer selection dialog */}
      {showCustomerSelect && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl p-6 w-96 shadow-xl">
            <h3 className="text-lg font-semibold text-[#18181b] mb-3">选择要添加到的客户</h3>
            <select
              value={selectedCustomerId || ''}
              onChange={e => setSelectedCustomerId(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm text-[#3f3f46] mb-4 focus:outline-none focus:ring-2 focus:ring-[#ed1c24]"
            >
              {writableCustomers.map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => { setShowCustomerSelect(false); setPendingAdd(null); }}
                className="px-4 py-2 rounded-lg border border-[#e4e4e7] text-sm text-[#71717a] hover:bg-zinc-50"
              >
                取消
              </button>
              <button
                onClick={confirmAdd}
                className="px-4 py-2 rounded-lg bg-[#ed1c24] text-white text-sm hover:bg-red-600"
              >
                确认
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Editable FAQ List */}
      <EditableList<FaqItem>
        items={filtered}
        resetKey={`${searchQuery}|${riskFilter}|${customerFilter}`}
        addLabel="添加FAQ"
        emptyText="没有找到匹配的FAQ"
        onAdd={handleAdd}
        onUpdate={handleUpdate}
        onDelete={handleDelete}
        createEmpty={() => ({ question: '', answer: '', risk: 'low' })}
        EditForm={FaqEditForm}
        readOnly={writableCustomers.length === 0 ? true : (_item, index) => !filtered[index]?.canWrite}
        renderItem={(item) => {
          const link = customerPath(item.customerName);
          return (
            <div>
              <div className="flex items-start justify-between gap-2">
                <h4 className="text-sm font-medium text-[#18181b] flex items-center gap-2">
                  <HelpCircle className="w-4 h-4 text-[#ed1c24] flex-shrink-0" />
                  <span className="line-clamp-2">{item.question}</span>
                </h4>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  {item.needs_internal_confirmation && (
                    <span className="px-2 py-0.5 bg-red-50 text-red-600 text-[10px] rounded-full font-medium">需内部确认</span>
                  )}
                  <RiskBadge level={item.risk} />
                </div>
              </div>
              {link && (
                <div className="flex items-center gap-2 mt-1.5">
                  <Link
                    to={link}
                    className="text-[10px] text-[#ed1c24] hover:underline"
                  >
                    {item.customerName}
                  </Link>
                </div>
              )}
            </div>
          );
        }}
        renderExpand={(item) => (
          <div className="space-y-2">
            <div className="flex items-start gap-2">
              <div className={`p-3 rounded-lg border flex-1 ${
                item.risk === 'high'
                  ? 'bg-green-50 border-green-100'
                  : 'bg-[#fafafa] border-[#f4f4f5]'
              }`}>
                <p className="text-sm text-[#3f3f46] leading-relaxed">{item.answer}</p>
              </div>
              <CopyButton text={`Q: ${item.question}\nA: ${item.answer}`} />
            </div>
            {item.risk === 'high' && (
              <div className="p-2 bg-red-50 rounded border border-red-100">
                <p className="text-xs text-red-600 flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" />
                  回答前请确认产品/法务/安全口径，避免过度承诺
                </p>
              </div>
            )}
          </div>
        )}
      />
    </div>
  );
}
