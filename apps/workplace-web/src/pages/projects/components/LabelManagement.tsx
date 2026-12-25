// 프로젝트 설정 페이지의 라벨 관리 섹션.
// 생성은 프로젝트 멤버, 수정·삭제는 OWNER 또는 그 라벨을 만든 사람(WP-394) — 백엔드 가드가 최종 검증하고,
// 화면은 canCreate·라벨별 viewerCanManage 로 버튼을 숨긴다.

import { useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';

import { EmptyState } from '@/components/layout/EmptyState';
import { settingsFieldClass, SettingsSection } from '@/components/layout/SettingsSection';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useSaveSession } from '@/hooks/useSaveSession';
import { busyPrimaryProps, lockedFieldProps, preventHeldEnter } from '@/lib/busyControl';
import { cn } from '@/lib/utils';

import { getLabelIssueCount } from '../../../api/labels';
import { LabelChip } from '../../../components/labels/LabelChip';
import { DeleteConfirmDialog, DeleteImpactNote } from '../../../components/ui/delete-confirm-dialog';
import {
  useCreateLabel,
  useDeleteLabel,
  useLabels,
  useUpdateLabel,
} from '../../../hooks/queries/useLabels';
import { useListFocusRescue } from '../../../hooks/useListFocusRescue';
import { deletionImpactNote } from '../../../lib/deletionImpact';
import { labelNameError, labelRenameError } from '../../../lib/validations/label';
import { type ColorToken, DEFAULT_LABEL_COLOR } from '../../../types/label';
import { useRequiredName } from '../hooks/useRequiredName';
import { ColorTokenPicker, ProjectMetaEditDialog } from './ProjectMetaEditDialog';

// 라벨 행 표식 — 삭제로 빠진 행의 초점을 이어 주는 useListFocusRescue 가 찾는다(WP-3553).
const LABEL_ROW_SELECTOR = '[data-label-row]';

/** 행의 「삭제」 단추(WP-3553) — 손댈 수 없는 라벨은 없어서 null 이고, 그때는 행 자체가 초점을 받는다. */
function labelRowDelete(row: HTMLElement): HTMLElement | null {
  return row.querySelector<HTMLElement>('[data-label-delete]');
}

