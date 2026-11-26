import { GameIcon } from '@/components/icons/GameIcon';
import { presetIconSvg } from '@/components/icons/presetIcons';
import type { WorkspaceFrameNavItem } from './WorkspaceFrame';

/** 导航图标：与 lucide 图标同接口（只接收 className），颜色继承导航项文字色。 */
export function navGlyph(svg: string) {
  return function NavGlyph({ className }: { className?: string }) {
    return <GameIcon svg={svg} size={18} className={className} />;
  };
}

export type AppNavItem = WorkspaceFrameNavItem & { projectFeature?: boolean; adminOnly?: boolean };

export function buildNavItems(assetCenterUrl: string): AppNavItem[] {
  return [
    { path: '/dashboard', label: '工作台', icon: navGlyph(presetIconSvg.dashboard) },
    { path: '/projects', label: '项目', icon: navGlyph(presetIconSvg.projects), projectFeature: true },
    { path: '/quotes', label: '报价', icon: navGlyph(presetIconSvg.quotes) },
    { path: '/contracts', label: '合同', icon: navGlyph(presetIconSvg.contracts) },
    { path: '/my-tasks', label: '我的任务', icon: navGlyph(presetIconSvg.myTasks) },
    { path: '/assets', label: '资产中心', icon: navGlyph(presetIconSvg.assets), externalUrl: assetCenterUrl, externalLabel: '外部应用' },
    { path: '/weekly-report', label: '周报', icon: navGlyph(presetIconSvg.weeklyReport) },
    { path: '/customers', label: '客户总览', icon: navGlyph(presetIconSvg.customers) },
    { path: '/staff', label: '人员资源库', icon: navGlyph(presetIconSvg.staff), adminOnly: true },
    { path: '/scenarios', label: '场景机会库', icon: navGlyph(presetIconSvg.scenarios) },
    { path: '/talk-tracks', label: '话术库', icon: navGlyph(presetIconSvg.talkTracks) },
    { path: '/faq', label: 'FAQ中心', icon: navGlyph(presetIconSvg.faq) },
    { path: '/search', label: '全局搜索', icon: navGlyph(presetIconSvg.search) },
    { path: '/process-recording', label: '知识包生成', icon: navGlyph(presetIconSvg.knowledgePack) },
    { path: '/icons', label: '图标库', icon: navGlyph(presetIconSvg.iconLibrary) },
  ];
}

/** 按角色与特性开关过滤侧边导航：adminOnly 项仅管理员可见。 */
export function visibleNavItemsFor(items: AppNavItem[], isAdmin: boolean, projectSpace: boolean): AppNavItem[] {
  return items.filter(item => (!item.adminOnly || isAdmin) && (!item.projectFeature || projectSpace));
}
