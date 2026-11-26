import { useState, useMemo } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, Search } from 'lucide-react';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { Input } from '@/components/ui/input';
import EditableList from '@/components/common/EditableList';
import { TalkEditForm } from '@/components/customer/EditForms';
import CopyButton from '@/components/common/CopyButton';
import type { TalkTrack } from '@/types/customer';
import { customerPath } from '@/lib/customerPath';
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";

const TYPE_LABELS: Record<string, string> = {
  value_guidance: '价值引导',
  tech_explanation: '技术解释',
  risk_clarification: '风险澄清',
  objection_handling: '异议处理',
  next_step: '推进下一步',
};

export default function TalkTracks() {
  const utils = trpc.useUtils();
  const { user, isAdmin } = useAuth();
  const { data: dbTracks, isLoading } = trpc.aggregate.listAllTalkTracks.useQuery(undefined, {
    retry: false,
  });
  const { data: customers } = trpc.customer.list.useQuery(undefined, { retry: false });
  const writableCustomers = useMemo(
    () => (customers ?? []).filter(c => isAdmin || c.userId === user?.id),
    [customers, isAdmin, user?.id]
  );

  const createMut = trpc.aggregate.createTalkTrack.useMutation({
    onSuccess: () => utils.aggregate.listAllTalkTracks.invalidate(),
  });
  const updateMut = trpc.aggregate.updateTalkTrack.useMutation({
    onSuccess: () => utils.aggregate.listAllTalkTracks.invalidate(),
  });
  const deleteMut = trpc.aggregate.deleteTalkTrack.useMutation({
    onSuccess: () => utils.aggregate.listAllTalkTracks.invalidate(),
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [customerFilter, setCustomerFilter] = useState('all');
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [showCustomerSelect, setShowCustomerSelect] = useState(false);
  const [pendingAdd, setPendingAdd] = useState<TalkTrack | null>(null);

  const tracks = useMemo(() => {
    if (!dbTracks) return [];
    return dbTracks.map(t => ({
      id: String(t.id),
      scene: t.scene || '',
      script: t.script,
      type: t.type || '',
      intent: t.intent || '',
      risk: t.risk || '',
      customerId: t.customerSlug || '',
      customerName: t.customerName || '',
      canWrite: t.canWrite,
    }));
  }, [dbTracks]);

  const customers_list = useMemo(() => {
    const set = new Set(tracks.map(t => t.customerName));
    return ['all', ...Array.from(set)];
  }, [tracks]);

  const filtered = useMemo(() => {
    return tracks.filter(t => {
      const matchSearch = !searchQuery ||
        t.script.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (t.scene || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        t.customerName.toLowerCase().includes(searchQuery.toLowerCase());
      const matchCustomer = customerFilter === 'all' || t.customerName === customerFilter;
      return matchSearch && matchCustomer;
    });
  }, [tracks, searchQuery, customerFilter]);

  const handleAdd = (item: TalkTrack) => {
    if (writableCustomers.length === 0) return;
    if (writableCustomers.length === 1) {
      createMut.mutate({
        customerId: writableCustomers[0].id,
        scene: item.scene,
        script: item.script,
        type: item.type,
        intent: item.intent,
        risk: item.risk,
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
      scene: pendingAdd.scene,
      script: pendingAdd.script,
      type: pendingAdd.type,
      intent: pendingAdd.intent,
      risk: pendingAdd.risk,
    });
    setShowCustomerSelect(false);
    setPendingAdd(null);
  };

  const handleUpdate = (index: number, item: TalkTrack) => {
    const target = filtered[index];
    if (!target || !target.id) return;
    updateMut.mutate({
      id: Number(target.id),
      scene: item.scene,
      script: item.script,
      type: item.type,
      intent: item.intent,
      risk: item.risk,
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
        <span className="text-sm text-[#71717a]">加载话术数据中...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-2xl font-bold text-[#18181b]"><span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.talkTracks} size={20} /></span>话术库</h1>
        <p className="text-sm text-[#71717a] mt-1">跨客户复用销售/FDE话术，支持按场景和类型筛选</p>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#a1a1aa]" />
          <Input
            placeholder="搜索话术内容、场景..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="pl-9 bg-white"
          />
        </div>
        <select
          value={customerFilter}
          onChange={e => setCustomerFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm text-[#3f3f46] focus:outline-none focus:ring-2 focus:ring-[#ed1c24]"
        >
          {customers_list.map(c => (
            <option key={c} value={c}>{c === 'all' ? '全部客户' : c}</option>
          ))}
        </select>
      </div>

      {/* Stats */}
      <div className="flex flex-wrap gap-2">
        {Object.entries(TYPE_LABELS).map(([key, label]) => {
          const count = tracks.filter(t => t.type === key).length;
          return (
            <span key={key} className="px-3 py-1.5 bg-white border border-[#e4e4e7] rounded-lg text-xs text-[#71717a]">
              {label}: <span className="font-semibold text-[#18181b]">{count}</span>
            </span>
          );
        })}
        <span className="px-3 py-1.5 bg-white border border-[#e4e4e7] rounded-lg text-xs text-[#71717a]">
          未分类: <span className="font-semibold text-[#18181b]">{tracks.filter(t => !t.type).length}</span>
        </span>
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

      {/* Editable Talk Track List */}
      <EditableList<TalkTrack>
        items={filtered}
        addLabel="添加话术"
        emptyText="没有找到匹配的话术"
        onAdd={handleAdd}
        onUpdate={handleUpdate}
        onDelete={handleDelete}
        createEmpty={() => ({ scene: '', script: '', type: 'value_guidance' })}
        EditForm={TalkEditForm}
        readOnly={writableCustomers.length === 0 ? true : (_item, index) => !filtered[index]?.canWrite}
        renderItem={(item) => {
          const link = customerPath(item.customerName);
          return (
            <div>
              <div className="flex items-center gap-2 flex-wrap mb-1.5">
                {item.type && TYPE_LABELS[item.type] ? (
                  <span className={`px-2 py-0.5 text-[10px] rounded-full font-medium ${
                    item.type === 'value_guidance' ? 'bg-red-50 text-red-600' :
                    item.type === 'tech_explanation' ? 'bg-purple-50 text-purple-600' :
                    item.type === 'risk_clarification' ? 'bg-orange-50 text-orange-600' :
                    item.type === 'objection_handling' ? 'bg-red-50 text-red-600' :
                    'bg-green-50 text-green-600'
                  }`}>
                    {TYPE_LABELS[item.type]}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 bg-zinc-100 text-zinc-400 text-[10px] rounded-full">未分类</span>
                )}
                {item.scene && (
                  <span className="text-xs font-medium text-[#3f3f46] bg-amber-50 px-2 py-0.5 rounded">{item.scene}</span>
                )}
                {link && (
                  <Link
                    to={link}
                    className="text-[10px] text-[#ed1c24] hover:underline ml-auto"
                  >
                    {item.customerName}
                  </Link>
                )}
              </div>
              <p className="text-sm text-[#3f3f46] leading-relaxed line-clamp-2">{item.script}</p>
            </div>
          );
        }}
        renderExpand={(item) => (
          <div className="space-y-2">
            <div className="flex items-start gap-2">
              <CopyButton text={item.script} />
            </div>
            {item.intent && <p className="text-xs text-[#71717a]">意图: {item.intent}</p>}
            {item.risk && (
              <p className="flex items-start gap-1 text-xs text-orange-600">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span><span className="font-medium">注意：</span>{item.risk}</span>
              </p>
            )}
          </div>
        )}
      />
    </div>
  );
}
