import { PASSWORD_HINT, passwordProblem } from "@contracts/passwordPolicy";
import { useState } from "react";
import {
  Ban,
  CalendarDays,
  Check,
  ClipboardCheck,
  Clock3,
  Copy,
  FileText,
  Github,
  Info,
  KeyRound,
  Link2,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  UserPlus,
  UserRound,
  UserRoundCheck,
  Users,
  X,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { useConfirm } from "@/components/common/AppConfirm";
import { useNotify } from "@/components/common/AppNotifications";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { QuotePageHeader } from "@/components/quote/QuotePageHeader";
import { cn } from "@/lib/utils";

interface UserRow {
  passwordRoute?: "local" | "github" | "activate" | "unavailable";
  id: number;
  username: string;
  displayName: string | null;
  realName?: string | null;
  source?: "local" | "github" | string | null;
  githubId?: string | null;
  role?: string;
  status?: string;
  createdAt: Date | string | number;
  lastLoginAt?: Date | string | number | null;
}

type TabKey = "pending" | "all";

/**
 * 业务授权目录：页面上的权限展示、设置弹窗、保存逻辑都由这一份目录驱动。
 * 后续新增权限项只需要在这里补一条；卡片自动显示摘要，弹窗自动出现选项，不用改布局。
 */
const PERMISSION_CATALOG = [
  {
    key: "quote:approve",
    label: "报价审批",
    module: "报价",
    description: "审批触发毛利红线的报价单；同时可只读查看全部报价与合同。",
  },
  {
    key: "contract:finalize",
    label: "合同定稿",
    module: "合同",
    description: "定稿与签署合同；同时可只读查看全部报价与合同。",
  },
] as const;

type PermissionKeyValue = (typeof PERMISSION_CATALOG)[number]["key"];

/**
 * Keycloak 侧建号引导：本系统没有 Keycloak Admin API、未接入 OIDC/SSO，
 * 入口只登记用户名映射，不代建外部账号；登录密码与停用均在本系统单独维护。
 * 文案保持可直接复制给对接方/运维执行。
 */
const KEYCLOAK_GUIDE_STEPS = [
  "打开 Keycloak 管理控制台，进入本环境使用的 Realm（与「AI 中台 → 设置」中的 Keycloak 地址/Realm 一致）。",
  "Users → Add user：Username 填写成员登录名（外部对接账号同样按此创建，例如 fde-integration）。当前只登记用户名映射，Keycloak 密码不参与本系统登录。",
  "回到本页「添加成员」：用户名必须与 Keycloak Username 完全一致，再选择角色与业务授权，并单独设置本系统的本地登录密码（留空则暂时无法登录）。",
] as const;

const KEYCLOAK_GUIDE_TEXT = KEYCLOAK_GUIDE_STEPS.map((step, index) => `${index + 1}. ${step}`).join("\n");

const STATUS_META: Record<string, { label: string; badge: string; dot: string }> = {
  approved: { label: "正常", badge: "border-zinc-200 bg-zinc-50 text-zinc-600", dot: "bg-zinc-400" },
  pending: { label: "待审批", badge: "border-red-200 bg-red-50 text-red-700", dot: "bg-red-500" },
  rejected: { label: "注册已拒绝", badge: "border-red-200 bg-white text-red-600", dot: "bg-red-400" },
  disabled: { label: "已禁用", badge: "border-zinc-200 bg-zinc-100 text-zinc-500", dot: "bg-zinc-300" },
};

function userLabel(user: UserRow): string {
  return user.realName || user.displayName || user.username;
}

function safeParseDate(value: Date | string | number | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    if (value.getFullYear() > 3000) {
      return new Date(Math.floor(value.getTime() / 1000));
    }
    return isNaN(value.getTime()) ? null : value;
  }
  const num = typeof value === "number" ? value : Number(value);
  if (Number.isFinite(num)) {
    if (num > 1e14) {
      return new Date(Math.floor(num / 1000000));
    }
    if (num > 3e11) {
      return new Date(num);
    }
    return new Date(num * 1000);
  }
  const d = new Date(String(value));
  if (!isNaN(d.getTime()) && d.getFullYear() > 3000) {
    return new Date(Math.floor(d.getTime() / 1000));
  }
  return isNaN(d.getTime()) ? null : d;
}

function UserSourceBadge({ source, githubId }: { source?: string | null; githubId?: string | null }) {
  const isGithub = source === "github" || Boolean(githubId);
  if (isGithub) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] font-medium text-zinc-700" title="通过 GitHub OAuth 2.0 授权创建或绑定的账号">
        <Github className="size-2.5 text-zinc-800" aria-hidden />
        GitHub
      </span>
    );
  }
  if (source === "keycloak") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200/70 bg-emerald-50/60 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700" title="管理员按 Keycloak 用户名建立的成员映射；当前未接入 SSO，登录与停用均需在本系统单独处理">
        <Link2 className="size-2.5 text-emerald-600" aria-hidden />
        Keycloak 映射
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-blue-200/70 bg-blue-50/60 px-1.5 py-0.5 text-[10px] font-medium text-blue-700" title="本地系统自主注册的账号">
      <UserRound className="size-2.5 text-blue-600" aria-hidden />
      自注册
    </span>
  );
}

function formatDate(value: Date | string | number): string {
  const d = safeParseDate(value);
  if (!d) return "—";
  return d.toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function formatDateTime(value: Date | string | number): string {
  const d = safeParseDate(value);
  if (!d) return "—";
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatLoginTime(value: Date | string | number | null | undefined): string {
  const d = safeParseDate(value);
  if (!d) return "尚未登录";
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 头像占位：取姓名/用户名首字，管理员走品牌红浅底，普通成员走中性灰。 */
function UserAvatar({ user }: { user: UserRow }) {
  const initial = Array.from(userLabel(user).trim())[0]?.toUpperCase() || "?";
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-11 shrink-0 items-center justify-center rounded-full text-[15px] font-semibold ring-1",
        user.role === "admin"
          ? "bg-red-50 text-red-600 ring-red-100"
          : "bg-zinc-100 text-zinc-500 ring-zinc-200/80",
      )}
    >
      {initial}
    </span>
  );
}

function RoleBadge({ role }: { role?: string }) {
  const admin = role === "admin";
  const Icon = admin ? ShieldCheck : UserRound;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium",
        admin ? "border-red-100 bg-red-50 text-red-700" : "border-zinc-200 bg-white text-zinc-600",
      )}
    >
      <Icon className={cn("size-3", admin ? "text-red-500" : "text-zinc-400")} aria-hidden />
      {admin ? "管理员" : "成员"}
    </span>
  );
}

