// 프로젝트 이슈 유형 관리 — 프로젝트 설정 페이지의 한 섹션.
// OWNER 에게만 추가/수정/삭제 UI 노출. 시스템 4종은 편집 비활성.

import { useState } from 'react';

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
import { type IconName } from '../../../types/issueType';
import { type ColorToken } from '../../../types/label';
import { useRequiredName } from '../hooks/useRequiredName';
import { ColorTokenPicker, IssueTypeIconPicker, ProjectMetaEditDialog } from './ProjectMetaEditDialog';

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

  // 편집 Dialog 대상 — 이름·색상·아이콘을 함께 고친다(#160 window.prompt 대체 → WP-660 색상·아이콘까지)
  const [editTarget, setEditTarget] = useState<{
    id: number;
    name: string;
    colorToken: ColorToken;
    icon: IconName;
  } | null>(null);

  // 저장 중의 두 번째 추가를 막는다(WP-3590) — 단추를 disabled 로 끄면 초점이 body 로 떨어져 끄지 않는다. 프로젝트를 옮기면 잠금을 푼다.
  const { saving, begin } = useSaveSession(true, projectKey);

  async function onCreate() {
    const trimmed = name.trim();
    if (!checkName(trimmed)) return;
    const attempt = begin();
    if (!attempt) return;
    try {
      await create.mutateAsync({ name: trimmed, colorToken: color, icon });
      // 그사이 다른 프로젝트로 옮겼으면 거기서 쓰던 글을 비우지 않는다.
      if (!attempt.isCurrent()) return;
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
            <ColorTokenPicker value={color} onChange={setColor} ariaLabel="유형 색상" />
          </div>
          <div className="space-y-1">
            <span className="text-sm font-medium block">아이콘</span>
            <IssueTypeIconPicker value={icon} onChange={setIcon} testIdPrefix="issue-type-icon-" />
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
                    trigger={
                      <Button variant="ghost" size="sm" aria-label={`${t.name} 삭제`}>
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
