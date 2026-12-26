// 프로젝트 이슈 유형 관리 — 프로젝트 설정 페이지의 한 섹션.
// OWNER 에게만 추가/수정/삭제 UI 노출. 시스템 4종은 편집 비활성.

import { useCallback, useState } from 'react';

import { settingsFieldClass, SettingsSection } from '@/components/layout/SettingsSection';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useSaveSession } from '@/hooks/useSaveSession';
import { busyPrimaryProps, lockedFieldProps, preventHeldEnter } from '@/lib/busyControl';
import { cn } from '@/lib/utils';

import { IssueTypeBadge } from '../../../components/issueTypes/IssueTypeBadge';
import { DeleteConfirmDialog } from '../../../components/ui/delete-confirm-dialog';
import {
  useCreateIssueType,
  useDeleteIssueType,
  useIssueTypes,
  useUpdateIssueTypeDef,
} from '../../../hooks/queries/useIssueTypes';
import { useListFocusRescue } from '../../../hooks/useListFocusRescue';
import { type IconName } from '../../../types/issueType';
import { type ColorToken } from '../../../types/label';
import { useRequiredName } from '../hooks/useRequiredName';
import { ColorTokenPicker, IssueTypeIconPicker, ProjectMetaEditDialog } from './ProjectMetaEditDialog';

// 지울 수 있는 유형 행 표식 — 삭제로 빠진 행의 초점을 이어 주는 useListFocusRescue 가 찾는다(WP-3664).
const ISSUE_TYPE_ROW_SELECTOR = '[data-issue-type-row]';

/** 행의 「삭제」 단추 — 지운 자리에 온 유형에서 초점이 갈 곳(WP-3664). */
function issueTypeRowDelete(row: HTMLElement): HTMLElement | null {
  return row.querySelector<HTMLElement>('[data-issue-type-delete]');
}

