import { route } from "@/lib/http";
import { requireUser } from "@/modules/auth/service";
import { getRunFlatImage } from "@/modules/extraction/service";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ runId: string }>;
}

/**
 * 鉴权读取一条提取运行的融合平面图（ADR 0014 第 2 节）。
 * 平面图不是素材，没有 `library_asset` 行，因此单独一条路由；与素材图片同一约定：
 * 先校验会话再按记录找文件，只允许私有缓存。
 */
export const GET = route<Context>(async (_request, context) => {
  await requireUser();

  const { runId } = await context.params;
  const image = await getRunFlatImage(runId);

  return new Response(new Uint8Array(image.bytes), {
    headers: {
      "content-type": image.mimeType,
      "content-length": String(image.bytes.byteLength),
      "cache-control": "private, max-age=300",
    },
  });
});
