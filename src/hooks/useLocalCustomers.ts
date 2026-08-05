import { useState, useMemo } from 'react';
import { getAllCustomers, getCustomerById } from '@/lib/customers';
import type { CustomerEditableData } from '@/lib/editableStore';

export interface LocalCustomer {
  id: number;
  slug: string;
  name: string;
  industry: string | null;
  summary: string | null;
  data: CustomerEditableData;
  source: string;
}

function toLocalCustomers(): LocalCustomer[] {
  return getAllCustomers().map((c, idx) => {
    const data = c.data as CustomerEditableData;
    return {
      id: idx + 1,
      slug: c.id,
      name: c.display_name,
      industry: c.industry || '未知行业',
      summary: data.customer_summary || '',
      data,
      source: c.source_file === '用户上传' ? 'upload' : 'builtin',
    };
  });
}

export function useLocalCustomers() {
  const [refreshKey, setRefreshKey] = useState(0);

  const customers = useMemo(() => {
    // refreshKey ensures we re-read when localStorage changes
    void refreshKey;
    return toLocalCustomers();
  }, [refreshKey]);

  const refresh = () => setRefreshKey(k => k + 1);

  return { customers, refresh };
}

export function useLocalCustomer(slug: string) {
  const [refreshKey, setRefreshKey] = useState(0);

  const customer = useMemo(() => {
    void refreshKey;
    const local = getCustomerById(slug);
    if (!local) return null;
    const data = local.data as CustomerEditableData;
    return {
      id: 1,
      slug: local.id,
      name: local.display_name,
      industry: local.industry || '未知行业',
      summary: data.customer_summary || '',
      data,
      source: local.source_file === '用户上传' ? 'upload' : 'builtin',
    } as LocalCustomer;
  }, [slug, refreshKey]);

  const refresh = () => setRefreshKey(k => k + 1);

  return { customer, refresh };
}