/** 프로젝트 설정 「이슈 유형」 — 프로젝트마다 새로 띄운다(key). */
export function IssueTypeManagement({
  projectKey,
  isOwner,
}: {
  projectKey: string;
  isOwner: boolean;
}) {
  const types = useIssueTypes(projectKey);
  const create = useCreateIssueType(projectKey);
  const update = useUpdateIssueTypeDef(projectKey);
  const del = useDeleteIssueType(projectKey);
  const [name, setName] = useState('');
  const [color, setColor] = useState<ColorToken>('BLUE');
  const [icon, setIcon] = useState<IconName>('Circle');
  // 빈 이름으로 「추가」하면 칸 아래 안내·포커스(WP-1561) — 예전엔 아무 반응 없이 끝났다.
  const { error: emptyNameError, inputRef: nameInputRef, check: checkName, clear: clearEmptyNameError } = useRequiredName();
  // 키보드로 유형을 지우면 초점을 이웃 유형의 「삭제」로, 지울 유형이 없으면 「이름」 칸으로 옮긴다(WP-3664).
  const focusName = useCallback(() => nameInputRef.current, [nameInputRef]);
  const listRef = useListFocusRescue(types.data, focusName, ISSUE_TYPE_ROW_SELECTOR, issueTypeRowDelete);

  // 편집 Dialog 대상 — 이름·색상·아이콘을 함께 고친다(#160 window.prompt 대체 → WP-660 색상·아이콘까지)
  const [editTarget, setEditTarget] = useState<{
    id: number;
    name: string;
    colorToken: ColorToken;
    icon: IconName;
  } | null>(null);

  // 저장 중의 두 번째 추가를 막는다(WP-3590) — 단추를 disabled 로 끄면 초점이 body 로 떨어져 끄지 않는다.
  const { saving, begin } = useSaveSession();

  async function onCreate() {
    const trimmed = name.trim();
    if (!checkName(trimmed)) return;
    const attempt = begin();
    if (!attempt) return;
    try {
      await create.mutateAsync({ name: trimmed, colorToken: color, icon });
      setName('');
      setColor('BLUE');
      setIcon('Circle');
    } catch {
      // toast 는 훅에서 처리
    } finally {
      attempt.release();
    }
  }

  return (
    <SettingsSection data-help="project-settings.issue-types" title="이슈 유형" description="이슈를 만들 때 고르는 종류입니다.">
      <div ref={listRef} className="space-y-4">
        {isOwner && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onCreate();
            }}
            className="flex flex-wrap gap-3 items-end"
            data-testid="issue-type-create-form"
          >
            <div className={cn('flex-1 min-w-[160px] space-y-1', settingsFieldClass)}>
              <label className="text-sm font-medium block" htmlFor="new-type-name">
                이름
              </label>
              <Input
                ref={nameInputRef}
                id="new-type-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  clearEmptyNameError();
                }}
                maxLength={40}
                {...lockedFieldProps(saving)}
                onKeyDown={preventHeldEnter}
                aria-label="이름"
                aria-invalid={!!emptyNameError}
                aria-describedby={emptyNameError ? 'new-type-name-error' : undefined}
              />
              {emptyNameError && (
                <p id="new-type-name-error" role="alert" className="text-sm text-destructive">
                  {emptyNameError}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <span className="text-sm font-medium block">색상</span>
              <ColorTokenPicker value={color} onChange={setColor} ariaLabel="유형 색상" locked={saving} />
            </div>
            <div className="space-y-1">
              <span className="text-sm font-medium block">아이콘</span>
              <IssueTypeIconPicker value={icon} onChange={setIcon} testIdPrefix="issue-type-icon-" locked={saving} />
            </div>
            {/* WP-2599 — 접근 이름에 섹션 이름을 담아 같은 「추가」 단추들과 구분한다(보이는 글자는 그대로). */}
            <Button type="submit" aria-label="이슈 유형 추가" {...busyPrimaryProps(saving)}>
              추가
            </Button>
          </form>
        )}

        {types.isLoading ? (
          <p className="text-muted-foreground">로딩 중…</p>
        ) : (
          <ul className="space-y-1">
            {(types.data ?? []).map((t) => (
              <li
                key={t.id}
                className="flex items-center gap-2 row-divider py-2"
                data-testid={`issue-type-row-${t.id}`}
                // 시스템 유형·비소유자 행은 지울 수 없어 초점이 갈 곳에서 뺀다(WP-3664).
                data-issue-type-row={isOwner && !t.isSystem ? '' : undefined}
              >
                <IssueTypeBadge
                  type={{
                    id: t.id,
                    name: t.name,
                    colorToken: t.colorToken,
                    icon: t.icon,
                  }}
                />
                {t.isSystem && (
                  <span className="text-xs text-muted-foreground">시스템</span>
                )}
                {isOwner && !t.isSystem && (
                  <div className="ml-auto flex gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setEditTarget({
                          id: t.id,
                          name: t.name,
                          // 서버 응답 타입은 string 이지만 값은 12색 화이트리스트 중 하나다.
                          colorToken: t.colorToken as ColorToken,
                          icon: t.icon,
                        })
                      }
                      aria-label={`${t.name} 편집`}
                    >
                      편집
                    </Button>
                    {/* 삭제 — window.confirm 대신 shadcn AlertDialog (#148) */}
                    <DeleteConfirmDialog
                      entityName="이슈 유형"
                      data-help="project-settings.issue-types"
                      itemName={t.name}
                      // 유형을 지우면 그 유형의 템플릿도 함께 지워진다(WP-2310) — 몇 개인지 알린다.
                      impact={t.templateCount > 0 ? `이 유형의 이슈 템플릿 ${t.templateCount}개도 함께 삭제됩니다.` : undefined}
                      onConfirm={() => del.mutate(t.id)}
                      // 이웃을 지운 뒤 초점이 오는 곳 — 누르고 있던 Enter 가 확인 창을 열지 않게 막는다(WP-3664).
                      trigger={
                        <Button variant="ghost" size="sm" onKeyDown={preventHeldEnter} aria-label={`${t.name} 삭제`} data-issue-type-delete="">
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
        data-help="project-settings.issue-types"
        title="이슈 유형 편집"
        target={editTarget}
        onSave={(v) =>
          update.mutateAsync({
            id: editTarget!.id,
            body: { name: v.name, colorToken: v.colorToken, icon: v.icon ?? editTarget!.icon },
          })
        }
        onClose={() => setEditTarget(null)}
      />
    </SettingsSection>
  );
}
