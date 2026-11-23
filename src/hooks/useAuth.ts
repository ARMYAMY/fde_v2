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

const TOKEN_KEY = 'ai_fde_token';
const USER_KEY = 'ai_fde_user';

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) || '';
}

function loadUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveSession(token: string, user: User | null) {
  if (token && user) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } else {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  }
}

export function clearSession() {
  saveSession('', null);
}

export function useAuth() {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(() => (getToken() ? loadUser() : null));
  const [error, setError] = useState('');

  const loginMutation = trpc.auth.login.useMutation({
    onSuccess: (data) => {
      if (data.token && data.user) {
        queryClient.removeQueries();
        saveSession(data.token, data.user);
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
    setUser(null);
    saveSession('', null);
    window.location.hash = '#/login';
  }, []);

  return {
    user,
    isLoggedIn: !!user && !!getToken(),
    isAdmin: user?.role === 'admin',
    error,
    login,
    register,
    logout,
    isLoading: loginMutation.isPending || registerMutation.isPending,
  };
}
