import { okResponse, route } from "@/lib/http";
import { requireUser } from "@/modules/auth/service";
import { deleteExtractionRun } from "@/modules/extraction/service";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string; runId: string }>;
}

/**
 * `DELETE /api/collections/[id]/extractions/[runId]`：删除一条提取记录。
 * 运行、条目与素材由外键级联删除，磁盘上的素材与平面图一并清理（AC-14-10.4）。
 */
export const DELETE = route<Context>(async (_request, context) => {
  await requireUser();

  const { id, runId } = await context.params;
  await deleteExtractionRun(runId, id);
  return okResponse({ id: runId });
});
