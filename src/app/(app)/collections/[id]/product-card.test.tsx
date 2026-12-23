// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RecordProduct } from "@/modules/extraction/record";
import { SEAM_THRESHOLD } from "@/modules/extraction/seamless-threshold";
import { ProductCard } from "./product-card";

/**
 * 产物卡的 DOM 契约（AC-14-5.5、AC-14-6.3、AC-14-8.2、AC-WM-3、AC-DEL2）。
 *
 * 只锁可见文字、无障碍名称、可用态与回调参数；真实命中（角标盖在缩略图上时鼠标拿到的是谁）
 * 与下载的真实字节由 `tests/e2e/extraction-ui.spec.ts` 在真实 Chromium 里断言。
 */
afterEach(cleanup);

function product(overrides: Partial<RecordProduct> = {}): RecordProduct {
  return {
    category: "pattern",
    label: "图案",
    state: "done",
    asset: {
      id: "asset-1",
      collectionId: "c1",
      extractionRunId: "run-1",
      category: "pattern",
      categoryLabel: "图案",
      fileName: "pattern.png",
      mimeType: "image/png",
      width: 512,
      height: 512,
      url: "/api/files/library/asset-1",
      thumbnailUrl: "/api/files/library/asset-1?w=400",
      watermarkRemoved: true,
      watermarkNote: null,
      seamScore: 1.2,
      seamPass: true,
      createdAt: "2026-11-24T10:01:00.000Z",
    },
    skippedReason: null,
    failureReason: null,
    ...overrides,
  };
}

describe("AC-WM-3 含水印角标", () => {
  it("去了水印的产物不显示角标", () => {
    render(<ProductCard product={product()} onDownload={() => {}} />);
    expect(screen.queryByTestId("library-watermark-badge")).toBeNull();
  });

  it("没去水印时角标可见、可聚焦，原因在 aria-label 与 title 上", () => {
    render(
      <ProductCard
        product={product({
          asset: {
            ...product().asset!,
            watermarkRemoved: false,
            watermarkNote: "主体贴底，裁切会伤到内容",
          },
        })}
        onDownload={() => {}}
      />,
    );

    const badge = screen.getByTestId("library-watermark-badge");
    expect(badge.textContent).toBe("含水印");
    expect(badge.getAttribute("aria-label")).toBe("含水印：主体贴底，裁切会伤到内容");
    expect(badge.getAttribute("title")).toBe("主体贴底，裁切会伤到内容");
    expect(badge.getAttribute("tabindex")).toBe("0");
  });
});

describe("AC-14-6.3 判定为不存在", () => {
  it("写明「视觉判定为不存在」、展示模型原话，且没有下载按钮", () => {
    render(
      <ProductCard
        product={product({ state: "absent", asset: null, skippedReason: "这张平面图上没有印刷图案" })}
        onDownload={() => {}}
      />,
    );

    expect(screen.getByText("视觉判定为「不存在」，没有发起生图，避免生成一张不存在的图案")).toBeTruthy();
    expect(screen.getByTestId("product-skip-reason").textContent).toBe("这张平面图上没有印刷图案");
    expect(screen.queryByTestId("product-download")).toBeNull();
  });
});

describe("AC-14-8.2 四方连续与下载", () => {
  it("不通过时显示结论与实测数值，仍然可以下载", () => {
    render(
      <ProductCard
        product={product({
          asset: { ...product().asset!, seamScore: 12.3, seamPass: false },
        })}
        onDownload={() => {}}
      />,
    );

    const status = screen.getByTestId("product-seam-status");
    expect(status.getAttribute("data-pass")).toBe("false");
    expect(status.textContent).toContain("四方连续不通过");
    expect(status.textContent).toContain("12.3");
    // 期望值由 `seamless-threshold.ts` 的常量拼出来：组件把阈值写死时这条会失败。
    expect(status.textContent).toContain(`阈值 ${SEAM_THRESHOLD.toFixed(1)}`);
    expect(screen.getByTestId("product-download")).toBeTruthy();
  });

  it("下载按钮把这一张产物交回调用方", () => {
    const onDownload = vi.fn();
    render(<ProductCard product={product()} onDownload={onDownload} />);

    fireEvent.click(screen.getByTestId("product-download"));
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(onDownload.mock.calls[0]?.[0]?.asset?.id).toBe("asset-1");
  });
});

describe("AC-DEL2 删除与批量勾选", () => {
  it("传了删除回调才出现「删除素材」，点击把素材 id 交回去", () => {
    const onDeleteAsset = vi.fn();
    render(
      <ProductCard product={product()} onDownload={() => {}} onDeleteAsset={onDeleteAsset} />,
    );

    fireEvent.click(screen.getByTestId("product-delete"));
    expect(onDeleteAsset).toHaveBeenCalledWith("asset-1");
  });

  it("传了勾选回调才出现批量勾选框，勾选把素材 id 交回去", () => {
    const onToggleSelect = vi.fn();
    const { rerender } = render(
      <ProductCard product={product()} onDownload={() => {}} />,
    );
    expect(screen.queryByTestId("product-select")).toBeNull();

    rerender(
      <ProductCard
        product={product()}
        onDownload={() => {}}
        selected={false}
        onToggleSelect={onToggleSelect}
      />,
    );
    fireEvent.click(screen.getByTestId("product-select"));
    expect(onToggleSelect).toHaveBeenCalledWith("asset-1");
  });
});
