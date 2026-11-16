/** 报价单/合同文档默认的乙方（公司）信息与类型：从 QuoteSheetDocument 拆出，
 * 让组件文件只导出组件（react-refresh 规则），同时便于导出模块复用。 */
export type SheetCompanyProfile = {
  fullName: string;
  website: string;
  defaultOwnerPhone: string;
  defaultOwnerEmail: string;
};

export const DEFAULT_SHEET_COMPANY: SheetCompanyProfile = {
  fullName: "北京神州鲲泰信息技术有限公司 · FDE 技术交付中心",
  website: "fde.shenzhoukuntai.com",
  defaultOwnerPhone: "",
  defaultOwnerEmail: "",
};
