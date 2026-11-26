import { useState, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { trpc } from '@/providers/trpc';

interface User {
  id: number;
  username: string;
  displayName: string | null;
  realName?: string | null;
  source?: string | null;
  role: string;
  passwordChangeOnly?: boolean;
}

const USER_KEY = 'ai_fde_user';

function loadUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveUser(user: User | null) {
  if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
  else localStorage.removeItem(USER_KEY);
}

export function clearSession() {
  saveUser(null);
  // 兼容旧版本：清掉遗留的 token，避免它继续留在 localStorage。
  localStorage.removeItem('ai_fde_token');
}

export function useAuth() {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(() => loadUser());
  const [error, setError] = useState('');
  const logoutMutation = trpc.auth.logout.useMutation();

  const loginMutation = trpc.auth.login.useMutation({
    onSuccess: (data) => {
      if (data.user) {
        queryClient.clear();
        saveUser(data.user);
        setUser(data.user);
        setError('');
      }
    },
    onError: (err) => setError(err.message),
  });

  const registerMutation = trpc.auth.register.useMutation({
    onSuccess: () => setError(''),
    onError: (err) => setError(err.message),
  });

  const login = useCallback(
    async (username: string, password: string) => {
      setError('');
      return await loginMutation.mutateAsync({ username, password });
    },
    [loginMutation]
  );

  const register = useCallback(
    async (username: string, password: string, displayName?: string) => {
      setError('');
      await registerMutation.mutateAsync({ username, password, displayName });
    },
    [registerMutation]
  );

  const logout = useCallback(() => {
    // 先通知服务端清 HttpOnly Cookie，再清本地用户快照。
    void logoutMutation.mutateAsync().catch(() => {});
    setUser(null);
    clearSession();
    queryClient.clear();
    window.location.hash = '#/login';
  }, [logoutMutation, queryClient]);

  return {
    user,
    isLoggedIn: !!user,
    isAdmin: user?.role === 'admin',
    error,
    login,
    register,
    logout,
    isLoading: loginMutation.isPending || registerMutation.isPending,
  };
}
