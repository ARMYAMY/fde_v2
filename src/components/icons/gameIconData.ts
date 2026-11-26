/**
 * game-icons.net 图标归一化：把单色 SVG 变成“听主题取色”的形式。
 * - 去掉黑底方块（M0 0h512v512H0z）与 badges 的整圆背景，避免遮住图形
 * - 白色填充/描边 → currentColor，颜色完全继承外层 CSS 的 color
 * - 既无 fill 也无 stroke 的形状补 currentColor（真正的图形）
 * - 仅有描边的形状（badges 圆环）保持描边，不补填充
 */
export function normalizeIconSvg(svg: string): string {
  return svg
    .replace(/<path[^>]*d="M0 0h512v512H0z"[^>]*\/>/g, "")
    // upstream 数据缺陷：badges/blank.svg 的 d="MZ" 不是合法路径，去掉以免浏览器报错
    .replace(/<path[^>]*d="MZ"[^>]*\/>/g, "")
    .replace(/<circle(?![^>]*\bfill=)[^>]*\br="128"[^>]*\/>/g, "")
    .replace(/fill="#fff"/gi, 'fill="currentColor"')
    .replace(/fill="white"/gi, 'fill="currentColor"')
    .replace(/stroke="#fff"/gi, 'stroke="currentColor"')
    .replace(/stroke="white"/gi, 'stroke="currentColor"')
    .replace(/<(path|circle|rect|polygon|ellipse)(?![^>]*\bfill=)(?![^>]*\bstroke=)([^>]*)\/>/g, '<$1 fill="currentColor"$2/>');
}

export type GameIconItem = { n: string; a: string; s: string };

/** 图标库数据按需加载一次，页面与选择器共用。数据来自 public/game-icons/icons-data.json。 */
let catalogPromise: Promise<GameIconItem[]> | null = null;
export function loadGameIconCatalog(): Promise<GameIconItem[]> {
  catalogPromise ??= fetch("/game-icons/icons-data.json").then(response => {
    if (!response.ok) throw new Error(`图标库加载失败（HTTP ${response.status}）`);
    return response.json() as Promise<GameIconItem[]>;
  });
  return catalogPromise;
}
