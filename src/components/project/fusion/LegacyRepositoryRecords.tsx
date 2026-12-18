import { containsRepositorySecret, repositoryAddress } from "../../../../domain/project/libraryRepositories";
import type { RepositoryRecord } from "./LibraryData";

export function LegacyRepositoryRecords({records}: {records: RepositoryRecord[]}) {
  const active = records.filter(r => !r.deletedAt && !r.purged);
  if (!active.length) return null;
  return (
    <details>
      <summary>此浏览器保留的仓库信息（{active.length}）</summary>
      <p>仅在本机可见。需要共享时，请核对后添加仓库。</p>
      {active.map(row => {
        const address = repositoryAddress(row.url);
        const safe = [row.name, row.description, row.maintainer, row.branch, row.url]
          .every(field => typeof field === "string" && !containsRepositorySecret(field));
        if (!safe || !address) return <p key={row.id}>旧记录含无效地址或敏感信息，已隐藏。</p>;
        return <p key={row.id}>{row.name} · {address} · {row.branch} · {row.maintainer || "未指定"} · {row.description}</p>;
      })}
    </details>
  );
}
