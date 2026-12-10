import { useId } from 'react';
import { trpc } from '@/providers/trpc';
import { Input } from '@/components/ui/input';

interface CustomerIdentity {
  customerGroupId: number | null;
  customerName: string;
  customerIndustry: string;
}

const industries = [
  "农林牧渔业",
  "采矿业",
  "制造业",
  "电力、热力、燃气及水生产和供应业",
  "建筑业",
  "批发和零售业",
  "交通运输、仓储和邮政业",
  "住宿和餐饮业",
  "信息传输、软件和信息技术服务业",
  "金融业",
  "房地产业",
  "租赁和商务服务业",
  "科学研究和技术服务业",
  "水利、环境和公共设施管理业",
  "居民服务、修理和其他服务业",
  "教育",
  "卫生和社会工作",
  "文化、体育和娱乐业",
  "公共管理、社会保障和社会组织",
  "国际组织"
];
const selectClass = 'h-9 w-full rounded-md border border-[#e4e4e7] bg-white px-3 text-sm text-[#18181b] shadow-xs focus:outline-none focus:ring-2 focus:ring-[#ed1c24]';

/** 仅在用户选择时带入客户资料；目录刷新不会覆盖本次手改或恢复的草稿。 */
export function CustomerIdentityFields({ value, disabled, onChange }: {
  value: CustomerIdentity;
  disabled: boolean;
  onChange: (value: Partial<CustomerIdentity>) => void;
}) {
  const id = useId();
  const directory = trpc.customerGroup.directory.useQuery(undefined, { retry: false });
  const groups = directory.data ?? [];

  return <>
    <div>
      <label htmlFor={`${id}-customer`} className="block text-sm font-medium text-[#3f3f46] mb-1.5">
        客户名称 <span className="text-red-500">*</span>
      </label>
      <select
        id={`${id}-customer`}
        disabled={disabled}
        value={value.customerGroupId == null ? '__new__' : String(value.customerGroupId)}
        onChange={event => {
          if (event.target.value === '__new__') {
            onChange({ customerGroupId: null, customerName: '', customerIndustry: '' });
          } else {
            const group = groups.find(group => group.id === Number(event.target.value));
            if (group) onChange({ customerGroupId: group.id, customerName: group.name, customerIndustry: group.industry ?? '' });
          }
        }}
        className={selectClass}
      >
        <option value="__new__">＋ 新建客户…</option>
        {value.customerGroupId != null && !groups.some(group => group.id === value.customerGroupId) && <option value={value.customerGroupId} disabled>
          {value.customerName || `客户 ${value.customerGroupId}`}（已选客户）
        </option>}
        {groups.map(group => <option key={group.id} value={group.id}>
          {group.name}{group.visits.length > 0 ? `（已有 ${group.visits.length} 次拜访）` : ''}
        </option>)}
      </select>
      {directory.isLoading && <p role="status" className="text-xs text-zinc-500 mt-1">正在加载已有客户…</p>}
      {directory.isError && <p role="alert" className="text-xs text-red-600 mt-1">
        当前无法加载已有客户。
        <button type="button" disabled={disabled || directory.isFetching} onClick={() => void directory.refetch()} className="ml-2 underline">重新加载</button>
      </p>}
      {value.customerGroupId == null && <Input
        className="mt-2"
        aria-label="新客户名称"
        disabled={disabled}
        value={value.customerName}
        onChange={event => onChange({ customerName: event.target.value })}
        placeholder="输入新客户名称，例如：演示制造企业"
      />}
      {value.customerGroupId == null && value.customerName.trim() && groups.some(
        group => group.name.trim().toLowerCase().replace(/[\s\u3000]+/g, '') === value.customerName.trim().toLowerCase().replace(/[\s\u3000]+/g, '')
      ) && <p className="text-xs text-orange-600 mt-1">提示：已有同名客户分组，建议直接从下拉框选择，避免重复建组</p>}
    </div>
    <div>
      <label htmlFor={`${id}-industry`} className="block text-sm font-medium text-[#3f3f46] mb-1.5">
        客户行业 <span className="text-[#a1a1aa]">(生成知识包时必填)</span>
      </label>
      <select
        id={`${id}-industry`}
        disabled={disabled}
        value={value.customerIndustry}
        onChange={event => onChange({ customerIndustry: event.target.value })}
        className={selectClass}
      >
        <option value="">请选择客户行业</option>
        {value.customerIndustry && !industries.includes(value.customerIndustry) && <option value={value.customerIndustry}>{value.customerIndustry}</option>}
        {industries.map(industry => <option key={industry} value={industry}>{industry}</option>)}
      </select>
      {!value.customerIndustry && <p className="text-xs text-red-500 mt-1">请选择客户行业</p>}
    </div>
  </>;
}
