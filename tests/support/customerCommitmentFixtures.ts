const seedMarker = "material-commitment-seed-v1";
const reviewMarker = "material-commitment-review-v1";

const seedCommitments = [
  { content: "发送验收清单", dueDate: "2026-12-20", quote: "首次讨论中客户承诺十二月二十日发送验收清单。" },
  { content: "提供联调计划", dueDate: null, quote: "首次讨论中客户承诺提供联调计划，日期稍后确认。" },
  { content: "安排培训", dueDate: "2026-12-21", quote: "首次讨论中客户承诺十二月二十一日安排培训。" },
];
const reviewCommitments = [
  { content: "发送验收清单", dueDate: "2026-12-20", quote: "第二次讨论确认客户仍在十二月二十日发送验收清单。" },
  { content: "提供联调计划", dueDate: "2026-12-25", quote: "第二次讨论明确客户将在十二月二十五日提供联调计划。" },
  { content: "安排培训", dueDate: "2026-12-28", quote: "第二次讨论将客户安排培训的日期改为十二月二十八日。" },
  { content: "准备部署手册", dueDate: "2026-12-30", quote: "第二次讨论新增客户十二月三十日准备部署手册的承诺。" },
];

export const seedCommitmentFixture = {
  marker: seedMarker,
  customerSnapshot: "首轮待人工采纳的三条合成承诺",
  commitments: seedCommitments,
  content: [seedMarker, ...seedCommitments.map(item => item.quote)].join("\n"),
};

export const reviewCommitmentFixture = {
  marker: reviewMarker,
  customerSnapshot: "第二轮新旧承诺逐项核对",
  commitments: reviewCommitments,
  content: [reviewMarker, ...reviewCommitments.map(item => item.quote)].join("\n"),
};

export const ownerPreviewFixture = {
  marker: "material-owner-preview-v1",
  content: "发送验收清单",
  dueDate: "2026-12-25",
  quote: "本轮拟改为我方十二月二十五日发送验收清单，待人工核对。",
  addition: "准备独立预览材料",
  additionQuote: "客户另承诺十二月三十日准备独立预览材料。",
};
