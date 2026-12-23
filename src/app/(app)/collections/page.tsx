import { listAllCollections } from "@/modules/media-collection/service";
import { CollectionList } from "./collection-list";

// 列表随写入变化，且页面在登录后才可访问。
export const dynamic = "force-dynamic";

/**
 * 资源夹列表（AC-14-1.3 ~ 1.10）。
 *
 * 页面只取数：全量资源夹（含派生状态与封面）。搜索、排序与每页 12 个的分页在
 * `CollectionList` 里，页码文案与边界禁用态只有一处口径。
 */
export default async function CollectionsPage() {
  const collections = await listAllCollections();
  return <CollectionList collections={collections} />;
}
