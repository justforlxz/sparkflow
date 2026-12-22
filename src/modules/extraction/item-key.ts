/**
 * 提取条目（运行 × 类别）的键：`<extractionRunId>|<category>`。
 *
 * 一份定义两处共用：结果卡算「这一格在跑还是排队」、界面记「哪一格点了重试」。
 * 只由服务端生成的 uuid 与类别 key 拼成，两者都不含 `|`，所以不会撞键。
 */
export function extractionItemKey(extractionRunId: string, category: string): string {
  return `${extractionRunId}|${category}`;
}
