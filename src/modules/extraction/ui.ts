/**
 * 三步提取流程与提取记录的界面文案（AGENTS.md 硬性规则 1：文案集中在这里）。
 *
 * 与 `constants.ts` 分开：那一份是接口与业务口径（状态、错误码、上限），
 * 这一份只服务「资源夹详情 → 三步提取 → 提取记录」这条界面路径。
 */
export const EXTRACTION_UI_COPY = {
  /** 三步的标题（步骤条）。 */
  stepTitles: ["确认这次要用的图", "融合成平面图", "图案与纹理"] as const,
  stepsLabel: "提取进度",

  /** 第一步：选图。 */
  step1Title: "这次要用的照片",
  step1Back: "回资源夹",
  step1Selected: (count: number) => `已选 ${count} 张`,
  step1Hint: (total: number, selected: number) =>
    total > 5
      ? `夹里共 ${total} 张，这次最多带 5 张（已选 ${selected}）`
      : `取自当前资源夹，2 到 5 张（已选 ${selected}）`,
  step1HintSuffix: " · 确认后开始融合",
  step1MaxHint: "最多 5 张，先去掉一张",
  step1Start: "开始融合",
  step1StartReason: "至少 2 张才能开始融合",
  step1Empty: "这个夹里还没有照片。回资源夹先从资源库添加几张。",

  /** 第二步：融合。 */
  step2Title: "融合成一张平面图",
  step2Hint: "先读图再重绘，产物是一张去掉透视的俯视图",
  step2Sources: "选中的原图",
  step2Flat: "平面图",
  step2Idle: "未开始",
  step2Running: "进行中",
  step2Done: "已完成",
  step2IdleTitle: "还没有开始",
  step2IdleBody: "点下面的按钮，先由视觉模型读出这张桌垫的样子，再按描述重绘",
  step2Note: "融合后会得到一张俯视平面图，图案和纹理都从它里面取",
  step2Back: "回上一步改图",
  step2Refuse: "重新融合",
  step2ToDerive: "提取图案与纹理",
  /** 三个阶段的名称与说明：进度条与阶段条共用一份。 */
  phases: ["读图", "写成描述", "重绘平面图"] as const,
  phaseBodies: [
    "视觉模型在看这几张照片里是什么",
    "把看到的样子写成一段描述",
    "按描述重绘一张没有透视的俯视平面图",
  ] as const,
  phaseRunning: (phase: string) => `${phase}…`,

  /** 第三步：产物。 */
  step3Bar: "平面图已就绪，下面是从它取出的两个可四方连续素材",
  step3Back: "回上一步",
  step3Finish: "完成，存为记录",
  productLabel: "产物",
  tileLabel: "3×3 平铺",
  seamLabel: (value: string) => `接缝 ${value}`,
  seamPass: "四方连续通过",
  seamFail: "四方连续不通过",
  seamMetric: (value: string, threshold: string) =>
    `接缝落差 ${value} / 阈值 ${threshold}（按像素实算）`,
  skipTitle: "这张平面图里没有印刷图案",
  skipBody: "视觉判定为「不存在」，没有发起生图，避免生成一张不存在的图案",
  skipBadge: "未生成",
  skipMetric: "这一类按设计跳过",
  reExtract: "重新提取",
  download: "下载 PNG",
  downloadToast: (label: string) => `已下载「${label}」PNG（就是页面里这张）`,
  viewBig: "查看大图",
  close: "关闭",
  emptyProducts: "还没有产物。融合完成后会在这里显示图案与纹理。",
  processing: "处理中",
  waiting: "等待中",
  failedTitle: "这一类没能出图",

  /* 记录行的状态文案（AC-14-6.4）：按每类实际结果生成，记录行必须与详情一致。 */
  recordStatusPass: "四方连续均通过",
  /** 出图了但四方连续没有通过：点名是哪几类。 */
  recordStatusSeamFail: (labels: string) => `${labels}四方连续不通过`,
  /** 出图了但没做过四方连续判定：不当作通过。 */
  recordStatusSeamUnknown: (labels: string) => `${labels}四方连续未判定`,
  recordStatusFailed: "有失败项",
  recordStatusPending: "进行中",
  recordStatusSkipped: (skipped: string, passed: string) => `${skipped}跳过 · ${passed}通过`,
  recordStatusSkippedOnly: (skipped: string) => `${skipped}跳过 · 其余未提取`,
  /** 全部类别都被判定为不存在（不写死类别数量）。 */
  recordStatusAllSkipped: "全部跳过",
} as const;
