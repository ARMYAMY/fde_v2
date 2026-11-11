import { useState, useCallback } from 'react';
import { session, beginLogin, finishLogin, endSession } from '@/lib/browserSession';
import { trpc } from '@/providers/trpc';

export function useAuth() {
  const {user} = session();
  const [error, setError] = useState('');

  const loginMutation = trpc.auth.login.useMutation({
    onError: (err) => setError(err.message),
  });

  const registerMutation = trpc.auth.register.useMutation({
    onSuccess: () => setError(''),
    onError: (err) => setError(err.message),
  });

  const login = useCallback(
    async (username: string, password: string) => {
      setError('');
      const attempt = await beginLogin();
      const result = await loginMutation.mutateAsync({ username, password });
      try {
        await finishLogin(attempt, result.token, result.user);
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : '无法保存登录状态');
        throw problem;
      }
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
    void endSession();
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
