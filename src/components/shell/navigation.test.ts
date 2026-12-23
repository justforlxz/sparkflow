import { describe, expect, it } from "vitest";
import { NAV_ITEMS, isNavActive } from "./navigation";

/**
 * 侧栏导航登记表（docs/prd/09 MUST 1、AC-14-1.1）。
 * ADR 0014 之后只剩两个入口：资源库（总资源库照片池）与资源夹；设置从侧栏底部进入。
 */
describe("侧栏导航", () => {
  it("恰好两个导航项：资源库、资源夹（AC-14-1.1）", () => {
    expect(NAV_ITEMS.map((item) => item.label)).toEqual(["资源库", "资源夹"]);
  });

  it("两个导航项指向两个互不相同的路由", () => {
    const hrefs = NAV_ITEMS.map((item) => item.href);
    expect(hrefs).toEqual(["/", "/collections"]);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("两项都带计数，且取自统计接口（AC-14-1.2）", () => {
    const badges = Object.fromEntries(NAV_ITEMS.map((item) => [item.key, item.badge]));
    expect(badges).toEqual({
      library: "pool",
      collections: "collections",
    });
  });

  it("当前项按路径判定：首页只匹配自己，其余匹配子路径", () => {
    expect(isNavActive("/", "/")).toBe(true);
    expect(isNavActive("/", "/collections")).toBe(false);
    expect(isNavActive("/collections", "/collections")).toBe(true);
    expect(isNavActive("/collections", "/collections/abc")).toBe(true);
    expect(isNavActive("/collections", "/settings")).toBe(false);
    // 前缀相同但不是子路径：不能高亮成别的项。
    expect(isNavActive("/collections", "/collectionsx")).toBe(false);
  });
});
