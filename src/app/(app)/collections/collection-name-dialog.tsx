"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { fetchJson } from "@/components/api";
import { buttonClass, dialogClass, INPUT_CLASS, LABEL_CLASS, OVERLAY_CLASS } from "@/components/ui/styles";
import { useToast } from "@/components/ui/Toast";
import { COLLECTION_UI_COPY } from "@/modules/media-collection/ui";

/**
 * 新建 / 重命名资源夹的轻量弹窗（原型 `#mask`）。
 *
 * 只改名字：来源信息与图片走「编辑」弹窗（`collection-dialog.tsx`）。
 * 名称校验在提交前给出可读原因（空、超长），不把用户引到接口错误上。
 * 重名不在这里拦：库与接口都没有唯一约束，拦了反而与其它入口的规则不一致。
 */
export interface CollectionNameDialogProps {
  /** 要改名的资源夹 id。 */
  collectionId: string;
  /** 当前名称。 */
  initialName: string;
  /**
   * 当前来源字段。改名走 `PATCH /api/collections/[id]`，它是「整组字段」语义
   * （缺的字段写成 null），所以这里要把其余字段原样带回去，不能只提交名称。
   */
  source: {
    platform: string;
    sourceUrl: string;
    sourceTitle: string;
    sourceBody: string;
  };
  trigger: (open: () => void) => React.ReactNode;
}

export function CollectionNameDialog({
  collectionId,
  initialName,
  source,
  trigger,
}: CollectionNameDialogProps) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();

  /** 打开时把名称与错误重置成这次要编辑的值：状态只在事件里改，不在 effect 里改。 */
  function openDialog(): void {
    setName(initialName);
    setError(null);
    setOpen(true);
  }

  function validate(value: string): string | null {
    const trimmed = value.trim();
    if (!trimmed) return COLLECTION_UI_COPY.nameRequired;
    if (trimmed.length > 30) return COLLECTION_UI_COPY.nameTooLong;
    return null;
  }

  async function submit(): Promise<void> {
    const message = validate(name);
    if (message) {
      setError(message);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const trimmed = name.trim();
      await fetchJson(`/api/collections/${collectionId}`, {
        method: "PATCH",
        body: JSON.stringify({ ...source, name: trimmed }),
      });
      toast.show(COLLECTION_UI_COPY.renamedToast(trimmed), { tone: "success" });
      setOpen(false);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : COLLECTION_UI_COPY.nameRequired);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {trigger(openDialog)}
      {open ? (
        <div
          className={OVERLAY_CLASS}
          data-testid="collection-rename-overlay"
          onClick={() => setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            data-testid="collection-rename-dialog"
            className={dialogClass({ width: "md" })}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="space-y-1">
              <h2 id={titleId} className="text-heading font-semibold text-ink">
                {COLLECTION_UI_COPY.renameDialogTitle}
              </h2>
              <p className="text-footnote text-ink-tertiary">
                {COLLECTION_UI_COPY.renameDialogDesc}
              </p>
            </div>

            <label className="block space-y-1.5">
              <span className={LABEL_CLASS}>{COLLECTION_UI_COPY.nameLabel}</span>
              <input
                autoFocus
                data-testid="collection-rename-input"
                value={name}
                maxLength={30}
                placeholder={COLLECTION_UI_COPY.namePlaceholder}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void submit();
                  }
                  if (event.key === "Escape") setOpen(false);
                }}
                className={INPUT_CLASS}
              />
            </label>

            {error ? (
              <p role="alert" data-testid="collection-rename-error" className="text-footnote text-danger">
                {error}
              </p>
            ) : null}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                data-testid="collection-rename-cancel"
                onClick={() => setOpen(false)}
                className={buttonClass({ variant: "ghost", size: "sm" })}
              >
                {COLLECTION_UI_COPY.cancelAction}
              </button>
              <button
                type="button"
                data-testid="collection-rename-submit"
                disabled={busy}
                onClick={() => void submit()}
                className={buttonClass({ variant: "primary", size: "sm" })}
              >
                {COLLECTION_UI_COPY.renameSubmit}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
