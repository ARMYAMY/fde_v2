import type { ReactNode } from "react";
import { NotificationProvider } from "../../src/components/common/AppNotifications";
import { ConfirmProvider } from "../../src/components/common/AppConfirm";

/** UI 测试统一挂载全局通知与确认弹窗上下文，避免组件单独渲染时缺少 Provider。 */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <NotificationProvider>
      <ConfirmProvider>{children}</ConfirmProvider>
    </NotificationProvider>
  );
}