function StatusBadge({ status }: { status?: string }) {
  const meta = STATUS_META[status ?? ""] ?? { label: status || "-", badge: "border-zinc-200 bg-zinc-50 text-zinc-500", dot: "bg-zinc-300" };
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium", meta.badge)}>
      <span aria-hidden className={cn("size-1.5 rounded-full", meta.dot)} />
      {meta.label}
    </span>
  );
}

/** 统计卡：只用真实数据，不虚构趋势；数字与说明都是当前账号库的口径。 */
function StatCard({ label, value, note, attention }: { label: string; value: number | null; note: string; attention?: boolean }) {
  return (
    <div className="relative overflow-hidden rounded-xl border border-zinc-200/80 bg-white px-4 py-3 shadow-xs">
      <p className="text-[11px] font-medium tracking-[0.02em] text-zinc-500">{label}</p>
      <p className={cn("mt-1.5 text-lg font-semibold tabular-nums", attention ? "text-red-600" : "text-zinc-900")}>
        {value == null ? "—" : value}
      </p>
      <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">{note}</p>
    </div>
  );
}

type RowActionMenuProps = {
  user: UserRow;
  busy: boolean;
  isSelf: boolean;
  onSetRealName: (user: UserRow) => unknown;
  onSetRole: (user: UserRow, role: "admin" | "user") => unknown;
  onDisable: (user: UserRow) => unknown;
  onEnable: (user: UserRow) => unknown;
  onApproveAgain: (user: UserRow) => unknown;
};

