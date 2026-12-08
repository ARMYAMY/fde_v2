import { useId, useState, type FormEvent, type ReactElement } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { customerMasterPath } from '@/lib/customerPath';
import { trpc } from '@/providers/trpc';

type Master = { id: number; name: string; industry: string | null; focusStageId: number | null };

export default function CustomerMasterDialog({ trigger, master }: { trigger: ReactElement; master?: Master }) {
  const [open, setOpen] = useState(false);
  const [duplicateId, setDuplicateId] = useState<number | null>(null);
  const [fieldError, setFieldError] = useState<{ field: 'name' | 'industry'; message: string } | null>(null);
  const id = useId();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const utils = trpc.useUtils();
  const stageList = trpc.stage.list.useQuery(undefined, { enabled: open });
  const create = trpc.customerGroup.createMaster.useMutation();
  const update = trpc.customerGroup.updateMaster.useMutation();
  const pending = create.isPending || update.isPending;
  const requestError = create.error ?? update.error;
  const title = master ? '编辑客户资料' : '新建客户';

  function setDialogOpen(next: boolean) {
    if (!next && pending) return;
    setOpen(next);
    setDuplicateId(null);
    setFieldError(null);
    create.reset();
    update.reset();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    const industry = String(data.get('industry') ?? '').trim();
    const stage = data.get('focusStageId');
    const issue = !name ? { field: 'name' as const, message: '请输入客户名称' }
      : master?.industry && !industry ? { field: 'industry' as const, message: '客户已有行业，请填写正确的行业后再保存' }
      : null;
    if (issue) {
      setFieldError(issue);
      form.querySelector<HTMLInputElement>(`[name="${issue.field}"]`)?.focus();
      return;
    }
    setFieldError(null);
    setDuplicateId(null);
    const fields = { name, industry, focusStageId: stage == null ? undefined : stage === '' ? null : Number(stage) };
    try {
      if (master) {
        await update.mutateAsync({ groupId: master.id, ...fields });
        if (searchParams.get('groupId') !== String(master.id)) {
          navigate(customerMasterPath(master.id), { replace: true });
        }
      } else {
        const result = await create.mutateAsync(fields);
        if (result.existed) {
          setDuplicateId(result.id);
          return;
        }
        navigate(customerMasterPath(result.id));
      }
      await Promise.all([
        utils.customerGroup.directory.invalidate(),
        utils.customerGroup.getMaster.invalidate(),
        utils.customerGroup.list.invalidate(),
        utils.project.list.invalidate(),
      ]);
      setOpen(false);
    } catch {
      // Mutation errors remain visible in the dialog and the form keeps the input.
    }
  }

  return (
    <Dialog open={open} onOpenChange={setDialogOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>客户名称必填，行业可稍后补充。</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} aria-label={title} className="space-y-4">
          <fieldset disabled={pending} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor={`${id}-name`} className="text-sm font-medium">客户名称</label>
              <Input id={`${id}-name`} name="name" required maxLength={200} defaultValue={master?.name}
                aria-invalid={fieldError?.field === 'name' || duplicateId !== null}
                aria-describedby={fieldError?.field === 'name' ? `${id}-error` : duplicateId !== null ? `${id}-duplicate` : undefined}
                onChange={() => { setFieldError(null); setDuplicateId(null); }} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor={`${id}-industry`} className="text-sm font-medium">所属行业</label>
              <Input id={`${id}-industry`} name="industry" maxLength={100} defaultValue={master?.industry ?? ''}
                aria-invalid={fieldError?.field === 'industry'}
                aria-describedby={fieldError?.field === 'industry' ? `${id}-error` : undefined}
                onChange={() => setFieldError(null)} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor={`${id}-stage`} className="text-sm font-medium">当前重点方向阶段</label>
              {stageList.data ? (
                <select id={`${id}-stage`} name="focusStageId" defaultValue={master?.focusStageId ?? ''}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
                  <option value="">未设置阶段</option>
                  {stageList.data.map(stage => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
                </select>
              ) : <p id={`${id}-stage`} role="status" className="text-sm text-zinc-500">
                {stageList.isError ? '暂时无法加载阶段，仍可保存其他资料。' : '正在加载阶段…'}
              </p>}
            </div>
          </fieldset>
          {duplicateId !== null && (
            <p id={`${id}-duplicate`} role="alert" className="text-sm text-red-600">
              已存在同名客户，请使用已有客户。
              <Link to={customerMasterPath(duplicateId)} onClick={() => setDialogOpen(false)} className="ml-2 underline">打开已有客户</Link>
            </p>
          )}
          {fieldError && <p id={`${id}-error`} role="alert" className="text-sm text-red-600">{fieldError.message}</p>}
          {requestError && <p role="alert" className="text-sm text-red-600">{requestError.message}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={() => setDialogOpen(false)}>取消</Button>
            <Button type="submit" disabled={pending}>{pending ? '保存中…' : '保存客户'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
