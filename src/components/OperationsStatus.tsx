import { trpc } from '@/providers/trpc';

const labels: Record<string, string> = {
  ok: '正常', 'not-configured': '尚未配置', unavailable: '无法读取',
  overdue: '超过 26 小时未成功备份', insufficient: '磁盘余量不足', expiring: '证书不足 48 小时或已过期',
};
export function OperationsStatus() {
  const health = trpc.workspaceOps.health.useQuery(undefined, { retry: false, refetchInterval: 60_000 });
  return <section className="rounded-lg border p-4 bg-white space-y-2" aria-label="运行保障">
    <h2 className="font-medium">运行保障</h2>
    {health.isLoading && <p>正在读取运行状态…</p>}
    {health.error && <p role="alert">运行状态读取失败，请稍后重试。</p>}
    {health.data && <>
      <p>本机备份：{labels[health.data.backup.state] || '状态未知'}
        {health.data.backup.lastSuccess && `（最近成功：${new Date(health.data.backup.lastSuccess).toLocaleString()}）`}</p>
      {health.data.backup.incompleteCount > 0 && <p role="alert">有 {health.data.backup.incompleteCount} 次未完成备份需要检查。</p>}
      <p>磁盘：{labels[health.data.disk.state] || '状态未知'}
        {health.data.disk.availableBytes !== undefined && `（剩余 ${(health.data.disk.availableBytes / 1024 ** 3).toFixed(1)} GiB）`}</p>
      <p>HTTPS 证书：{labels[health.data.certificate.state] || '状态未知'}
        {health.data.certificate.expiresAt && `（到期：${new Date(health.data.certificate.expiresAt).toLocaleString()}）`}</p>
    </>}
  </section>;
}
