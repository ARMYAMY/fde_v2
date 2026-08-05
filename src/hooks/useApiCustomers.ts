import { useState, useEffect, useCallback } from 'react';
import { trpc } from '@/providers/trpc';
import { getAllCustomers, getCustomerById } from '@/lib/customers';
import type { CustomerEditableData } from '@/lib/editableStore';

export interface ApiCustomer {
  id: number;
  slug: string;
  name: string;
  industry: string | null;
  summary: string | null;
  data: CustomerEditableData;
  source: string;
  userId: number | null;
  createdByName: string | null;
  meetingContext: string | null;
  visitNumber: number | null;
  visitPurpose: string | null;
  createdAt: Date;
  updatedAt: Date;
}

// Helper: convert local CustomerMeta to ApiCustomer format
function localToApiCustomers(): ApiCustomer[] {
  const locals = getAllCustomers();
  return locals.map((c, idx) => {
    const data = c.data as CustomerEditableData;
    return {
      id: idx + 1,
      slug: c.id,
      name: c.display_name,
      industry: c.industry || '未知行业',
      summary: data.customer_summary || '',
      data,
      source: c.source_file === '用户上传' ? 'upload' : 'builtin',
      userId: null,
      createdByName: null,
      meetingContext: null,
      visitNumber: null,
      visitPurpose: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  });
}

function localToApiCustomer(slug: string): ApiCustomer | null {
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
    userId: null,
    createdByName: null,
    meetingContext: null,
    visitNumber: null,
    visitPurpose: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

export function useApiCustomers() {
  const utils = trpc.useUtils();
  const [useLocal, setUseLocal] = useState(false);

  const listQuery = trpc.customer.list.useQuery(undefined, {
    retry: false,
  });

  // If tRPC errors OR data is empty, use local data
  const hasRemoteData = listQuery.data && listQuery.data.length > 0 && !listQuery.isError;
  const customers = hasRemoteData
    ? (listQuery.data as unknown as ApiCustomer[])
    : localToApiCustomers();

  // Enable local mode when API fails
  useEffect(() => {
    if (listQuery.isError) {
      setUseLocal(true);
    }
  }, [listQuery.isError]);

  // Loading: only show loading if API is still loading AND we haven't decided to use local
  const isLoading = listQuery.isLoading && !useLocal;
  // Error: only show error if API failed AND we're not using local fallback
  const isError = listQuery.isError && !useLocal && !hasRemoteData;

  const createMutation = trpc.customer.create.useMutation({
    onSuccess: () => utils.customer.list.invalidate(),
  });
  const updateMutation = trpc.customer.update.useMutation({
    onSuccess: () => {
      utils.customer.list.invalidate();
      utils.customer.getBySlug.invalidate();
    },
  });
  const deleteMutation = trpc.customer.delete.useMutation({
    onSuccess: () => {
      utils.customer.list.invalidate();
      utils.customer.listByName.invalidate();
    },
  });

  const createCustomer = useCallback(
    async (customer: {
      slug: string;
      name: string;
      industry?: string;
      summary?: string;
      data: CustomerEditableData;
    }) => {
      return createMutation.mutateAsync({
        slug: customer.slug,
        name: customer.name,
        industry: customer.industry,
        summary: customer.summary,
        data: customer.data as unknown as Record<string, unknown>,
        source: 'upload',
      });
    },
    [createMutation]
  );

  const updateCustomer = useCallback(
    async (slug: string, updates: Partial<{ name: string; industry: string; summary: string; data: CustomerEditableData }>) => {
      return updateMutation.mutateAsync({
        slug,
        ...updates,
        data: updates.data ? (updates.data as unknown as Record<string, unknown>) : undefined,
      });
    },
    [updateMutation]
  );

  const deleteCustomer = useCallback(
    async (slug: string) => {
      return deleteMutation.mutateAsync({ slug });
    },
    [deleteMutation]
  );

  return {
    customers,
    isLoading,
    isError,
    error: listQuery.error,
    createCustomer,
    updateCustomer,
    deleteCustomer,
    isCreating: createMutation.isPending,
    isUpdating: updateMutation.isPending,
    isDeleting: deleteMutation.isPending,
  };
}

export function useApiCustomer(slug: string) {
  const [useLocal, setUseLocal] = useState(false);

  const query = trpc.customer.getBySlug.useQuery(
    { slug },
    { enabled: !!slug, retry: false }
  );

  useEffect(() => {
    if (query.isError) {
      setUseLocal(true);
    }
  }, [query.isError]);

  const hasRemoteData = query.data && !query.isError;
  const customer = hasRemoteData
    ? (query.data as unknown as ApiCustomer)
    : localToApiCustomer(slug);

  const isLoading = query.isLoading && !useLocal;
  const isError = query.isError && !useLocal && !hasRemoteData;

  return { customer, isLoading, isError };
}
