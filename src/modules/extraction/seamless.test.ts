/**
 * AC-14-7 四方连续判定：纯函数，读真实像素。
 *
 * 这一组用例的作用是证明判定真的读了像素：能用构造出来的图把「可拼」与「不可拼」分开，
 * 并且对同一尺寸、不同内容的图给出不同结论（防止写成常量）。
 */

import { describe, expect, it } from "vitest";

import { AppError } from "@/lib/errors";

import { evaluateSeam, SEAM_THRESHOLD, type RawPixels } from "./seamless";

type Rgb = [number, number, number];

function makeImage(width: number, height: number, at: (x: number, y: number) => Rgb): RawPixels {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = at(x, y);
      const i = (y * width + x) * 3;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }
  return { data, width, height, channels: 3 };
}

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

describe("AC-14-7 四方连续判定", () => {
  it("AC-14-7.1 周期条纹（能拼）判定通过", () => {
    const period = 8;
    const img = makeImage(64, 64, (x) => {
      const v = (x % period) < period / 2 ? 40 : 220;
      return [v, v, v];
    });

    const result = evaluateSeam(img);

    expect(result.pass).toBe(true);
    expect(result.score).toBeLessThanOrEqual(SEAM_THRESHOLD);
  });

  it("AC-14-7.2 左右渐变（拼不上）判定不通过", () => {
    const img = makeImage(64, 64, (x) => {
      const v = Math.round((x / 63) * 255);
      return [v, v, v];
    });

    const result = evaluateSeam(img);

    expect(result.pass).toBe(false);
    expect(result.score).toBeGreaterThan(SEAM_THRESHOLD);
  });

  it("AC-14-7.3 棋盘图（内部相邻差很大但能拼）不被误判", () => {
    const cell = 8;
    const img = makeImage(64, 64, (x, y) => {
      const on = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0;
      return on ? WHITE : BLACK;
    });

    const result = evaluateSeam(img);

    expect(result.pass).toBe(true);
  });

  it("AC-14-7.4 不同像素得到不同结论（不是常量）", () => {
    const tileable = makeImage(32, 32, (x) => {
      const v = (x % 8) < 4 ? 30 : 200;
      return [v, v, v];
    });
    const broken = makeImage(32, 32, (x) => {
      const v = Math.round((x / 31) * 255);
      return [v, v, v];
    });

    const a = evaluateSeam(tileable);
    const b = evaluateSeam(broken);

    expect(a.score).not.toBe(b.score);
    expect(a.pass).toBe(true);
    expect(b.pass).toBe(false);
  });

  it("AC-14-7.5 尺寸不足 2×2 抛 IMAGE_TOO_SMALL", () => {
    expect(() => evaluateSeam({ data: Buffer.alloc(3), width: 1, height: 3, channels: 3 }))
      .toThrowError(AppError);

    try {
      evaluateSeam({ data: Buffer.alloc(3), width: 1, height: 3, channels: 3 });
    } catch (error) {
      expect((error as AppError).details?.code).toBe("IMAGE_TOO_SMALL");
    }
  });

  it("AC-14-7.5 像素长度与尺寸不符时抛 PIXEL_LENGTH_MISMATCH", () => {
    try {
      evaluateSeam({ data: Buffer.alloc(10), width: 8, height: 8, channels: 3 });
      throw new Error("应当抛错");
    } catch (error) {
      expect((error as AppError).details?.code).toBe("PIXEL_LENGTH_MISMATCH");
    }
  });

  it("AC-SEAM-1 原始比值落在 (4.0, 4.05) 时判定不通过，score 仍展示为 4", () => {
    // 整幅图是纯色 100，只有最右一列按行抬高：
    // - 内部相邻差只有每采样行末尾那一处，25 个非零样本散在 2975 个样本里，99 分位仍是 0，
    //   基准落到下限 4；
    // - 接缝落差 = (80×48 + 20×49) ÷ 3 ÷ 100 = 16.0666…，原始比值 4.01666…，
    //   保留一位小数的展示值恰好是 4。拿展示值去比较，这张图会被判成可平铺。
    const base: Rgb = [100, 100, 100];
    const img = makeImage(120, 100, (x, y) => {
      if (x !== 119) return base;
      const bump: Rgb = y >= 40 && y < 60 ? [16, 16, 17] : [16, 16, 16];
      return [base[0] + bump[0], base[1] + bump[1], base[2] + bump[2]];
    });

    const result = evaluateSeam(img);

    expect(result.pass).toBe(false);
    expect(result.score).toBe(4);
  });

  it("AC-14-7 纯色图不会因除零得出 NaN", () => {
    const img = makeImage(16, 16, () => [120, 120, 120]);

    const result = evaluateSeam(img);

    expect(Number.isFinite(result.score)).toBe(true);
    expect(result.pass).toBe(true);
  });
});
