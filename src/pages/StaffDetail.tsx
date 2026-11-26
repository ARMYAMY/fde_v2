import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { ArrowLeft, Phone, Mail, Calendar, Plus, Trash2, Pencil, X, Check } from 'lucide-react';
import { useStaff, useStaffProjects } from '@/hooks/useStaff';
import { trpc } from '@/providers/trpc';
import { useConfirm } from '@/components/common/AppConfirm';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

const ROLE_OPTIONS = ['FDE主管', '资深FDE', '初级FDE', '实习FDE'];
const STATUS_OPTIONS = ['在岗', '休假', '培训中', '离职'];

export default function StaffDetail() {
  const { staffId } = useParams<{ staffId: string }>();
  const navigate = useNavigate();
  const id = parseInt(staffId || '0');

  const { getById, update, deleteStaff } = useStaff();
  const { assign, remove, update: updateProject } = useStaffProjects(id);
  const confirmDialog = useConfirm();

  const staffQuery = getById(id);
  const staff = staffQuery.data;

  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState<Record<string, string>>({});

  const [showAssign, setShowAssign] = useState(false);
  const [assignForm, setAssignForm] = useState({
    customerId: '', roleInProject: '协助', projectContent: '', startDate: '', endDate: '',
  });

  // Project assignment edit state
  const [editingProject, setEditingProject] = useState<Record<string, unknown> | null>(null);
  const [projectForm, setProjectForm] = useState({
    roleInProject: '协助', projectContent: '', startDate: '', endDate: '', status: '进行中',
  });

  const startEditProject = (p: Record<string, unknown>) => {
    setEditingProject(p);
    setProjectForm({
      roleInProject: (p.roleInProject as string) || '协助',
      projectContent: (p.projectContent as string) || '',
      startDate: (p.startDate as string) || '',
      endDate: (p.endDate as string) || '',
      status: (p.status as string) || '进行中',
    });
  };

  const handleUpdateProject = () => {
    if (!editingProject) return;
    updateProject.mutate({
      id: editingProject.id as number,
      roleInProject: projectForm.roleInProject,
      projectContent: projectForm.projectContent || undefined,
      startDate: projectForm.startDate || undefined,
      endDate: projectForm.endDate || undefined,
      status: projectForm.status,
    }, {
      onSuccess: () => { setEditingProject(null); staffQuery.refetch(); },
    });
  };

  const handleStatusChange = (projectId: number, status: string) => {
    updateProject.mutate({ id: projectId, status }, { onSuccess: () => staffQuery.refetch() });
  };

  // Customer list for dropdown
  const customersQuery = trpc.customer.list.useQuery();
  const customers = customersQuery.data || [];

  const startEdit = () => {
    if (!staff) return;
    setEditForm({
      name: staff.name,
      role: staff.role,
      expertise: Array.isArray(staff.expertise) ? (staff.expertise as string[]).join(', ') : '',
      status: staff.status,
      phone: staff.phone || '',
      email: staff.email || '',
      entryDate: staff.entryDate || '',
      remark: staff.remark || '',
    });
    setEditing(true);
  };

  const handleUpdate = () => {
    update.mutate({
      id,
      name: editForm.name,
      role: editForm.role,
      expertise: editForm.expertise.split(/[,，]/).map(s => s.trim()).filter(Boolean),
      status: editForm.status,
      phone: editForm.phone || undefined,
      email: editForm.email || undefined,
      entryDate: editForm.entryDate || undefined,
      remark: editForm.remark || undefined,
    }, { onSuccess: () => { setEditing(false); staffQuery.refetch(); } });
  };

  const handleDelete = async () => {
    if (!staff) return;
    const confirmed = await confirmDialog({
      title: `删除「${staff.name}」？`,
      description: '员工资料与项目分配记录将一并删除，此操作不可恢复。',
      confirmLabel: '确认删除',
      tone: 'danger',
      icon: Trash2,
    });
    if (confirmed) {
      deleteStaff.mutate({ id }, { onSuccess: () => navigate('/staff') });
    }
  };

  const handleAssign = () => {
    if (!assignForm.customerId) return;
    assign.mutate({
      staffId: id,
      customerId: parseInt(assignForm.customerId),
      roleInProject: assignForm.roleInProject,
      projectContent: assignForm.projectContent || undefined,
      startDate: assignForm.startDate || undefined,
      endDate: assignForm.endDate || undefined,
    }, {
      onSuccess: () => {
        setShowAssign(false);
        setAssignForm({ customerId: '', roleInProject: '协助', projectContent: '', startDate: '', endDate: '' });
        staffQuery.refetch();
      },
    });
  };

  const handleRemoveProject = async (projectId: number) => {
    const confirmed = await confirmDialog({
      title: '移除该项目分配？',
      description: '该员工在本项目中的角色与投入记录会移除，项目本身不受影响。',
      confirmLabel: '确认移除',
      tone: 'danger',
    });
    if (confirmed) {
      remove.mutate({ id: projectId }, { onSuccess: () => staffQuery.refetch() });
    }
  };

  const statusColor = (status: string) => {
    switch (status) {
      case '在岗': return 'bg-green-100 text-green-700';
      case '休假': return 'bg-yellow-100 text-yellow-700';
      case '培训中': return 'bg-red-100 text-red-700';
      case '离职': return 'bg-zinc-100 text-zinc-500';
      default: return 'bg-zinc-100 text-zinc-600';
    }
  };

  if (staffQuery.isLoading) return <div className="text-center py-12 text-[#a1a1aa]">加载中...</div>;
  if (staffQuery.error) {
    return (
      <div className="text-center py-12">
        <p className="text-[#a1a1aa]">人员信息加载失败</p>
        <p className="mt-2 text-sm text-red-600">{staffQuery.error.message}</p>
      </div>
    );
  }
  if (!staff) return <div className="text-center py-12 text-[#a1a1aa]">人员不存在</div>;

  const projects = (staff.projects as Array<Record<string, unknown>>) || [];
  const activeProjects = projects.filter((p: Record<string, unknown>) => p.status === '进行中');
  const completedProjects = projects.filter((p: Record<string, unknown>) => p.status !== '进行中');

  return (
    <div className="max-w-4xl mx-auto">
      {/* Header */}
      <div className="flex items-center gap-3 mb-6">
        <button onClick={() => navigate('/staff')} className="p-2 hover:bg-[#fafafa] rounded-lg transition-colors">
          <ArrowLeft className="w-5 h-5 text-[#71717a]" />
        </button>
        <div className="flex-1" />
        {!editing ? (
          <>
            <button onClick={startEdit} className="flex items-center gap-1 px-3 py-2 text-sm text-[#ed1c24] hover:bg-[#ed1c24]/10 rounded-lg">
              <Pencil className="w-4 h-4" /> 编辑
            </button>
            <button onClick={handleDelete} className="flex items-center gap-1 px-3 py-2 text-sm text-red-500 hover:bg-red-50 rounded-lg">
              <Trash2 className="w-4 h-4" /> 删除
            </button>
          </>
        ) : (
          <>
            <button onClick={() => setEditing(false)} className="flex items-center gap-1 px-3 py-2 text-sm text-[#71717a] hover:bg-[#fafafa] rounded-lg">
              <X className="w-4 h-4" /> 取消
            </button>
            <button onClick={handleUpdate} disabled={update.isPending}
              className="flex items-center gap-1 px-3 py-2 bg-[#ed1c24] text-white text-sm rounded-lg hover:bg-[#d00018] disabled:opacity-50">
              <Check className="w-4 h-4" /> {update.isPending ? '保存中...' : '保存'}
            </button>
          </>
        )}
      </div>

      {update.error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
          保存失败：{update.error.message}
        </div>
      )}

      {/* Profile Card */}
      <Card className="mb-6">
        <CardContent className="p-6">
          <div className="flex items-start gap-4">
            <div className="w-16 h-16 rounded-full bg-[#18181b] text-white flex items-center justify-center text-2xl font-bold shrink-0">
              {staff.name.charAt(0)}
            </div>
            <div className="flex-1">
              {!editing ? (
                <>
                  <div className="flex items-center gap-3 mb-2">
                    <h1 className="text-2xl font-bold text-[#18181b]">{staff.name}</h1>
                    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${statusColor(staff.status)}`}>{staff.status}</span>
                  </div>
                  <p className="text-sm text-[#71717a] mb-3">{staff.role} {staff.entryDate ? `| ${staff.entryDate} 入职` : ''}</p>

                  <div className="flex items-center gap-2 mb-3">
                    <span className="w-3 h-3 rounded-full" style={{ backgroundColor: (staff.workload as { color: string }).color }}></span>
                    <span className="text-sm font-medium" style={{ color: (staff.workload as { color: string }).color }}>
                      {(staff.workload as { label: string }).label}
                    </span>
                    <span className="text-xs text-[#a1a1aa]">（负责 {staff.projectCount} 个项目）</span>
                  </div>

                  {Array.isArray(staff.expertise) && (staff.expertise as string[]).length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mb-3">
                      {(staff.expertise as string[]).map((tag: string, i: number) => (
                        <span key={i} className="px-2 py-0.5 bg-[#fafafa] text-[#71717a] text-xs rounded">{tag}</span>
                      ))}
                    </div>
                  )}

                  <div className="grid sm:grid-cols-3 gap-3 text-sm text-[#71717a]">
                    {staff.phone && <div className="flex items-center gap-1.5"><Phone className="w-4 h-4" />{staff.phone}</div>}
                    {staff.email && <div className="flex items-center gap-1.5"><Mail className="w-4 h-4" />{staff.email}</div>}
                    {staff.entryDate && <div className="flex items-center gap-1.5"><Calendar className="w-4 h-4" />{staff.entryDate}</div>}
                  </div>
                  {staff.remark && <p className="mt-3 text-sm text-[#a1a1aa]">{staff.remark}</p>}
                </>
              ) : (
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs text-[#71717a] mb-1">姓名 *</label>
                    <Input value={editForm.name} onChange={e => setEditForm({ ...editForm, name: e.target.value })} />
                  </div>
                  <div>
                    <label className="block text-xs text-[#71717a] mb-1">岗位职责</label>
                    <select value={editForm.role} onChange={e => setEditForm({ ...editForm, role: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]">
                      {ROLE_OPTIONS.map(r => <option key={r} value={r}>{r}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#71717a] mb-1">在岗状态</label>
                    <select value={editForm.status} onChange={e => setEditForm({ ...editForm, status: e.target.value })}
                      className="w-full px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]">
                      {STATUS_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#71717a] mb-1">擅长业务</label>
                    <Input value={editForm.expertise} onChange={e => setEditForm({ ...editForm, expertise: e.target.value })} placeholder="逗号分隔" />
                  </div>
                  <div>
                    <label className="block text-xs text-[#71717a] mb-1">手机号</label>
                    <Input value={editForm.phone} onChange={e => setEditForm({ ...editForm, phone: e.target.value })} />
                  </div>
                  <div>
                    <label className="block text-xs text-[#71717a] mb-1">邮箱</label>
                    <Input value={editForm.email} onChange={e => setEditForm({ ...editForm, email: e.target.value })} />
                  </div>
                  <div>
                    <label className="block text-xs text-[#71717a] mb-1">入职日期</label>
                    <Input type="date" value={editForm.entryDate} onChange={e => setEditForm({ ...editForm, entryDate: e.target.value })} />
                  </div>
                  <div>
                    <label className="block text-xs text-[#71717a] mb-1">备注</label>
                    <Input value={editForm.remark} onChange={e => setEditForm({ ...editForm, remark: e.target.value })} />
                  </div>
                </div>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Projects Section */}
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-[#18181b]">负责项目 ({projects.length})</h2>
        <button onClick={() => setShowAssign(!showAssign)}
          className="flex items-center gap-1 px-3 py-2 bg-[#ed1c24] text-white text-sm rounded-lg hover:bg-[#d00018]">
          <Plus className="w-4 h-4" /> 分配项目
        </button>
      </div>

      {/* Assign Form */}
      {showAssign && (
        <Card className="mb-4 border-[#ed1c24]/30">
          <CardContent className="p-4 space-y-3">
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#71717a] mb-1">选择客户 *</label>
                <select value={assignForm.customerId} onChange={e => setAssignForm({ ...assignForm, customerId: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]">
                  <option value="">请选择客户</option>
                  {customers.map((c: Record<string, unknown>) => (
                    <option key={c.id as number} value={c.id as number}>{c.name as string}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#71717a] mb-1">项目角色</label>
                <select value={assignForm.roleInProject} onChange={e => setAssignForm({ ...assignForm, roleInProject: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]">
                  <option value="主负责">主负责</option>
                  <option value="协助">协助</option>
                  <option value="顾问">顾问</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#71717a] mb-1">开始日期</label>
                <Input type="date" value={assignForm.startDate} onChange={e => setAssignForm({ ...assignForm, startDate: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs text-[#71717a] mb-1">结束日期 (选填)</label>
                <Input type="date" value={assignForm.endDate} onChange={e => setAssignForm({ ...assignForm, endDate: e.target.value })} />
              </div>
            </div>
            <div>
              <label className="block text-xs text-[#71717a] mb-1">项目内容</label>
              <textarea value={assignForm.projectContent}
                onChange={e => setAssignForm({ ...assignForm, projectContent: e.target.value })}
                placeholder="负责智能客服模块落地，协调技术与业务对接..."
                rows={3}
                className="w-full px-3 py-2 border border-[#e4e4e7] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]/20 resize-none" />
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowAssign(false)} className="px-4 py-2 text-sm text-[#71717a] hover:bg-[#fafafa] rounded-lg">取消</button>
              <button onClick={handleAssign} disabled={!assignForm.customerId || assign.isPending}
                className="px-4 py-2 bg-[#ed1c24] text-white text-sm rounded-lg hover:bg-[#d00018] disabled:opacity-50">
                {assign.isPending ? '分配中...' : '确认分配'}
              </button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Project Edit Form */}
      {editingProject && (
        <Card className="mb-4 border-[#ed1c24]/30">
          <CardContent className="p-4 space-y-3">
            <p className="text-sm font-medium text-[#18181b]">
              编辑项目分配 — {editingProject.customerName as string || '未知客户'}
            </p>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#71717a] mb-1">项目角色</label>
                <select value={projectForm.roleInProject} onChange={e => setProjectForm({ ...projectForm, roleInProject: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]">
                  <option value="主负责">主负责</option>
                  <option value="协助">协助</option>
                  <option value="顾问">顾问</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#71717a] mb-1">状态</label>
                <select value={projectForm.status} onChange={e => setProjectForm({ ...projectForm, status: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-[#e4e4e7] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]">
                  <option value="进行中">进行中</option>
                  <option value="已完成">已完成</option>
                  <option value="已转出">已转出</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#71717a] mb-1">开始日期</label>
                <Input type="date" value={projectForm.startDate} onChange={e => setProjectForm({ ...projectForm, startDate: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs text-[#71717a] mb-1">结束日期 (选填)</label>
                <Input type="date" value={projectForm.endDate} onChange={e => setProjectForm({ ...projectForm, endDate: e.target.value })} />
              </div>
            </div>
            <div>
              <label className="block text-xs text-[#71717a] mb-1">项目内容</label>
              <textarea value={projectForm.projectContent}
                onChange={e => setProjectForm({ ...projectForm, projectContent: e.target.value })}
                rows={3}
                className="w-full px-3 py-2 border border-[#e4e4e7] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]/20 resize-none" />
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setEditingProject(null)} className="px-4 py-2 text-sm text-[#71717a] hover:bg-[#fafafa] rounded-lg">取消</button>
              <button onClick={handleUpdateProject} disabled={updateProject.isPending}
                className="px-4 py-2 bg-[#ed1c24] text-white text-sm rounded-lg hover:bg-[#d00018] disabled:opacity-50">
                {updateProject.isPending ? '保存中...' : '保存修改'}
              </button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Active Projects */}
      {activeProjects.length > 0 && (
        <div className="space-y-3 mb-4">
          {activeProjects.map((p: Record<string, unknown>) => (
            <ProjectCard
              key={p.id as number}
              project={p}
              onRemove={() => handleRemoveProject(p.id as number)}
              onEdit={() => startEditProject(p)}
              onStatusChange={(status) => handleStatusChange(p.id as number, status)}
              statusChanging={updateProject.isPending}
            />
          ))}
        </div>
      )}

      {/* Completed Projects */}
      {completedProjects.length > 0 && (
        <div>
          <h3 className="text-sm font-medium text-[#a1a1aa] mb-3">已完成 / 已转出 ({completedProjects.length})</h3>
          <div className="space-y-3 opacity-60">
            {completedProjects.map((p: Record<string, unknown>) => (
              <ProjectCard
                key={p.id as number}
                project={p}
                onRemove={() => handleRemoveProject(p.id as number)}
                onEdit={() => startEditProject(p)}
                onStatusChange={(status) => handleStatusChange(p.id as number, status)}
                statusChanging={updateProject.isPending}
              />
            ))}
          </div>
        </div>
      )}

      {projects.length === 0 && (
        <div className="text-center py-8 text-[#a1a1aa]">
          <p>暂无项目分配</p>
          <button onClick={() => setShowAssign(true)} className="mt-2 text-[#ed1c24] text-sm hover:underline">分配第一个项目</button>
        </div>
      )}
    </div>
  );
}

// ── Project Card ──────────────────────────────────────

function ProjectCard({
  project,
  onRemove,
  onEdit,
  onStatusChange,
  statusChanging,
}: {
  project: Record<string, unknown>;
  onRemove: () => void;
  onEdit: () => void;
  onStatusChange: (status: string) => void;
  statusChanging: boolean;
}) {
  const isActive = project.status === '进行中';
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-start justify-between">
          <div className="flex-1">
            <div className="flex items-center gap-2 mb-1 flex-wrap">
              <span className="text-sm font-semibold text-[#18181b]">{project.customerName as string || '未知客户'}</span>
              <span className="px-2 py-0.5 bg-[#fafafa] text-[#71717a] text-[10px] rounded">{project.roleInProject as string}</span>
              <span className={`px-2 py-0.5 text-[10px] rounded ${isActive ? 'bg-green-100 text-green-700' : 'bg-zinc-100 text-zinc-500'}`}>
                {project.status as string}
              </span>
            </div>
            {Boolean(project.projectContent) && (
              <p className="text-sm text-[#71717a] mb-2">{project.projectContent as string}</p>
            )}
            <div className="text-xs text-[#a1a1aa]">
              {project.startDate as string} {project.endDate ? `~ ${project.endDate as string}` : '~ 未结束'}
            </div>
            {/* Quick status actions */}
            <div className="flex items-center gap-2 mt-2">
              {isActive ? (
                <>
                  <button
                    onClick={() => onStatusChange('已完成')}
                    disabled={statusChanging}
                    className="px-2 py-1 text-xs text-green-700 bg-green-50 hover:bg-green-100 rounded transition-colors disabled:opacity-50"
                  >
                    标记完成
                  </button>
                  <button
                    onClick={() => onStatusChange('已转出')}
                    disabled={statusChanging}
                    className="px-2 py-1 text-xs text-[#71717a] bg-[#fafafa] hover:bg-[#ebebe4] rounded transition-colors disabled:opacity-50"
                  >
                    标记转出
                  </button>
                </>
              ) : (
                <button
                  onClick={() => onStatusChange('进行中')}
                  disabled={statusChanging}
                  className="px-2 py-1 text-xs text-[#ed1c24] bg-red-50 hover:bg-red-100 rounded transition-colors disabled:opacity-50"
                >
                  重新激活
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1 ml-2">
            <button onClick={onEdit} title="编辑分配" className="text-[#d4d4d8] hover:text-[#ed1c24] transition-colors">
              <Pencil className="w-4 h-4" />
            </button>
            <button onClick={onRemove} title="移除分配" className="text-[#d4d4d8] hover:text-red-500 transition-colors">
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