/** 低频操作用「更多」菜单承载：角色、禁用/启用/重新批准，避免卡片上铺一排按钮。 */
function RowActionMenu({ user, busy, isSelf, onSetRealName, onSetRole, onDisable, onEnable, onApproveAgain }: RowActionMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`更多操作：${userLabel(user)}`}
          disabled={busy}
          className="inline-flex size-8 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-500 shadow-xs transition-colors hover:bg-zinc-50 hover:text-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <MoreHorizontal className="size-4" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuItem
          disabled={busy}
          onSelect={() => { void onSetRealName(user); }}
          className="gap-2 text-[13px]"
        >
          <FileText className="size-4 text-zinc-400" aria-hidden />设置真实姓名
        </DropdownMenuItem>
        <div aria-hidden className="my-1 h-px bg-zinc-100" />
        <DropdownMenuItem
          disabled={busy || isSelf || user.status !== "approved"}
          onSelect={() => { void onSetRole(user, user.role === "admin" ? "user" : "admin"); }}
          className="gap-2 text-[13px]"
        >
          {user.role === "admin" ? <UserRound className="size-4 text-zinc-400" aria-hidden /> : <ShieldCheck className="size-4 text-zinc-400" aria-hidden />}
          {user.role === "admin" ? "设为成员" : "设为管理员"}
        </DropdownMenuItem>
        <div aria-hidden className="my-1 h-px bg-zinc-100" />
        {user.status === "approved" && (
          <DropdownMenuItem
            disabled={busy || isSelf}
            onSelect={() => { void onDisable(user); }}
            className="gap-2 text-[13px] text-red-700 focus:bg-red-50 focus:text-red-700"
          >
            <Ban className="size-4 text-red-500" aria-hidden />禁用账号
          </DropdownMenuItem>
        )}
        {user.status === "disabled" && (
          <DropdownMenuItem
            disabled={busy}
            onSelect={() => { void onEnable(user); }}
            className="gap-2 text-[13px]"
          >
            <RotateCcw className="size-4 text-zinc-400" aria-hidden />启用账号
          </DropdownMenuItem>
        )}
        {user.status === "rejected" && (
          <DropdownMenuItem
            disabled={busy}
            onSelect={() => { void onApproveAgain(user); }}
            className="gap-2 text-[13px]"
          >
            <Check className="size-4 text-zinc-400" aria-hidden />重新批准
          </DropdownMenuItem>
        )}
        {user.status === "pending" && (
          <DropdownMenuItem disabled className="gap-2 text-[13px]">
            <ClipboardCheck className="size-4 text-zinc-400" aria-hidden />等待审批
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default function UserAdmin() {
  const { user: me, isAdmin } = useAuth();
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const notify = useNotify();
  const [tab, setTab] = useState<TabKey>("all");
  const [search, setSearch] = useState("");
  const [resetTarget, setResetTarget] = useState<UserRow | null>(null);
  const [identityChecked, setIdentityChecked] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [realNameTarget, setRealNameTarget] = useState<UserRow | null>(null);
  const [realNameInput, setRealNameInput] = useState("");
  const [permissionTarget, setPermissionTarget] = useState<UserRow | null>(null);
  const [permissionDraft, setPermissionDraft] = useState<Set<PermissionKeyValue>>(new Set());
  const [permissionSaving, setPermissionSaving] = useState(false);
  // 添加成员：按 Keycloak 用户名登记映射；默认普通成员 + 零业务授权（最小权限）。
  const [addOpen, setAddOpen] = useState(false);
  const [addUsername, setAddUsername] = useState("");
  const [addDisplayName, setAddDisplayName] = useState("");
  const [addRealName, setAddRealName] = useState("");
  const [addRole, setAddRole] = useState<"admin" | "user">("user");
  const [addPermissions, setAddPermissions] = useState<Set<PermissionKeyValue>>(new Set());
  const [addPassword, setAddPassword] = useState("");
  const [addConfirmedInKeycloak, setAddConfirmedInKeycloak] = useState(false);
  const [addError, setAddError] = useState("");
  const [guideCopied, setGuideCopied] = useState(false);

  const pendingQuery = trpc.userAdmin.pendingList.useQuery(undefined, { retry: false });
  const allQuery = trpc.userAdmin.list.useQuery(undefined, { retry: false });
  const grantsQuery = trpc.userAdmin.grants.useQuery(undefined, { retry: false });

  const invalidate = () => {
    utils.userAdmin.pendingList.invalidate();
    utils.userAdmin.pendingCount.invalidate();
    utils.userAdmin.list.invalidate();
    utils.userAdmin.grants.invalidate();
  };

  // tRPC 客户端错误不是 Error 子类，这里只取 message，避免类型过窄。
  const fail = (e: { message: string }) => notify.error("操作失败", e.message);

  const closeAddMember = () => {
    setAddOpen(false);
    setAddUsername("");
    setAddDisplayName("");
    setAddRealName("");
    setAddRole("user");
    setAddPermissions(new Set());
    setAddPassword("");
    setAddConfirmedInKeycloak(false);
    setAddError("");
    setGuideCopied(false);
  };

  const openAddMember = () => {
    closeAddMember();
    setAddOpen(true);
  };

  const toggleAddPermission = (key: PermissionKeyValue) => {
    setAddPermissions(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const copyKeycloakGuide = async () => {
    try {
      await navigator.clipboard.writeText(KEYCLOAK_GUIDE_TEXT);
      setGuideCopied(true);
      window.setTimeout(() => setGuideCopied(false), 2000);
    } catch {
      setGuideCopied(false);
      notify.error("复制失败", "当前浏览器不允许剪贴板访问，请手动选择上方步骤文字复制。");
    }
  };

  const setRealNameMut = trpc.userAdmin.setRealName.useMutation({
    onSuccess: () => {
      invalidate();
      setRealNameTarget(null);
      setRealNameInput("");
      notify.success("真实姓名已保存", "后续合同与报价单出具时将自动引入该姓名。");
    },
    onError: fail,
  });

  const approveMut = trpc.userAdmin.approve.useMutation({
    onSuccess: () => { invalidate(); notify.success("已批准注册申请", "对方现在可以登录工作台。"); },
    onError: fail,
  });
  const rejectMut = trpc.userAdmin.reject.useMutation({
    onSuccess: () => { invalidate(); notify.success("已拒绝注册申请"); },
    onError: fail,
  });
  const disableMut = trpc.userAdmin.disable.useMutation({
    onSuccess: () => { invalidate(); notify.success("账号已禁用", "该用户的现有登录已立即失效。"); },
    onError: fail,
  });
  const enableMut = trpc.userAdmin.enable.useMutation({
    onSuccess: () => { invalidate(); notify.success("账号已启用", "对方重新登录后即可使用。"); },
    onError: fail,
  });
  const setRoleMut = trpc.userAdmin.setRole.useMutation({
    onSuccess: () => { invalidate(); notify.success("角色已更新", "对方需要重新登录后生效。"); },
    onError: fail,
  });
  const resetPwMut = trpc.userAdmin.resetPassword.useMutation({
    onSuccess: () => {
      invalidate();
      setResetTarget(null);
      setNewPassword("");
      notify.success("密码已重置", "该用户下次登录时需要先修改密码。");
    },
    onError: fail,
  });
  const createMemberMut = trpc.userAdmin.createMember.useMutation({
    onSuccess: data => {
      invalidate();
      closeAddMember();
      const roleLabel = data.role === "admin" ? "管理员" : "成员";
      notify.success(
        "成员已添加",
        data.hasLocalPassword
          ? `「${data.displayName || data.username}」已作为${roleLabel}登记，首次登录需修改临时密码。`
          : `「${data.displayName || data.username}」已作为${roleLabel}登记 Keycloak 用户名映射；本地未设密码，暂不能登录，可用「重置密码」开通本地密码。`,
      );
    },
    onError: (e: { message: string }) => setAddError(e.message),
  });
  // 权限保存按目录差异逐项提交，成功/失败统一在 savePermissions 里反馈一次。
  const grantMut = trpc.userAdmin.grantPermission.useMutation();
  const revokeMut = trpc.userAdmin.revokePermission.useMutation();

  const pending = (pendingQuery.data || []) as UserRow[];
  const all = (allQuery.data || []) as UserRow[];
  const busy = approveMut.isPending || rejectMut.isPending || disableMut.isPending ||
    enableMut.isPending || setRoleMut.isPending || resetPwMut.isPending || grantMut.isPending ||
    revokeMut.isPending || permissionSaving;

  const adminCount = all.filter(u => u.role === "admin").length;
  const disabledCount = all.filter(u => u.status === "disabled").length;
  const loading = allQuery.isLoading || pendingQuery.isLoading;
  const refreshing = pendingQuery.isFetching || allQuery.isFetching || grantsQuery.isFetching;

  const searchTerm = search.trim().toLowerCase();
  const visibleUsers = searchTerm
    ? all.filter(u => `${u.realName ?? ""} ${u.displayName ?? ""} ${u.username} ${u.source ?? ""}`.toLowerCase().includes(searchTerm))
    : all;

  const refreshAll = () => {
    void pendingQuery.refetch();
    void allQuery.refetch();
    void grantsQuery.refetch();
  };

  // 授权数据未就绪时不允许打开设置弹窗，避免草稿从空权限起算造成误撤销。
  const grantsReady = grantsQuery.isSuccess;
  const hasGrant = (user: UserRow, permission: string) =>
    grantsQuery.data?.some(grant => grant.userId === user.id && grant.permission === permission) ?? false;

  const askSetRole = async (user: UserRow, role: "admin" | "user") => {
    const confirmed = await confirmDialog({
      title: role === "admin"
        ? `将「${userLabel(user)}」设为管理员？`
        : `取消「${userLabel(user)}」的管理员权限？`,
      description: role === "admin"
        ? "管理员默认拥有全部业务权限，该用户需要重新登录。"
        : "取消后该用户回到普通成员，需要重新登录。",
      confirmLabel: role === "admin" ? "设为管理员" : "设为成员",
      tone: role === "admin" ? "brand" : "danger",
    });
    if (confirmed) setRoleMut.mutate({ id: user.id, role });
  };

  const askDisable = async (user: UserRow) => {
    const confirmed = await confirmDialog({
      title: `禁用「${userLabel(user)}」？`,
      description: "该用户现有登录会立即失效，之后可随时重新启用。",
      confirmLabel: "确认禁用",
      tone: "danger",
    });
    if (confirmed) disableMut.mutate({ id: user.id });
  };

  const askEnable = async (user: UserRow) => {
    const confirmed = await confirmDialog({
      title: `重新启用「${userLabel(user)}」？`,
      description: "启用后对方仍需重新登录。",
      confirmLabel: "确认启用",
    });
    if (confirmed) enableMut.mutate({ id: user.id });
  };

  const askApproveAgain = async (user: UserRow) => {
    const confirmed = await confirmDialog({
      title: `重新批准「${userLabel(user)}」的注册申请？`,
      description: "批准后该用户可以立即登录工作台。",
      confirmLabel: "确认批准",
    });
    if (confirmed) approveMut.mutate({ id: user.id });
  };

  const openReset = (user: UserRow) => {
    setIdentityChecked(false);
    setResetTarget(user);
    setNewPassword("");
  };

  const openPermissions = (user: UserRow) => {
    if (!grantsReady) return;
    setPermissionTarget(user);
    setPermissionDraft(new Set(
      PERMISSION_CATALOG
        .filter(item => hasGrant(user, item.key))
        .map(item => item.key),
    ));
  };

  const closePermissions = () => {
    setPermissionTarget(null);
    setPermissionDraft(new Set());
  };

  const togglePermission = (key: PermissionKeyValue) => {
    setPermissionDraft(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const permissionDirty = permissionTarget
    ? PERMISSION_CATALOG.some(item => permissionDraft.has(item.key) !== hasGrant(permissionTarget, item.key))
    : false;

  const savePermissions = async () => {
    const target = permissionTarget;
    if (!target) return;
    const changes = PERMISSION_CATALOG.filter(item => permissionDraft.has(item.key) !== hasGrant(target, item.key));
    if (changes.length === 0) {
      closePermissions();
      return;
    }
    setPermissionSaving(true);
    try {
      for (const item of changes) {
        if (permissionDraft.has(item.key)) {
          await grantMut.mutateAsync({ userId: target.id, permission: item.key });
        } else {
          await revokeMut.mutateAsync({ userId: target.id, permission: item.key });
        }
      }
      invalidate();
      notify.success("业务授权已更新", `「${userLabel(target)}」的授权已保存。`);
      closePermissions();
    } catch (e) {
      invalidate();
      notify.error("保存授权失败", (e as { message: string }).message);
    } finally {
      setPermissionSaving(false);
    }
  };

  const resetProblem = newPassword ? passwordProblem(newPassword) : null;
  const resetDisabled = busy || passwordProblem(newPassword) !== null;

  const addUsernameTrimmed = addUsername.trim();
  const addPasswordProblem = addPassword ? passwordProblem(addPassword) : null;
  // 管理员默认拥有全部权限，必须同时设置初始密码，否则该管理员无法登录。
  const addSubmitDisabled =
    createMemberMut.isPending ||
    addUsernameTrimmed.length < 2 ||
    Boolean(addPasswordProblem) ||
    !addConfirmedInKeycloak ||
    (addRole === "admin" && !addPassword);

  const submitAddMember = () => {
    if (addSubmitDisabled) return;
    setAddError("");
    createMemberMut.mutate({
      username: addUsernameTrimmed,
      displayName: addDisplayName.trim() || undefined,
      realName: addRealName.trim() || undefined,
      role: addRole,
      permissions: addRole === "admin" ? [] : [...addPermissions],
      initialPassword: addPassword || undefined,
    });
  };

  return (
    <div className="quote-theme -mx-4 -my-4 bg-zinc-100/80 px-6 py-8 lg:-mx-6 lg:-my-6">
      <div className="contract-stagger mx-auto w-full max-w-6xl space-y-5">
        <QuotePageHeader
          eyebrow="FDE · TEAM ACCESS"
          title="用户管理"
          description="管理成员映射、注册审批、角色与业务授权。Keycloak 当前仅用于用户名映射与未来身份源（未接入 SSO），登录仍使用本地密码或 GitHub OAuth。"
          actions={(
            <>
              {isAdmin && (
                <button
                  type="button"
                  onClick={openAddMember}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-red-600 px-3.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
                >
                  <UserPlus className="size-3.5" aria-hidden />
                  添加成员
                </button>
              )}
              <button
                type="button"
                onClick={refreshAll}
                disabled={refreshing}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 text-sm font-medium text-zinc-700 shadow-xs transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {refreshing ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
                刷新
              </button>
            </>
          )}
        />

        <section aria-label="账号停用提醒" className="flex items-start gap-2.5 rounded-xl border border-amber-200/70 bg-amber-50/70 px-4 py-3 text-[11px] leading-5 text-amber-900">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-amber-600" aria-hidden />
          <p><span className="font-semibold">停用/离职提醒：</span>在 Keycloak 停用账号或改密不会自动撤销本系统的登录；请在本页「禁用」或「重置密码」单独处理。Keycloak 当前仅用于用户名映射，未接入 SSO。</p>
        </section>

        <section aria-label="账号总览" className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatCard label="账号总数" value={loading ? null : all.length} note="含待审批与已禁用" />
          <StatCard label="待审批" value={loading ? null : pending.length} note="新注册需管理员批准" attention={pending.length > 0} />
          <StatCard label="管理员" value={loading ? null : adminCount} note="默认拥有全部权限" />
          <StatCard label="已禁用" value={loading ? null : disabledCount} note="登录会立即失效" />
        </section>

        <section aria-label="账号视图切换" className="overflow-hidden rounded-2xl border border-zinc-200/80 bg-white p-1.5 shadow-xs">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div role="tablist" aria-label="用户列表视图" className="flex w-full gap-1 sm:w-auto">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "all"}
                onClick={() => setTab("all")}
                className={cn(
                  "inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 sm:flex-none",
                  tab === "all" ? "bg-red-50 text-red-700 ring-1 ring-red-100" : "text-zinc-600 hover:bg-zinc-50",
                )}
              >
                <Users className={cn("size-4", tab === "all" ? "text-red-500" : "text-zinc-400")} aria-hidden />
                全部成员
                {!loading && <span className={cn("rounded-full px-1.5 text-[10px] font-semibold tabular-nums", tab === "all" ? "bg-white/80 text-red-600" : "bg-zinc-100 text-zinc-500")}>{all.length}</span>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "pending"}
                onClick={() => setTab("pending")}
                className={cn(
                  "inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 sm:flex-none",
                  tab === "pending" ? "bg-red-50 text-red-700 ring-1 ring-red-100" : "text-zinc-600 hover:bg-zinc-50",
                )}
              >
                <UserRoundCheck className={cn("size-4", tab === "pending" ? "text-red-500" : "text-zinc-400")} aria-hidden />
                待审批
                {pending.length > 0 && <span className={cn("rounded-full px-1.5 text-[10px] font-semibold tabular-nums", tab === "pending" ? "bg-white/80 text-red-600" : "bg-red-100 text-red-700")}>{pending.length}</span>}
              </button>
            </div>
            <p className="hidden px-3 text-[11px] text-zinc-400 sm:block">
              共 {all.length} 个成员 · {pending.length} 个待审批
            </p>
          </div>
        </section>

        {tab === "all" && (
          <section aria-label="全部成员" className="overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-xs">
            <header className="flex flex-col gap-3 border-b border-zinc-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
                  <Users className="size-4" aria-hidden />
                </span>
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-zinc-900">成员列表</h2>
                  <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">角色决定账号权限范围；业务授权支持多选，按需授予。</p>
                </div>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-400" aria-hidden />
                <input
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  aria-label="搜索账号"
                  placeholder="搜索姓名或用户名"
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-white pl-9 pr-8 text-sm text-zinc-800 placeholder:text-zinc-400 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
                />
                {search && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => setSearch("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
                  >
                    <X className="size-3.5" aria-hidden />
                  </button>
                )}
              </div>
            </header>

            {grantsQuery.error && (
              <p role="alert" className="border-b border-red-100 bg-red-50 px-5 py-2 text-[11px] text-red-700">业务授权加载失败：{grantsQuery.error.message}</p>
            )}
            {allQuery.error && (
              <p role="alert" className="border-b border-red-100 bg-red-50 px-5 py-2 text-[11px] text-red-700">成员列表加载失败：{allQuery.error.message}</p>
            )}

            {loading ? (
              <div className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3">
                {[0, 1, 2, 3].map(index => <div key={index} className="h-52 animate-pulse rounded-2xl border border-zinc-200/70 bg-zinc-50/80" />)}
              </div>
            ) : all.length === 0 ? (
              <div className="flex flex-col items-center py-14 text-center">
                <span className="flex size-12 items-center justify-center rounded-full bg-zinc-100 text-zinc-400"><Users className="size-5" aria-hidden /></span>
                <p className="mt-3 text-[13px] font-medium text-zinc-700">还没有成员</p>
                <p className="mt-1 text-xs text-zinc-500">新成员注册后会出现在「待审批」里；管理员也可用「添加成员」按 Keycloak 用户名直接映射，并单独设置本地登录密码。</p>
              </div>
            ) : visibleUsers.length === 0 ? (
              <div className="flex flex-col items-center py-14 text-center">
                <span className="flex size-12 items-center justify-center rounded-full bg-zinc-100 text-zinc-400"><Search className="size-5" aria-hidden /></span>
                <p className="mt-3 text-[13px] font-medium text-zinc-700">没有匹配的成员</p>
                <p className="mt-1 text-xs text-zinc-500">换个姓名或用户名试试。</p>
                <button type="button" onClick={() => setSearch("")} className="mt-4 text-xs font-medium text-red-600 hover:text-red-700">清除搜索</button>
              </div>
            ) : (
              <>
                <div className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3">
                  {visibleUsers.map(user => {
                    const granted = PERMISSION_CATALOG.filter(item => hasGrant(user, item.key));
                    const visibleGrants = granted.slice(0, 2);
                    const extraGrants = granted.length - visibleGrants.length;
                    const canGrant = user.role !== "admin";
                    return (
                      <article key={user.id} className="flex flex-col rounded-2xl border border-zinc-200/80 bg-white p-4 shadow-xs transition-shadow hover:shadow-[0_10px_28px_-20px_rgba(24,24,27,0.28)]">
                        <header className="flex items-start gap-3">
                          <UserAvatar user={user} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="flex items-center gap-1.5 text-sm font-semibold text-zinc-900">
                                  <span className="truncate">{userLabel(user)}</span>
                                  {user.id === me?.id && (
                                    <span className="shrink-0 rounded-full border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-medium text-red-600">我</span>
                                  )}
                                </p>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-zinc-400">
                                  <span className="whitespace-pre-wrap break-all">@{user.username}</span>
                                  <span className="shrink-0">账号 ID {user.id}</span>
                                  {user.displayName && user.displayName !== user.realName && (
                                    <span className="truncate text-zinc-500">· 昵称: {user.displayName}</span>
                                  )}
                                </div>
                              </div>
                              <StatusBadge status={user.status} />
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              <RoleBadge role={user.role} />
                              <UserSourceBadge source={user.source} githubId={user.githubId} />
                              {!user.realName && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRealNameTarget(user);
                                    setRealNameInput(user.displayName || "");
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-dashed border-red-200 bg-red-50/50 px-1.5 py-0.5 text-[10px] font-medium text-red-600 hover:bg-red-50 hover:border-red-300 transition-colors"
                                  title="补充真实法定姓名，以便在合同与报价单出具人中自动规范引入"
                                >
                                  + 真实姓名
                                </button>
                              )}
                            </div>
                          </div>
                        </header>

                        <dl className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-zinc-50/70 px-3 py-2.5">
                          <div className="min-w-0">
                            <dt className="flex items-center gap-1 text-[10px] font-medium text-zinc-400">
                              <CalendarDays className="size-3" aria-hidden />加入时间
                            </dt>
                            <dd className="mt-0.5 truncate text-[11px] font-medium tabular-nums text-zinc-700">{formatDate(user.createdAt)}</dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="flex items-center gap-1 text-[10px] font-medium text-zinc-400">
                              <Clock3 className="size-3" aria-hidden />最近登录
                            </dt>
                            <dd className="mt-0.5 truncate text-[11px] font-medium tabular-nums text-zinc-700">{formatLoginTime(user.lastLoginAt)}</dd>
                          </div>
                        </dl>

                        <div className="mt-3 mb-3">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-zinc-400">业务授权</p>
                            {canGrant && (
                              <button
                                type="button"
                                onClick={() => openPermissions(user)}
                                disabled={busy || !grantsReady || user.status !== "approved"}
                                title={!grantsReady ? "业务授权加载中" : user.status === "approved" ? "设置业务授权" : "仅正常账号可以授权"}
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-500 transition-colors hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <Settings2 className="size-3" aria-hidden />设置权限
                              </button>
                            )}
                          </div>
                          <div className="mt-1.5 flex min-h-[26px] flex-wrap items-center gap-1.5">
                            {user.role === "admin" ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 px-2 py-1 text-[11px] font-medium text-zinc-500">
                                <ShieldCheck className="size-3 text-zinc-400" aria-hidden />全部权限
                              </span>
                            ) : granted.length === 0 ? (
                              <span className="text-[11px] text-zinc-400">未授权业务权限</span>
                            ) : (
                              <>
                                {visibleGrants.map(item => (
                                  <span key={item.key} className="inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-medium text-red-700">
                                    <Check className="size-3" aria-hidden />{item.label}
                                  </span>
                                ))}
                                {extraGrants > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => openPermissions(user)}
                                    disabled={busy || !grantsReady || user.status !== "approved"}
                                    className="inline-flex items-center rounded-full border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:border-red-200 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-50"
                                    title={`还有 ${extraGrants} 项权限，点击查看`}
                                  >
                                    +{extraGrants}
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        <footer className="mt-auto flex items-center justify-between gap-2 border-t border-zinc-100 pt-3">
                          {user.role === "admin" && user.id !== me?.id ? (
                            <span className="text-[11px] text-zinc-400">管理员自主管理</span>
                          ) : user.passwordRoute === "github" ? (
                            <span className="text-xs text-zinc-500">请本人在 GitHub 找回密码</span>
                          ) : user.status !== "approved" || !user.passwordRoute || user.passwordRoute === "unavailable" ? (
                            <span className="text-xs text-zinc-500">暂不可重置本地密码</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => openReset(user)}
                              disabled={busy}
                              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-600 shadow-xs transition-colors hover:border-red-200 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <KeyRound className="size-3.5" aria-hidden />{user.passwordRoute === "activate" ? "开通本地密码" : "重置密码"}
                            </button>
                          )}
                          <RowActionMenu
                            user={user}
                            busy={busy}
                            isSelf={user.id === me?.id}
                            onSetRealName={target => {
                              setRealNameTarget(target);
                              setRealNameInput(target.realName || target.displayName || "");
                            }}
                            onSetRole={askSetRole}
                            onDisable={askDisable}
                            onEnable={askEnable}
                            onApproveAgain={askApproveAgain}
                          />
                        </footer>
                      </article>
                    );
                  })}
                </div>

                <footer className="border-t border-zinc-100 bg-zinc-50/50 px-5 py-2.5 text-[11px] text-zinc-400">
                  显示 {visibleUsers.length} / {all.length} 个成员{searchTerm ? "（已搜索）" : ""}
                </footer>
              </>
            )}
          </section>
        )}

        {tab === "pending" && (
          <section aria-label="注册审批" className="overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-xs">
            <header className="flex items-center gap-2.5 border-b border-zinc-100 px-5 py-4">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
                <ClipboardCheck className="size-4" aria-hidden />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-zinc-900">注册审批</h2>
                <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">新注册账号需管理员批准后才能登录工作台。</p>
              </div>
            </header>

            {pendingQuery.error && (
              <p role="alert" className="border-b border-red-100 bg-red-50 px-5 py-2 text-[11px] text-red-700">待审批列表加载失败：{pendingQuery.error.message}</p>
            )}

            {pendingQuery.isLoading ? (
              <div className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3">
                {[0, 1, 2].map(index => <div key={index} className="h-32 animate-pulse rounded-2xl border border-zinc-200/70 bg-zinc-50/80" />)}
              </div>
            ) : pending.length === 0 ? (
              <div className="flex flex-col items-center py-14 text-center">
                <span className="flex size-12 items-center justify-center rounded-full bg-zinc-100 text-zinc-400"><ClipboardCheck className="size-5" aria-hidden /></span>
                <p className="mt-3 text-[13px] font-medium text-zinc-700">暂无待审批的注册申请</p>
                <p className="mt-1 text-xs text-zinc-500">新成员注册后会出现在这里。</p>
              </div>
            ) : (
              <div className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3">
                {pending.map(user => (
                  <article key={user.id} className="flex flex-col rounded-2xl border border-zinc-200/80 bg-white p-4 shadow-xs">
                    <div className="flex items-start gap-3">
                      <UserAvatar user={user} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <p className="truncate text-sm font-semibold text-zinc-900">{userLabel(user)}</p>
                          <UserSourceBadge source={user.source} githubId={user.githubId} />
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                          @{user.username}{user.displayName && user.displayName !== user.realName ? ` · 昵称: ${user.displayName}` : ""}
                        </p>
                        <p className="mt-1 text-[11px] text-zinc-500">注册于 <span className="tabular-nums">{formatDateTime(user.createdAt)}</span></p>
                      </div>
                      <StatusBadge status="pending" />
                    </div>
                    <div className="mt-auto flex items-center justify-end gap-2 pt-4">
                      <Button
                        size="sm"
                        onClick={() => approveMut.mutate({ id: user.id })}
                        disabled={busy}
                        className="h-8 rounded-lg px-3 text-xs"
                      >
                        {approveMut.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Check className="size-3.5" aria-hidden />}
                        批准
                      </Button>
                      <button
                        type="button"
                        onClick={() => rejectMut.mutate({ id: user.id })}
                        disabled={busy}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-xs font-medium text-red-600 transition-colors hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <X className="size-3.5" aria-hidden />拒绝
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}

        <div className="flex items-start gap-2.5 rounded-xl border border-zinc-200/70 bg-zinc-100/70 px-4 py-3 text-[11px] leading-5 text-zinc-500">
          <Info className="mt-0.5 size-3.5 shrink-0 text-zinc-400" aria-hidden />
          <p>管理员默认拥有报价审批与合同定稿权限；普通成员的业务授权支持多选，可在成员卡片上按需设置。禁用账号会立即让其退出登录。成员账号主数据保存在本系统 users 表：本页负责 Keycloak 用户名映射、角色与业务授权；Keycloak 未接入 SSO，其停用或改密不会自动同步，离职或停用必须在本页禁用。</p>
        </div>
      </div>

      {/* 业务授权：目录驱动、支持多选；新增权限项只需补目录，不改页面结构 */}
      <Dialog open={permissionTarget !== null} onOpenChange={(open: boolean) => { if (!open && !permissionSaving) closePermissions(); }}>
        <DialogContent className="gap-5 rounded-2xl border-zinc-200 bg-white p-5 shadow-[0_24px_64px_-32px_rgba(24,24,27,0.45)] sm:max-w-lg sm:p-6">
          <DialogHeader className="gap-2">
            <DialogTitle className="flex flex-wrap items-center gap-2.5 text-[16px] font-semibold leading-6 tracking-[-0.01em] text-zinc-900">
              <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
                <ShieldCheck className="size-3.5" strokeWidth={1.75} />
              </span>
              设置业务授权
            </DialogTitle>
            <DialogDescription className="text-[12px] leading-5 text-zinc-500 sm:pl-[38px]">
              为「{permissionTarget ? userLabel(permissionTarget) : ""}」选择可执行的业务权限；支持多选，保存后立即生效。
            </DialogDescription>
          </DialogHeader>

          {permissionTarget && permissionTarget.status !== "approved" && (
            <p className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-[11px] leading-4 text-zinc-500">
              该账号当前为「{STATUS_META[permissionTarget.status ?? ""]?.label ?? "待审批"}」，仅正常账号可以配置业务授权。
            </p>
          )}

          <div className="max-h-[min(20rem,50vh)] space-y-2 overflow-y-auto pr-1">
            {PERMISSION_CATALOG.map(item => {
              const checked = permissionDraft.has(item.key);
              const locked = permissionSaving || permissionTarget?.status !== "approved";
              return (
                <label
                  key={item.key}
                  className={cn(
                    "flex items-start gap-3 rounded-xl border p-3 transition-colors",
                    checked ? "border-red-200 bg-red-50/40" : "border-zinc-200 bg-white",
                    locked ? "cursor-not-allowed opacity-70" : "cursor-pointer hover:border-red-200/80",
                  )}
                >
                  <Checkbox
                    checked={checked}
                    onCheckedChange={() => togglePermission(item.key)}
                    disabled={locked}
                    className="mt-0.5 border-zinc-300 data-[state=checked]:border-red-600 data-[state=checked]:bg-red-600"
                  />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-zinc-900">{item.label}</span>
                      <span className="rounded-full border border-zinc-200 bg-white px-2 py-0.5 text-[10px] text-zinc-500">{item.module}</span>
                    </span>
                    <span className="mt-1 block text-[11px] leading-4 text-zinc-500">{item.description}</span>
                  </span>
                </label>
              );
            })}
          </div>

          <p className="flex items-start gap-1.5 text-[11px] leading-4 text-zinc-400">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            可同时勾选多项；未勾选的权限保存后会被收回。
          </p>

          <DialogFooter className="mt-1 flex-col gap-2 border-t border-zinc-100 pt-4 sm:flex-row sm:justify-end">
            <Button variant="outline" className="w-full sm:w-auto" onClick={closePermissions} disabled={permissionSaving}>
              取消
            </Button>
            <Button
              className="w-full sm:w-auto"
              onClick={() => { void savePermissions(); }}
              disabled={!permissionDirty || permissionSaving || !permissionTarget}
            >
              {permissionSaving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              保存授权
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 添加成员：Keycloak 侧建号引导 + 本系统成员映射（不代建外部账号） */}
      <Dialog open={addOpen} onOpenChange={(open: boolean) => { if (!open && !createMemberMut.isPending) closeAddMember(); }}>
        <DialogContent className="max-h-[min(90vh,44rem)] gap-5 overflow-y-auto rounded-2xl border-zinc-200 bg-white p-5 shadow-[0_24px_64px_-32px_rgba(24,24,27,0.45)] sm:max-w-xl sm:p-6">
          <DialogHeader className="gap-2">
            <DialogTitle className="flex flex-wrap items-center gap-2.5 text-[16px] font-semibold leading-6 tracking-[-0.01em] text-zinc-900">
              <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
                <UserPlus className="size-3.5" strokeWidth={1.75} />
              </span>
              添加成员
            </DialogTitle>
            <DialogDescription className="text-[12px] leading-5 text-zinc-500 sm:pl-[38px]">
              Keycloak 当前仅用于用户名映射与未来身份源（未接入 SSO），登录仍使用本地密码或 GitHub OAuth。请先在 Keycloak 创建用户，再按用户名映射到本系统，分配角色并单独设置本地密码；本系统不代建 Keycloak 账号，也不会同步其停用状态。
            </DialogDescription>
          </DialogHeader>

          <section aria-label="Keycloak 侧建号引导" className="rounded-xl border border-amber-200/70 bg-amber-50/60 p-3">
            <div className="flex items-start justify-between gap-2">
              <p className="text-[12px] font-semibold text-amber-900">Keycloak 建号与本系统映射（3 步）</p>
              <button
                type="button"
                onClick={() => { void copyKeycloakGuide(); }}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-300/70 bg-white/70 px-2 py-1 text-[10px] font-medium text-amber-800 transition-colors hover:bg-white"
              >
                {guideCopied ? <Check className="size-3" aria-hidden /> : <Copy className="size-3" aria-hidden />}
                {guideCopied ? "已复制" : "复制步骤"}
              </button>
            </div>
            <ol className="mt-2 space-y-1.5 text-[11px] leading-4 text-amber-900/80">
              {KEYCLOAK_GUIDE_STEPS.map((step, index) => (
                <li key={step} className="flex gap-1.5">
                  <span className="shrink-0 font-semibold tabular-nums">{index + 1}.</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
            <p className="mt-2 border-t border-amber-200/60 pt-2 text-[11px] leading-4 text-amber-800/80">
              本系统未配置 Keycloak Admin API，无法自动校验用户名是否存在或同步停用/改密状态，请人工核对后再登记映射，并在本系统单独开通或停用本地登录。外部对接账号（如 FDE Integration）建议角色选「成员」且不勾选业务授权；确需审批报价或定稿合同时再单独授予。
            </p>
          </section>

          <div className="space-y-3">
            <div>
              <label htmlFor="add-member-username" className="mb-1 block text-[11px] font-medium text-zinc-600">
                用户名（必须与 Keycloak Username 完全一致）
              </label>
              <input
                id="add-member-username"
                type="text"
                value={addUsername}
                onChange={event => { setAddUsername(event.target.value); setAddError(""); }}
                placeholder="如 fde-integration"
                maxLength={50}
                autoComplete="off"
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-800 placeholder:text-zinc-400 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="add-member-display-name" className="mb-1 block text-[11px] font-medium text-zinc-600">显示名（可选）</label>
                <input
                  id="add-member-display-name"
                  type="text"
                  value={addDisplayName}
                  onChange={event => setAddDisplayName(event.target.value)}
                  placeholder="默认与用户名一致"
                  maxLength={100}
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-800 placeholder:text-zinc-400 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
                />
              </div>
              <div>
                <label htmlFor="add-member-real-name" className="mb-1 block text-[11px] font-medium text-zinc-600">真实姓名（可选）</label>
                <input
                  id="add-member-real-name"
                  type="text"
                  value={addRealName}
                  onChange={event => setAddRealName(event.target.value)}
                  placeholder="用于合同与报价出具人"
                  maxLength={100}
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-800 placeholder:text-zinc-400 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="add-member-role" className="mb-1 block text-[11px] font-medium text-zinc-600">角色</label>
                <select
                  id="add-member-role"
                  value={addRole}
                  onChange={event => setAddRole(event.target.value === "admin" ? "admin" : "user")}
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-800 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
                >
                  <option value="user">成员（默认，最小权限）</option>
                  <option value="admin">管理员（拥有全部权限）</option>
                </select>
              </div>
              <div>
                <label htmlFor="add-member-password" className="mb-1 block text-[11px] font-medium text-zinc-600">
                  {addRole === "admin" ? "初始登录密码（必填）" : "本地初始密码（可选）"}
                </label>
                <input
                  id="add-member-password"
                  type="password"
                  value={addPassword}
                  onChange={event => setAddPassword(event.target.value)}
                  autoComplete="new-password"
                  placeholder={addRole === "admin" ? "管理员必须可登录" : "留空则只建立映射"}
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-800 placeholder:text-zinc-400 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
                />
              </div>
            </div>

            {addPasswordProblem ? (
              <p className="text-[11px] leading-4 text-red-600">{addPasswordProblem}</p>
            ) : (
              <p className="text-[11px] leading-4 text-zinc-400">
                {PASSWORD_HINT}
                {addRole === "admin"
                  ? " 管理员必须设置本地初始密码，首次登录后修改。"
                  : addPassword
                    ? " 将同时设置本地临时密码，首次登录必须修改。"
                    : " 留空则只建立映射：当前未接入 Keycloak SSO，该成员暂时无法登录，可用「重置密码」为其开通本地密码。"}
              </p>
            )}

            {addRole === "user" ? (
              <div className="space-y-2">
                <p className="text-[11px] font-medium text-zinc-500">业务授权（默认不授予，保持最小权限）</p>
                {PERMISSION_CATALOG.map(item => (
                  <label
                    key={item.key}
                    className={cn(
                      "flex items-start gap-3 rounded-xl border p-3 transition-colors",
                      addPermissions.has(item.key) ? "border-red-200 bg-red-50/40" : "border-zinc-200 bg-white",
                      "cursor-pointer hover:border-red-200/80",
                    )}
                  >
                    <Checkbox
                      checked={addPermissions.has(item.key)}
                      onCheckedChange={() => toggleAddPermission(item.key)}
                      className="mt-0.5 border-zinc-300 data-[state=checked]:border-red-600 data-[state=checked]:bg-red-600"
                    />
                    <span className="min-w-0">
                      <span className="text-[12px] font-medium text-zinc-900">{item.label}</span>
                      <span className="mt-0.5 block text-[11px] leading-4 text-zinc-500">{item.description}</span>
                    </span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-[11px] leading-4 text-zinc-500">
                管理员默认拥有全部业务权限，无需单独授权。
              </p>
            )}

            <label className="flex items-start gap-2.5 rounded-xl border border-zinc-200 bg-zinc-50/60 p-3 cursor-pointer">
              <Checkbox
                checked={addConfirmedInKeycloak}
                onCheckedChange={checked => setAddConfirmedInKeycloak(checked === true)}
                className="mt-0.5 border-zinc-300 data-[state=checked]:border-red-600 data-[state=checked]:bg-red-600"
              />
              <span className="text-[11px] leading-4 text-zinc-600">
                我已在 Keycloak 中确认该用户名存在，并知悉需在本系统单独开通/停用本地登录（在 Keycloak 停用或改密不会自动撤销本系统访问）。
              </span>
            </label>

            {addError && (
              <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] leading-4 text-red-700">{addError}</p>
            )}
          </div>

          <DialogFooter className="mt-1 flex-col gap-2 border-t border-zinc-100 pt-4 sm:flex-row sm:justify-end">
            <Button variant="outline" className="w-full sm:w-auto" onClick={closeAddMember} disabled={createMemberMut.isPending}>
              取消
            </Button>
            <Button
              className="w-full sm:w-auto"
              onClick={submitAddMember}
              disabled={addSubmitDisabled}
            >
              {createMemberMut.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              确认添加
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 重置密码：走统一弹窗规范（白底圆角、红浅底图标位、统一底部按钮） */}
      <Dialog open={resetTarget !== null} onOpenChange={(open: boolean) => { if (!open) { setResetTarget(null); setNewPassword(""); } }}>
        <DialogContent className="gap-5 rounded-2xl border-zinc-200 bg-white p-5 shadow-[0_24px_64px_-32px_rgba(24,24,27,0.45)] sm:max-w-md sm:p-6">
          <DialogHeader className="gap-2">
            <DialogTitle className="flex flex-wrap items-center gap-2.5 text-[16px] font-semibold leading-6 tracking-[-0.01em] text-zinc-900">
              <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
                <KeyRound className="size-3.5" strokeWidth={1.75} />
              </span>
              重置密码
            </DialogTitle>
            <DialogDescription className="text-[12px] leading-5 text-zinc-500 sm:pl-[38px]">
              请核对账号 ID <strong>{resetTarget?.id}</strong> 和用户名「<bdi className="whitespace-pre-wrap break-all font-mono">{resetTarget?.username}</bdi>」。
              {resetTarget?.realName && <span className="break-all">实名为「{resetTarget.realName}」。</span>}
              设置临时密码后旧会话和个人令牌将失效，下次登录必须改密。此操作不改变外部账号密码。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-xs text-zinc-700">
              <input type="checkbox" checked={identityChecked} onChange={e => setIdentityChecked(e.target.checked)} />
              已独立核实本人身份，将通过私密渠道交付临时密码
            </label>
            <label htmlFor="user-admin-new-password" className="text-[11px] font-medium text-zinc-500">临时密码</label>
            <input
              id="user-admin-new-password"
              type="password"
              value={newPassword}
              onChange={event => setNewPassword(event.target.value)}
              autoComplete="new-password"
              placeholder="输入临时密码"
              className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-800 placeholder:text-zinc-400 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
            />
            {resetProblem && <p className="text-[11px] leading-4 text-red-600">{resetProblem}</p>}
            <p className="text-[11px] leading-4 text-zinc-400">{PASSWORD_HINT}</p>
          </div>
          <DialogFooter className="mt-1 flex-col gap-2 border-t border-zinc-100 pt-4 sm:flex-row sm:justify-end">
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => { setResetTarget(null); setNewPassword(""); }}>
              取消
            </Button>
            <Button
              className="w-full sm:w-auto"
              onClick={() => { if (resetTarget) resetPwMut.mutate({ id: resetTarget.id, newPassword }); }}
              disabled={resetDisabled || !resetTarget || !identityChecked}
            >
              {resetPwMut.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              确认重置
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 设置真实姓名：用于后续合同、报价出具人与法定签署规范引入 */}
      <Dialog open={realNameTarget !== null} onOpenChange={(open: boolean) => { if (!open) { setRealNameTarget(null); setRealNameInput(""); } }}>
        <DialogContent className="gap-5 rounded-2xl border-zinc-200 bg-white p-5 shadow-[0_24px_64px_-32px_rgba(24,24,27,0.45)] sm:max-w-md sm:p-6">
          <DialogHeader className="gap-2">
            <DialogTitle className="flex flex-wrap items-center gap-2.5 text-[16px] font-semibold leading-6 tracking-[-0.01em] text-zinc-900">
              <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
                <FileText className="size-3.5" strokeWidth={1.75} />
              </span>
              设置真实姓名
            </DialogTitle>
            <DialogDescription className="text-[12px] leading-5 text-zinc-500 sm:pl-[38px]">
              为「@{realNameTarget?.username}」配置真实法定姓名。后续生成的合同出具人、报价经办人等关键单据将自动引入此名称。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label htmlFor="user-admin-realname" className="text-[11px] font-medium text-zinc-600 block mb-1">
                真实姓名（合同与报价法定签署/出具人）
              </label>
              <input
                id="user-admin-realname"
                type="text"
                value={realNameInput}
                onChange={event => setRealNameInput(event.target.value)}
                placeholder="如：葛佳琪 / 黄天蛟 / 张三"
                maxLength={50}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-800 placeholder:text-zinc-400 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
              />
            </div>
            <p className="text-[11px] leading-4 text-zinc-400">
              保存后，系统在所有报价单、合同及对外导出文件中将优先采用此真实姓名，替换系统登录用户名与普通昵称。
            </p>
          </div>
          <DialogFooter className="mt-1 flex-col gap-2 border-t border-zinc-100 pt-4 sm:flex-row sm:justify-end">
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => { setRealNameTarget(null); setRealNameInput(""); }}>
              取消
            </Button>
            <Button
              className="w-full sm:w-auto bg-red-600 hover:bg-red-700 text-white shadow-xs"
              onClick={() => {
                if (realNameTarget) {
                  setRealNameMut.mutate({ id: realNameTarget.id, realName: realNameInput });
                }
              }}
              disabled={setRealNameMut.isPending || !realNameTarget}
            >
              {setRealNameMut.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              保存姓名
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
