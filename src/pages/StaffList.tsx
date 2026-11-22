import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Users, Plus, Search, Phone, Mail, Calendar } from 'lucide-react';
import { useStaff } from '@/hooks/useStaff';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";

const ROLE_OPTIONS = ['全部岗位', 'FDE主管', '资深FDE', '初级FDE', '实习FDE'];
const STATUS_OPTIONS = ['全部状态', '在岗', '休假', '培训中', '离职'];

export default function StaffList() {
  const navigate = useNavigate();
  const [roleFilter, setRoleFilter] = useState('全部岗位');
  const [statusFilter, setStatusFilter] = useState('全部状态');
  const [search, setSearch] = useState('');
  const [showAdd, setShowAdd] = useState(false);

  const filters = {
    role: roleFilter === '全部岗位' ? undefined : roleFilter,
    status: statusFilter === '全部状态' ? undefined : statusFilter,
    search: search.trim() || undefined,
  };

  const { list, create } = useStaff(filters);
  const staffList = list.data || [];

  // Add form state
  const [form, setForm] = useState({
    name: '', role: '初级FDE', expertise: '', status: '在岗',
    phone: '', email: '', entryDate: '', remark: '',
  });

  const handleAdd = () => {
    if (!form.name.trim()) return;
    create.mutate({
      name: form.name.trim(),
      role: form.role,
      expertise: form.expertise.split(/[,，]/).map(s => s.trim()).filter(Boolean),
      status: form.status,
      phone: form.phone || undefined,
      email: form.email || undefined,
      entryDate: form.entryDate || undefined,
      remark: form.remark || undefined,
    }, {
      onSuccess: () => {
        setShowAdd(false);
        setForm({ name: '', role: '初级FDE', expertise: '', status: '在岗', phone: '', email: '', entryDate: '', remark: '' });
      },
    });
  };

  const statusColor = (status: string) => {
    switch (status) {
      case '在岗': return 'bg-green-100 text-green-700';
      case '休假': return 'bg-yellow-100 text-yellow-700';
      case '培训中': return 'bg-blue-100 text-blue-700';
      case '离职': return 'bg-gray-100 text-gray-500';
      default: return 'bg-gray-100 text-gray-600';
    }
  };

  return (
    <div className="max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-bold text-[#1a2332]"><span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.staff} size={20} /></span>FDE 人员资源库</h1>
          <p className="text-sm text-[#6b7280] mt-1">共 {staffList.length} 人</p>
        </div>
        <button
          onClick={() => setShowAdd(!showAdd)}
          className="flex items-center gap-2 px-4 py-2 bg-[#1a2332] text-white rounded-lg text-sm hover:bg-[#2a3342] transition-colors"
        >
          <Plus className="w-4 h-4" />
          新增人员
        </button>
      </div>

      {/* Add Form */}
      {showAdd && (
        <Card className="mb-6 border-[#3b82f6]/30">
          <CardContent className="p-5">
            <h3 className="text-sm font-semibold text-[#1a2332] mb-4">新增FDE人员</h3>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs text-[#6b7280] mb-1">姓名 *</label>
                <Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="姓名" />
              </div>
              <div>
                <label className="block text-xs text-[#6b7280] mb-1">岗位职责</label>
                <select value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-[#e5e5e0] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#3b82f6]">
                  {ROLE_OPTIONS.filter(r => r !== '全部岗位').map(r => <option key={r} value={r}>{r}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#6b7280] mb-1">在岗状态</label>
                <select value={form.status} onChange={e => setForm({ ...form, status: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-[#e5e5e0] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#3b82f6]">
                  {STATUS_OPTIONS.filter(s => s !== '全部状态').map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#6b7280] mb-1">擅长业务</label>
                <Input value={form.expertise} onChange={e => setForm({ ...form, expertise: e.target.value })} placeholder="用逗号分隔" />
              </div>
              <div>
                <label className="block text-xs text-[#6b7280] mb-1">手机号</label>
                <Input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} placeholder="手机号" />
              </div>
              <div>
                <label className="block text-xs text-[#6b7280] mb-1">邮箱</label>
                <Input value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="邮箱" />
              </div>
              <div>
                <label className="block text-xs text-[#6b7280] mb-1">入职日期</label>
                <Input type="date" value={form.entryDate} onChange={e => setForm({ ...form, entryDate: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs text-[#6b7280] mb-1">备注</label>
                <Input value={form.remark} onChange={e => setForm({ ...form, remark: e.target.value })} placeholder="备注" />
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setShowAdd(false)} className="px-4 py-2 text-sm text-[#6b7280] hover:bg-[#f5f5f0] rounded-lg">取消</button>
              <button onClick={handleAdd} disabled={!form.name.trim() || create.isPending}
                className="px-4 py-2 bg-[#3b82f6] text-white text-sm rounded-lg hover:bg-[#2563eb] disabled:opacity-50">
                {create.isPending ? '保存中...' : '保存'}
              </button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 mb-6">
        <select value={roleFilter} onChange={e => setRoleFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-[#e5e5e0] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#3b82f6]">
          {ROLE_OPTIONS.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-[#e5e5e0] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#3b82f6]">
          {STATUS_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9ca3af]" />
          <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索姓名或擅长业务..." className="pl-9" />
        </div>
      </div>

      {/* Staff Grid */}
      {list.isLoading ? (
        <div className="text-center py-12 text-[#9ca3af]">加载中...</div>
      ) : staffList.length === 0 ? (
        <div className="text-center py-12 text-[#9ca3af]">
          <Users className="w-12 h-12 mx-auto mb-3" />
          <p>暂无人员数据</p>
          <button onClick={() => setShowAdd(true)} className="mt-3 text-[#3b82f6] text-sm hover:underline">添加第一位FDE</button>
        </div>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {staffList.map((s: Record<string, unknown>) => (
            <Card key={s.id as number} className="cursor-pointer hover:shadow-md transition-shadow" onClick={() => navigate(`/staff/${s.id}`)}>
              <CardContent className="p-5">
                <div className="flex items-start justify-between mb-3">
                  <div className="w-12 h-12 rounded-full bg-[#1a2332] text-white flex items-center justify-center text-lg font-bold">
                    {(s.name as string).charAt(0)}
                  </div>
                  <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${statusColor(s.status as string)}`}>
                    {s.status as string}
                  </span>
                </div>
                <h3 className="text-lg font-semibold text-[#1a2332] mb-1">{s.name as string}</h3>
                <p className="text-sm text-[#6b7280] mb-3">{s.role as string}</p>

                {/* Workload */}
                <div className="flex items-center gap-2 mb-3">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: (s.workload as { color: string }).color }}></span>
                  <span className="text-sm font-medium" style={{ color: (s.workload as { color: string }).color }}>
                    {(s.workload as { label: string }).label}
                  </span>
                  <span className="text-xs text-[#9ca3af]">({s.projectCount as number} 个项目)</span>
                </div>

                {/* Expertise tags */}
                {Array.isArray(s.expertise) && (s.expertise as string[]).length > 0 && (
                  <div className="flex flex-wrap gap-1 mb-3">
                    {(s.expertise as string[]).slice(0, 3).map((tag: string, i: number) => (
                      <span key={i} className="px-2 py-0.5 bg-[#f5f5f0] text-[#6b7280] text-[10px] rounded">{tag}</span>
                    ))}
                    {(s.expertise as string[]).length > 3 && (
                      <span className="px-2 py-0.5 bg-[#f5f5f0] text-[#9ca3af] text-[10px] rounded">+{(s.expertise as string[]).length - 3}</span>
                    )}
                  </div>
                )}

                {/* Contact */}
                <div className="space-y-1 text-xs text-[#9ca3af]">
                  {Boolean(s.phone) && <div className="flex items-center gap-1"><Phone className="w-3 h-3" />{String(s.phone)}</div>}
                  {Boolean(s.email) && <div className="flex items-center gap-1"><Mail className="w-3 h-3" />{String(s.email)}</div>}
                  {Boolean(s.entryDate) && <div className="flex items-center gap-1"><Calendar className="w-3 h-3" />{String(s.entryDate)} 入职</div>}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
