import { MAX_PAGE_SIZE } from "@/modules/media-collection/constants";
import { listAllCollections, listPoolAssets } from "@/modules/media-collection/service";
import { LibraryPool } from "./library-pool";

// 照片池随上传与关联变化，页面在登录后才可访问。
export const dynamic = "force-dynamic";

/**
 * 资源库（总资源库照片池，ADR 0012 第 1 条、AC-14-1.1）。
 *
 * 页面只取数：全部照片（侧栏「资源库」的计数与网格）与全部资源夹（选中托盘的加入目标）。
 * 搜索、选择与上传都在 `LibraryPool` 里；加入资源夹只建关联，不复制文件。
 */
export default async function LibraryPage() {
  const [pool, collections] = await Promise.all([
    listPoolAssets({ page: 1, pageSize: MAX_PAGE_SIZE }),
    listAllCollections(),
  ]);

  return <LibraryPool initialAssets={pool.items} collections={collections} />;
}
