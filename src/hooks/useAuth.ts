import { useState, useCallback } from 'react';
import { trpc } from '@/providers/trpc';

interface User {
  id: number;
  username: string;
  displayName: string | null;
  role: string;
}

const STORAGE_KEY = 'ai_fde_user';

function loadUser(): User | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveUser(user: User | null) {
  if (user) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
  } else {
    localStorage.removeItem(STORAGE_KEY);
  }
}

export function useAuth() {
  const [user, setUser] = useState<User | null>(loadUser);
  const [error, setError] = useState('');

  const loginMutation = trpc.auth.login.useMutation({
    onSuccess: (data) => {
      if (data.user) {
        setUser(data.user);
        saveUser(data.user);
        setError('');
      }
    },
    onError: (err) => {
      setError(err.message);
    },
  });

  const registerMutation = trpc.auth.register.useMutation({
    onSuccess: () => {
      setError('');
    },
    onError: (err) => {
      setError(err.message);
    },
  });

  const login = useCallback(
    async (username: string, password: string) => {
      setError('');
      await loginMutation.mutateAsync({ username, password });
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
    setUser(null);
    saveUser(null);
  }, []);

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
