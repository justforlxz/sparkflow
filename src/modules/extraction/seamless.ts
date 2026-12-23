/**
 * 四方连续（seamless tiling）判定（ADR 0014 第 2 节「四方连续判定」、验收用例 AC-14-7）。
 *
 * 判定必须读产物本身的像素，不许用常量或估算：一个不能平铺的图案对用户是废品，
 * 而这个结论要能在合并前被自动拦住。
 *
 * 核心是纯函数 `evaluateSeam(pixels, …)`，不依赖 sharp，可以直接用构造出的像素做单测。
 * 解码那一层（`evaluateSeamOfFile` / `evaluateSeamOfBuffer`）才用到 sharp。
 */

import sharp from "sharp";

import { AppError } from "@/lib/errors";
import { SEAM_THRESHOLD } from "./seamless-threshold";

export { SEAM_THRESHOLD };

/** 基准的下限：全纯色图内部相邻差为 0，除法会炸，也容易把噪声放大成误判。 */
const BASE_FLOOR = 4;

/** 求基准时采样的行间隔；接缝本身逐行全算，不受影响。 */
const BASE_ROW_STEP = 4;

export interface SeamResult {
  /**
   * 接缝落差 ÷ 基准，保留一位小数，**只用于展示**。
   * 是否可平铺看 `pass`，不能用这个取整值反推。
   */
  score: number;
  pass: boolean;
}

/** 像素缓冲的最小形状：RGBA 或 RGB 交错排列。 */
export interface RawPixels {
  data: Uint8Array | Buffer;
  width: number;
  height: number;
  channels: number;
}

/**
 * 计算接缝落差比值。
 *
 * - 接缝落差：首列与末列逐行色差的平均、首行与末行逐列色差的平均，取较大者；
 * - 基准：图内相邻像素色差的 99 分位。**不用平均值** —— 棋盘这类大色块图案内部平均差接近 0，
 *   用平均值会把本来能拼的图判成不通过；
 * - 比值 = 接缝落差 ÷ 基准。
 */
export function evaluateSeam(pixels: RawPixels): SeamResult {
  const { data, width, height, channels } = pixels;
  if (width < 2 || height < 2) {
    throw AppError.validationFailed("图片至少要 2×2 才能判定接缝", {
      code: "IMAGE_TOO_SMALL",
      width,
      height,
    });
  }
  const expected = width * height * channels;
  if (data.length < expected) {
    throw AppError.validationFailed("像素数据长度与尺寸不符", {
      code: "PIXEL_LENGTH_MISMATCH",
      expected,
      actual: data.length,
    });
  }

  const diffAt = (a: number, b: number): number => {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += Math.abs(data[a + c] - data[b + c]);
    return sum / channels;
  };
  const indexOf = (x: number, y: number): number => (y * width + x) * channels;

  // 竖直接缝：右边缘与左边缘的逐行色差。
  let vertical = 0;
  for (let y = 0; y < height; y++) {
    vertical += diffAt(indexOf(0, y), indexOf(width - 1, y));
  }
  vertical /= height;

  // 水平接缝：下边缘与上边缘的逐列色差。
  let horizontal = 0;
  for (let x = 0; x < width; x++) {
    horizontal += diffAt(indexOf(x, 0), indexOf(x, height - 1));
  }
  horizontal /= width;

  const seam = Math.max(vertical, horizontal);

  // 基准：图内相邻像素色差的 99 分位（逐像素采样行，避免抽样跳过色块边界）。
  const inner: number[] = [];
  for (let y = 0; y < height; y += BASE_ROW_STEP) {
    for (let x = 0; x < width - 1; x++) {
      inner.push(diffAt(indexOf(x, y), indexOf(x + 1, y)));
    }
  }
  inner.sort((a, b) => a - b);
  const percentile =
    inner.length === 0 ? 0 : inner[Math.min(inner.length - 1, Math.floor(inner.length * 0.99))];
  const base = Math.max(percentile, BASE_FLOOR);

  const ratio = seam / base;
  // 判定用未取整的原始比值：取整只是展示，不参与比较。
  // 先取整再比较会让落在 (4.0, 4.05) 的比值被舍成 4.0 而误判为可平铺。
  const score = Math.round(ratio * 10) / 10;
  return { score, pass: ratio <= SEAM_THRESHOLD };
}

/** 判定前的解码上限（像素）：缩放只为控制计算量，不影响接缝性质。 */
const SEAM_DECODE_EDGE = 512;

/** 把任意图片（路径或字节）解成判定用的像素。 */
async function decodeSeamPixels(source: Buffer | string): Promise<RawPixels> {
  const { data, info } = await sharp(source)
    .resize(SEAM_DECODE_EDGE, SEAM_DECODE_EDGE, { fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return { data, width: info.width, height: info.height, channels: info.channels };
}

/** 从图片文件判定。 */
export async function evaluateSeamOfFile(filePath: string): Promise<SeamResult> {
  return evaluateSeam(await decodeSeamPixels(filePath));
}

/**
 * 从内存里的图片字节判定：派生阶段的产物还没落盘，只能读字节（AC-14-7.6）。
 * 与 `evaluateSeamOfFile` 共用同一条解码路径与同一个纯函数，判定口径只有一份。
 */
export async function evaluateSeamOfBuffer(bytes: Buffer): Promise<SeamResult> {
  return evaluateSeam(await decodeSeamPixels(bytes));
}
