import { useState, useMemo } from 'react';
import { Link } from 'react-router';
import { Lightbulb, Search, TrendingUp, Target, Loader2 } from 'lucide-react';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import PriorityBadge from '@/components/common/PriorityBadge';
import EditableList from '@/components/common/EditableList';
import { OppEditForm } from '@/components/customer/EditForms';
import type { AiOpportunity } from '@/types/customer';
import { customerPath } from '@/lib/customerPath';
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";

export default function Scenarios() {
  const utils = trpc.useUtils();
  const { user, isAdmin } = useAuth();
  const { data: dbScenarios, isLoading } = trpc.aggregate.listAllScenarios.useQuery(undefined, {
    retry: false,
  });
  const { data: customers } = trpc.customer.list.useQuery(undefined, { retry: false });
  const writableCustomers = useMemo(
    () => (customers ?? []).filter(c => isAdmin || c.userId === user?.id),
    [customers, isAdmin, user?.id]
  );

  const createMut = trpc.aggregate.createScenario.useMutation({
    onSuccess: () => utils.aggregate.listAllScenarios.invalidate(),
  });
  const updateMut = trpc.aggregate.updateScenario.useMutation({
    onSuccess: () => utils.aggregate.listAllScenarios.invalidate(),
  });
  const deleteMut = trpc.aggregate.deleteScenario.useMutation({
    onSuccess: () => utils.aggregate.listAllScenarios.invalidate(),
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [showCustomerSelect, setShowCustomerSelect] = useState(false);
  const [pendingAdd, setPendingAdd] = useState<AiOpportunity | null>(null);

  const priorities = ['all', 'P0', 'P1', 'P2'];

  // Map DB data to frontend type
  const scenarios = useMemo(() => {
    if (!dbScenarios) return [];
    return dbScenarios.map(s => ({
      id: s.id,
      scenario: s.scenario,
      type: s.type || 'explicit',
      priority: s.priority || 'P1',
      value: s.value || '',
      difficulty: s.difficulty || '',
      risk: s.risk || '',
      industry: s.industry || '',
      customerId: s.customerSlug || '',
      customerName: s.customerName || '',
      canWrite: s.canWrite,
    }));
  }, [dbScenarios]);

  const filtered = useMemo(() => {
    return scenarios.filter(s => {
      const matchSearch = !searchQuery ||
        s.scenario.toLowerCase().includes(searchQuery.toLowerCase()) ||
        s.customerName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (s.industry || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        s.value.toLowerCase().includes(searchQuery.toLowerCase());
      const matchPriority = priorityFilter === 'all' || s.priority === priorityFilter;
      const matchType = typeFilter === 'all' || s.type === typeFilter;
      return matchSearch && matchPriority && matchType;
    });
  }, [scenarios, searchQuery, priorityFilter, typeFilter]);

  const stats = useMemo(() => {
    const p0Count = scenarios.filter(s => s.priority === 'P0').length;
    const explicitCount = scenarios.filter(s => s.type === 'explicit').length;
    return { p0Count, explicitCount, total: scenarios.length };
  }, [scenarios]);

  const typedFiltered: AiOpportunity[] = filtered.map(s => ({
    scenario: s.scenario,
    type: s.type,
    priority: s.priority,
    value: s.value,
    difficulty: s.difficulty,
    risk: s.risk,
    industry: s.industry,
    customerId: s.customerId,
    customerName: s.customerName,
  }));

  const handleAdd = (item: AiOpportunity) => {
    if (writableCustomers.length === 0) return;
    if (writableCustomers.length === 1) {
      // Only one writable customer, add directly
      createMut.mutate({
        customerId: writableCustomers[0].id,
        scenario: item.scenario,
        type: item.type,
        priority: item.priority,
        value: item.value,
        difficulty: item.difficulty,
        risk: item.risk,
      });
    } else {
      // Multiple writable customers, show selection
      setPendingAdd(item);
      setSelectedCustomerId(writableCustomers[0].id);
      setShowCustomerSelect(true);
    }
  };

  const confirmAdd = () => {
    if (!pendingAdd || !selectedCustomerId) return;
    createMut.mutate({
      customerId: selectedCustomerId,
      scenario: pendingAdd.scenario,
      type: pendingAdd.type,
      priority: pendingAdd.priority,
      value: pendingAdd.value,
      difficulty: pendingAdd.difficulty,
      risk: pendingAdd.risk,
    });
    setShowCustomerSelect(false);
    setPendingAdd(null);
  };

  const handleUpdate = (index: number, item: AiOpportunity) => {
    const target = filtered[index];
    if (!target || !target.id) return;
    updateMut.mutate({
      id: target.id,
      scenario: item.scenario,
      type: item.type,
      priority: item.priority,
      value: item.value,
      difficulty: item.difficulty,
      risk: item.risk,
    });
  };

  const handleDelete = (index: number) => {
    const target = filtered[index];
    if (!target || !target.id) return;
    deleteMut.mutate({ id: target.id });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-8 h-8 text-[#ed1c24] animate-spin" />
        <span className="ml-3 text-sm text-[#71717a]">加载场景数据中...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-2xl font-bold text-[#18181b]"><span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.scenarios} size={20} /></span>场景机会库</h1>
        <p className="text-sm text-[#71717a] mt-1">横向沉淀所有客户的AI场景，共 {stats.total} 个</p>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <div className="w-10 h-10 bg-red-50 rounded-lg flex items-center justify-center">
              <Lightbulb className="w-5 h-5 text-red-600" />
            </div>
            <div>
              <p className="text-xl font-bold text-[#18181b]">{stats.total}</p>
              <p className="text-xs text-[#71717a]">总场景</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <div className="w-10 h-10 bg-red-50 rounded-lg flex items-center justify-center">
              <Target className="w-5 h-5 text-red-600" />
            </div>
            <div>
              <p className="text-xl font-bold text-[#18181b]">{stats.p0Count}</p>
              <p className="text-xs text-[#71717a]">P0场景</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <div className="w-10 h-10 bg-green-50 rounded-lg flex items-center justify-center">
              <TrendingUp className="w-5 h-5 text-green-600" />
            </div>
            <div>
              <p className="text-xl font-bold text-[#18181b]">{stats.explicitCount}</p>
              <p className="text-xs text-[#71717a]">明确需求</p>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#a1a1aa]" />
          <Input
            placeholder="搜索场景名称、行业、价值..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="pl-9 bg-white"
          />
        </div>
        <div className="flex gap-2">
          <select
            value={priorityFilter}
            onChange={e => setPriorityFilter(e.target.value)}
            className="px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm text-[#3f3f46] focus:outline-none focus:ring-2 focus:ring-[#ed1c24]"
          >
            {priorities.map(p => (
              <option key={p} value={p}>{p === 'all' ? '全部优先级' : p}</option>
            ))}
          </select>
          <select
            value={typeFilter}
            onChange={e => setTypeFilter(e.target.value)}
            className="px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm text-[#3f3f46] focus:outline-none focus:ring-2 focus:ring-[#ed1c24]"
          >
            <option value="all">全部类型</option>
            <option value="explicit">明确需求</option>
            <option value="potential">潜在需求</option>
          </select>
        </div>
      </div>

      {/* Customer selection dialog for adding */}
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

      <EditableList<AiOpportunity>
        items={typedFiltered}
        addLabel="添加AI场景"
        emptyText="没有找到匹配的场景"
        onAdd={handleAdd}
        onUpdate={handleUpdate}
        onDelete={handleDelete}
        createEmpty={() => ({ scenario: '', type: 'explicit', priority: 'P1', value: '', difficulty: '', risk: '' })}
        EditForm={OppEditForm}
        readOnly={writableCustomers.length === 0 ? true : (_item, index) => !filtered[index]?.canWrite}
        renderItem={(item) => (
          <div className="flex items-center gap-2 flex-wrap">
            <PriorityBadge priority={item.priority} />
            <span className={`px-2 py-0.5 text-[10px] rounded-full font-medium ${
              item.type === 'explicit' ? 'bg-red-50 text-red-600' : 'bg-purple-50 text-purple-600'
            }`}>
              {item.type === 'explicit' ? '明确需求' : '潜在需求'}
            </span>
            <h3 className="text-sm font-semibold text-[#18181b]">{item.scenario}</h3>
            {item.industry && (
              <span className="text-[10px] text-[#a1a1aa] ml-auto">{item.industry}</span>
            )}
          </div>
        )}
        renderExpand={(item) => {
          const link = customerPath(item.customerName);
          return (
            <div className="space-y-2">
              {item.value && <p className="text-sm text-[#71717a]">{item.value}</p>}
              <div className="flex flex-wrap gap-3 text-xs text-[#71717a]">
                {item.difficulty && (
                  <span className="px-2 py-0.5 bg-zinc-100 rounded">难度: {item.difficulty}</span>
                )}
                {item.risk && (
                  <span className="text-orange-600">风险: {item.risk}</span>
                )}
              </div>
              {link && (
                <Link
                  to={link}
                  className="text-xs text-[#ed1c24] hover:underline"
                >
                  查看客户: {item.customerName}
                </Link>
              )}
            </div>
          );
        }}
      />
    </div>
  );
}