export function LabelManagement({
  projectKey,
  canCreate,
  isOwner,
}: {
  projectKey: string;
  canCreate: boolean;
  isOwner: boolean;
}) {
  const labels = useLabels(projectKey);
  const create = useCreateLabel(projectKey);
  const update = useUpdateLabel(projectKey);
  const del = useDeleteLabel(projectKey);
  const [name, setName] = useState('');
  const [color, setColor] = useState<ColorToken>(DEFAULT_LABEL_COLOR);

  // 편집 Dialog 대상 — 이름·색상을 함께 고친다(#160 window.prompt 대체 → WP-660 색상까지)
  const [editTarget, setEditTarget] = useState<{
    id: number;
    name: string;
    colorToken: ColorToken;
  } | null>(null);

  // 새 이름의 쉼표 오류(WP-1386) — 입력하는 동안 칸 아래에 보이고, 있으면 추가 요청을 보내지 않는다.
  const nameError = labelNameError(name);
  // 빈 이름으로 「추가」하면 칸 아래 안내·포커스(WP-1561). 칸 아래 오류는 하나만 — 쉼표 오류가 있으면 그것을 먼저 보인다.
  const { error: emptyNameError, inputRef: nameInputRef, check: checkName, clear: clearEmptyNameError } = useRequiredName();
  const shownNameError = nameError ?? emptyNameError;

  // 라벨을 지운 뒤 초점(WP-3553) — 확인 창이 돌려준 「삭제」 단추는 행과 함께 사라진다. 같은 자리에 온 라벨로, 남은 라벨이 없으면 「이름」 칸으로 잇는다.
  const focusName = useCallback(() => nameInputRef.current, [nameInputRef]);
  const listRef = useListFocusRescue(labels.data, focusName, LABEL_ROW_SELECTOR, labelRowDelete);

  // 저장 중의 두 번째 추가를 막는다(WP-3590) — 단추를 disabled 로 끄면 초점이 body 로 떨어져 끄지 않는다. 프로젝트를 옮기면 잠금을 푼다.
  const { saving, begin } = useSaveSession(true, projectKey);

  // 생성 — trim 후 빈 문자열·쉼표 든 이름은 보내지 않는다. submit 이벤트는 form 의 onSubmit 에서 처리.
  async function onCreate() {
    const trimmed = name.trim();
    if (nameError || !checkName(trimmed)) return;
    const attempt = begin();
    if (!attempt) return;
    try {
      await create.mutateAsync({ name: trimmed, colorToken: color });
      // 그사이 다른 프로젝트로 옮겼으면 거기서 쓰던 글을 비우지 않는다.
      if (!attempt.isCurrent()) return;
      setName('');
      setColor(DEFAULT_LABEL_COLOR);
    } catch {
      // 에러 토스트는 mutation 의 onError 가 담당.
    } finally {
      attempt.release();
    }
  }

  return (
    <SettingsSection data-help="project-settings.labels" title="라벨" description="이슈를 분류하는 색 꼬리표입니다.">

      {/* 초점을 이어 주는 ref 는 추가 폼과 목록을 함께 담은 이 div 에 단다(WP-3553). 라벨이 0개가 되면 ul 은 사라지고,
          마지막 라벨을 지운 뒤 초점이 가는 「이름」 칸이 밖에 있으면 지워진 「삭제」 단추를 잊지 못해 다음 추가 때 새 라벨의 「삭제」로 튄다.
          간격은 SettingsSection 본문과 같은 space-y-4. */}
      <div ref={listRef} className="space-y-4">
        {canCreate && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onCreate();
            }}
            className="flex flex-wrap gap-2 items-end"
            data-testid="label-create-form"
          >
            <div className={cn('flex-1 min-w-[160px] space-y-1', settingsFieldClass)}>
              <label className="text-sm font-medium" htmlFor="new-label-name">
                이름
              </label>
              <Input
                ref={nameInputRef}
                id="new-label-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  clearEmptyNameError();
                }}
                maxLength={40}
                {...lockedFieldProps(saving)}
                onKeyDown={preventHeldEnter}
                placeholder="예: 버그"
                aria-invalid={!!shownNameError}
                aria-describedby={shownNameError ? 'new-label-name-error' : undefined}
              />
              {shownNameError && (
                <p id="new-label-name-error" role="alert" className="text-sm text-destructive">
                  {shownNameError}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <span className="text-sm font-medium">색상</span>
              <ColorTokenPicker value={color} onChange={setColor} ariaLabel="라벨 색상" testIdPrefix="label-color-" />
            </div>
            {/* WP-2599 — 접근 이름에 섹션 이름을 담아 같은 「추가」 단추들과 구분한다(보이는 글자는 그대로). */}
            <Button type="submit" aria-label="라벨 추가" disabled={!!nameError} {...busyPrimaryProps(saving)}>
              추가
            </Button>
          </form>
        )}

        {labels.isLoading ? (
          <p className="text-muted-foreground">로딩 중…</p>
        ) : (labels.data ?? []).length === 0 ? (
          // 라벨이 하나도 없을 때 공용 EmptyState 규격으로 안내한다(WP-3136).
          <EmptyState title="라벨이 없습니다" className="items-start text-left py-4" testId="label-empty" />
        ) : (
          <ul className="space-y-1">
            {(labels.data ?? []).map((l) => (
              <li
                key={l.id}
                className="flex items-center gap-2 border-b py-2 hover:bg-accent/50 transition-colors cursor-pointer"
                data-testid={`label-row-${l.id}`}
                data-label-row
              >
                {/* LabelChip 의 색상 도트가 색상을 시각적으로 전달하므로 colorToken 원시값 텍스트 불필요 (#307) */}
                <LabelChip label={{ id: l.id, name: l.name, colorToken: l.colorToken }} />
                {/* 구 서버 응답엔 viewerCanManage 가 없다 — 그땐 예전처럼 OWNER 만 */}
                {(l.viewerCanManage ?? isOwner) && (
                  <div className="ml-auto flex gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setEditTarget({ id: l.id, name: l.name, colorToken: l.colorToken })
                      }
                      aria-label={`${l.name} 편집`}
                    >
                      편집
                    </Button>
                    {/* 삭제 — window.confirm 대신 shadcn AlertDialog (#148) */}
                    <DeleteConfirmDialog
                      entityName="라벨"
                      data-help="project-settings.labels"
                      itemName={l.name}
                      impact={<LabelDeleteImpact projectKey={projectKey} labelId={l.id} />}
                      onConfirm={() => del.mutate(l.id)}
                      trigger={
                        <Button variant="ghost" size="sm" aria-label={`${l.name} 삭제`} data-label-delete>
                          삭제
                        </Button>
                      }
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 편집 Dialog — 이름 중복(409) 등 실패는 창 안에 보이고 닫지 않는다(WP-660) */}
      <ProjectMetaEditDialog
        data-help="project-settings.labels"
        title="라벨 편집"
        target={editTarget}
        // 이름을 바꿀 때만 쉼표를 막는다(WP-1386) — 쉼표가 든 기존 라벨도 색만 바꿔 저장할 수 있게 지금 이름 그대로면 통과.
        validateName={(v) => labelRenameError(v, editTarget?.name ?? '')}
        onSave={(v) => update.mutateAsync({ id: editTarget!.id, body: { name: v.name, colorToken: v.colorToken } })}
        onClose={() => setEditTarget(null)}
      />
    </SettingsSection>
  );
}

/** 라벨 삭제 확인창의 영향 안내(WP-488) — 확인창이 열릴 때(마운트) 이 라벨이 붙은 이슈 수를 받아 「이슈 N개에서 라벨이 빠집니다」를 보인다. */
function LabelDeleteImpact({ projectKey, labelId }: { projectKey: string; labelId: number }) {
  const count = useQuery({
    queryKey: ['labels', projectKey, labelId, 'issue-count'],
    queryFn: () => getLabelIssueCount(projectKey, labelId),
  });
  return <DeleteImpactNote note={deletionImpactNote('label', count.data)} />;
}
