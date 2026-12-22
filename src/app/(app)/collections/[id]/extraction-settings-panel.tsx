"use client";

import { ErrorState } from "@/components/ui/ErrorState";
import { Panel } from "@/components/ui/Panel";
import { buttonClass, LABEL_CLASS, TEXTAREA_CLASS } from "@/components/ui/styles";
import { EXTRACTION_CATEGORIES } from "@/modules/extraction/categories";
import { LIBRARY_COPY } from "@/modules/extraction/constants";
import { COLLECTION_COPY } from "@/modules/media-collection/constants";
import type { CollectionDetailView } from "@/modules/media-collection/service";

/**
 * 右栏「提取设置」与它下面的「来源信息」（MKACG-974 范围 4）。
 *
 * 类别是**固定两类**（图案 / 纹理），界面只做说明、不给勾选框：
 * 每类都要走完判定，结果卡才是「两类产出并排」（AC-14-5.5）。
 *
 * 「提取要求」已随两段式提取删除（ADR 0014 第 4 节）：融合怎么做由提示词固定，
 * 新流程没有这个选择项。
 */
export interface SettingsColumnProps {
  collection: CollectionDetailView;
  extraPrompt: string;
  onExtraPromptChange(value: string): void;
  submitting: boolean;
  canSubmit: boolean;
  error: string | null;
  onSubmit(): void;
}

export function SettingsColumn({
  collection,
  extraPrompt,
  onExtraPromptChange,
  submitting,
  canSubmit,
  error,
  onSubmit,
}: SettingsColumnProps) {
  return (
    <div className="flex flex-col gap-4 min-[1240px]:h-full min-[1240px]:min-h-0">
      <Panel
        testId="panel-settings"
        title={LIBRARY_COPY.settingsPanelTitle}
        className="min-[1240px]:flex min-[1240px]:min-h-0 min-[1240px]:flex-1 min-[1240px]:flex-col"
        bodyClassName="min-[1240px]:min-h-0 min-[1240px]:flex-1 min-[1240px]:overflow-y-auto"
        actions={
          <button
            type="button"
            data-testid="extract-submit"
            onClick={onSubmit}
            disabled={!canSubmit}
            className={buttonClass({ variant: "primary", size: "sm" })}
          >
            {submitting ? LIBRARY_COPY.submittingLabel : LIBRARY_COPY.oneClickExtract}
          </button>
        }
      >
        <div className="space-y-4">
          {error ? <ErrorState message={error} /> : null}

          <label className="block space-y-1.5">
            <span className={LABEL_CLASS}>{LIBRARY_COPY.extraPromptLabel}</span>
            <textarea
              data-testid="extra-prompt"
              rows={2}
              value={extraPrompt}
              placeholder={LIBRARY_COPY.extraPromptPlaceholder}
              onChange={(event) => onExtraPromptChange(event.target.value)}
              className={TEXTAREA_CLASS}
            />
          </label>

          <div className="space-y-1.5">
            <p className={LABEL_CLASS}>{LIBRARY_COPY.fixedCategoriesLabel}</p>
            {/* 这段文案直接给用户看，只有 `description`（界面说明），不含提示词工程术语（AC-PROMPT-6）。 */}
            <ul className="space-y-1" data-testid="fixed-categories">
              {EXTRACTION_CATEGORIES.map((category) => (
                <li key={category.value} className="text-caption text-ink-tertiary">
                  <span className="block text-body text-ink-secondary">{category.label}</span>
                  {category.description}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Panel>

      <Panel testId="panel-source-info" title={COLLECTION_COPY.sourceSection} className="shrink-0">
        <dl className="text-body">
          <SourceRow label="来源平台" value={collection.platform} />
          <SourceRow label="来源链接" value={collection.sourceUrl} />
          <SourceRow label="原始标题" value={collection.sourceTitle} />
          <SourceRow label="原始文案" value={collection.sourceBody} />
        </dl>
      </Panel>
    </div>
  );
}

function SourceRow({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex gap-3 border-b border-line py-2 last:border-b-0">
      <dt className="w-20 shrink-0 text-ink-tertiary">{label}</dt>
      <dd className="min-w-0 whitespace-pre-wrap break-words text-ink">
        {value ?? COLLECTION_COPY.notFoundSource}
      </dd>
    </div>
  );
}
