import { useState } from 'react';
import { useNavigate } from 'react-router';
import { getQueryKey } from '@trpc/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { UserRoundCheck } from 'lucide-react';
import { useNotify } from '@/components/common/AppNotifications';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { trpc, type RouterOutputs } from '@/providers/trpc';

type Master = NonNullable<RouterOutputs['customerGroup']['getMaster']>;

export default function CustomerOwnerDialog({ master }: { master: Master }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const notify = useNotify();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const utils = trpc.useUtils();
  const people = trpc.actionItem.listAssignableUsers.useQuery(undefined, { enabled: open, retry: false });
  const transfer = trpc.customerGroup.transferOwner.useMutation();
  const options = (people.data ?? []).filter(person => person.id !== master.ownerUserId);
  const target = options.find(person => String(person.id) === selected);
  const label = master.ownerUserId === null ? '指定负责人' : '移交负责人';

  function changeOpen(next: boolean) {
    if (transfer.isPending) return;
    setOpen(next);
    setSelected('');
    transfer.reset();
  }

  async function submit() {
    if (transfer.isPending || !target) return;
    const result = await transfer.mutateAsync({
      groupId: master.id, expectedOwnerUserId: master.ownerUserId, ownerUserId: target.id,
    }).catch((error: unknown) => {
      notify.error('未能确认负责人变更', error instanceof Error ? error.message : '请刷新后核对');
      return null;
    });
    if (!result) {
      // The response may have been lost after the write. Fetch current rights before retrying.
      void utils.customerGroup.getMaster.invalidate();
      void utils.customerGroup.directory.invalidate();
      void people.refetch();
      return;
    }
    setOpen(false);
    notify.success('客户负责人已更新', target.displayName || target.username);
    if (!result.canStillManage) {
      // Drop both ID and legacy name lookups before returning to the directory.
      cache.removeQueries({ queryKey: getQueryKey(trpc.customerGroup) });
      cache.removeQueries({ queryKey: getQueryKey(trpc.customer) });
      navigate('/customers', { replace: true });
    } else {
      void utils.customerGroup.getMaster.invalidate();
    }
    void utils.customerGroup.directory.invalidate();
    void utils.customerGroup.list.invalidate();
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline"><UserRoundCheck className="size-4" />{label}</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription className="break-all">
            {master.name} · 当前负责人 {master.initialFollowerName || '未指定'}。变更后，原负责人将失去主档负责人权限，关联项目负责人保持不变。
          </DialogDescription>
        </DialogHeader>
        {people.isLoading ? <p role="status">正在加载成员…</p> : people.isError ? (
          <div role="alert">成员加载失败 <Button variant="outline" size="sm" onClick={() => void people.refetch()}>重试</Button></div>
        ) : !options.length ? <p role="status">暂无其他可接收的成员</p> : (
          <label className="min-w-0 space-y-2 text-sm">新负责人
            <select className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              disabled={transfer.isPending} value={selected} onChange={event => {
                setSelected(event.target.value);
                transfer.reset();
              }}>
              <option value="">请选择成员</option>
              {options.map(person => <option key={person.id} value={person.id}>
                {person.displayName && person.displayName !== person.username
                  ? person.displayName + '（' + person.username + '）' : person.username}
              </option>)}
            </select>
          </label>
        )}
        {transfer.error && <p role="alert" className="text-sm text-red-600">{transfer.error.message}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => changeOpen(false)} disabled={transfer.isPending}>取消</Button>
          <Button disabled={!target || people.isError || transfer.isPending} onClick={() => void submit()}>
            {transfer.isPending ? '正在保存…' : master.ownerUserId === null ? '确认指定' : '确认移交'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
