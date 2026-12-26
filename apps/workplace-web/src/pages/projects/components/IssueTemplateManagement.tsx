// 프로젝트 이슈 템플릿 관리(WP-2310) — 프로젝트 설정 페이지의 「이슈 유형」 바로 아래 절.
// 유형별 템플릿 목록·추가·고치기·지우기·순서(WP-2355 규칙). 추가는 구성원 이상, 고치기·삭제는 서버가 준 viewerCanManage 인 행만,
// 순서 단추·「이 유형의 기본」 지정은 OWNER 에게만 보인다(서버도 403).

import { ArrowDown, ArrowUp } from 'lucide-react';
import { type ReactNode, useCallback, useRef, useState } from 'react';

import { EmptyState } from '@/components/layout/EmptyState';
import { SettingsSection } from '@/components/layout/SettingsSection';
import { Button } from '@/components/ui/button';

import { IssueTypeBadge } from '../../../components/issueTypes/IssueTypeBadge';
import { LabelChip } from '../../../components/labels/LabelChip';
import { DeleteConfirmDialog } from '../../../components/ui/delete-confirm-dialog';
import {
  useCreateIssueTemplate,
  useDeleteIssueTemplate,
  useIssueTemplates,
  useReorderIssueTemplates,
  useUpdateIssueTemplate,
} from '../../../hooks/queries/useIssueTemplates';
import { useIssueTypes } from '../../../hooks/queries/useIssueTypes';
import { useLabels } from '../../../hooks/queries/useLabels';
import { useListFocusRescue } from '../../../hooks/useListFocusRescue';
import { busyGhostIconProps, preventHeldEnter } from '../../../lib/busyControl';
import { ISSUE_PRIORITY_LABEL } from '../../../lib/issueGrouping';
import type { IssueTemplateResponse } from '../../../types/issueTemplate';
import { type IssueTemplateDialogTarget,IssueTemplateEditDialog } from './IssueTemplateEditDialog';

// 템플릿 줄 표식 — 삭제로 빠진 줄의 초점을 이어 주는 useListFocusRescue 가 찾는다(WP-3664).
const TEMPLATE_ROW_SELECTOR = '[data-issue-template-row]';

/** 줄의 「삭제」 단추 — 지운 자리에 온 템플릿에서 초점이 갈 곳. 손댈 수 없는 줄에는 없어 줄 자체가 받는다(WP-3664). */
function templateRowDelete(row: HTMLElement): HTMLElement | null {
  return row.querySelector<HTMLElement>('[data-issue-template-delete]');
}

/**
 * 순서 단추 하나 — 목록 끝이거나 순서를 저장하는 동안에도 disabled 로 끄지 않고 알리기만 한다.
 * 끄면 누른 단추에서 키보드 초점이 빠져 한 칸 옮길 때마다 자리를 잃는다(WP-3664).
 */
function MoveButton({ label, atEnd, busy, onMove, children }: {
  label: string;
  /** 그 방향으로 더 갈 곳이 없음. */
  atEnd: boolean;
  /** 순서를 저장하는 중 — 어느 줄이든 겹쳐 보내지 않는다. */
  busy: boolean;
  onMove: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      {...busyGhostIconProps(busy, atEnd)}
      onClick={() => {
        if (!atEnd && !busy) onMove();
      }}
    >
      {children}
    </Button>
  );
}

export function IssueTemplateManagement({
  projectKey,
  isOwner,
  isMember = isOwner,
}: {
  projectKey: string;
  isOwner: boolean;
  /** 프로젝트 구성원(OWNER 포함) 여부 — 「템플릿 추가」 노출 기준. */
  isMember?: boolean;
}) {
  const types = useIssueTypes(projectKey);
  const templates = useIssueTemplates(projectKey);
  const labels = useLabels(projectKey);
  const create = useCreateIssueTemplate(projectKey);
  const update = useUpdateIssueTemplate(projectKey);
  const del = useDeleteIssueTemplate(projectKey);
  const reorder = useReorderIssueTemplates(projectKey);
  const [target, setTarget] = useState<IssueTemplateDialogTarget | null>(null);
  // 키보드로 템플릿을 지우면 초점을 이웃 템플릿의 「삭제」로, 남은 것이 없으면 「템플릿 추가」로 옮긴다(WP-3664).
  const addRef = useRef<HTMLButtonElement>(null);
  const focusAdd = useCallback(() => addRef.current, []);
  const listRef = useListFocusRescue(templates.data, focusAdd, TEMPLATE_ROW_SELECTOR, templateRowDelete, false, projectKey);

  const typeList = types.data ?? [];
  const all = templates.data ?? [];
  // 서버가 유형·순서대로 주지만 화면은 유형 목록 순서(설정의 「이슈 유형」과 같은 순서)로 묶는다.
  const groups = typeList
    .map((t) => ({ type: t, items: all.filter((x) => x.typeId === t.id) }))
    .filter((g) => g.items.length > 0);

  // 위·아래로 한 칸 — 그 유형 템플릿 전부의 새 순서를 보낸다.
  function move(typeId: number, items: IssueTemplateResponse[], index: number, delta: -1 | 1) {
    const ids = items.map((x) => x.id);
    const j = index + delta;
    [ids[index], ids[j]] = [ids[j], ids[index]];
    reorder.mutate({ typeId, ids });
  }

  function summary(t: IssueTemplateResponse) {
    return (
      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {t.defaultPriority && <span>우선순위 {ISSUE_PRIORITY_LABEL[t.defaultPriority]}</span>}
        {t.labels.map((l) => <LabelChip key={l.id} label={l} size="sm" />)}
      </span>
    );
  }

  return (
    <SettingsSection
      data-help="project-settings.issue-types"
      title="이슈 템플릿"
      description="새 이슈를 만들 때 유형에 맞춰 본문·라벨·우선순위를 미리 채웁니다. 한 유형에 여러 개 둘 수 있습니다."
    >
      <div ref={listRef} className="space-y-4">
        {templates.isLoading || types.isLoading ? (
          <p className="text-muted-foreground">로딩 중…</p>
        ) : templates.isError || types.isError ? (
          // 유형·템플릿 조회가 실패했을 때 「템플릿 없음」으로 잘못 보이지 않게 따로 알린다.
          <p className="text-sm text-destructive" data-testid="issue-template-error">
            템플릿을 불러오지 못했습니다. 새로고침해 주세요.
          </p>
        ) : groups.length === 0 ? (
          // 템플릿이 하나도 없을 때 공용 EmptyState 규격으로 안내한다(WP-3136).
          <EmptyState title="아직 템플릿이 없습니다" className="items-start text-left py-3" testId="issue-template-empty" />
        ) : (
          <div className="space-y-4">
            {groups.map(({ type, items }) => (
              <div key={type.id} data-testid={`issue-template-group-${type.id}`}>
                <IssueTypeBadge type={type} />
                <ul className="space-y-1">
                  {items.map((t, i) => (
                    <li key={t.id} className="flex items-center gap-2 row-divider py-2" data-testid={`issue-template-row-${t.id}`} data-issue-template-row="">
                      <div className="min-w-0 flex flex-col gap-0.5">
                        <span className="flex items-center gap-2">
                          <span className="font-medium break-words">{t.name}</span>
                          {t.isDefault && <span className="rounded bg-muted px-1.5 text-xs">기본</span>}
                        </span>
                        {summary(t)}
                      </div>
                      {/* 만든 사람 — 없으면(이전 데이터·탈퇴자) 빈칸 */}
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground" data-testid={`issue-template-creator-${t.id}`}>
                        {t.createdBy?.name ?? ''}
                      </span>
                      {(isOwner || t.viewerCanManage) && (
                        <div className="flex shrink-0 gap-1">
                          {isOwner && (
                            <>
                              <MoveButton label={`${t.name} 위로`} atEnd={i === 0} busy={reorder.isPending} onMove={() => move(type.id, items, i, -1)}>
                                <ArrowUp />
                              </MoveButton>
                              <MoveButton
                                label={`${t.name} 아래로`}
                                atEnd={i === items.length - 1}
                                busy={reorder.isPending}
                                onMove={() => move(type.id, items, i, 1)}
                              >
                                <ArrowDown />
                              </MoveButton>
                            </>
                          )}
                          {t.viewerCanManage && (
                            <>
                              <Button variant="ghost" size="sm" aria-label={`${t.name} 고치기`} onClick={() => setTarget({ mode: 'edit', template: t })}>
                                고치기
                              </Button>
                              <DeleteConfirmDialog
                                entityName="이슈 템플릿"
                                data-help="project-settings.issue-types"
                                itemName={t.name}
                                onConfirm={() => del.mutate(t.id)}
                                // 이웃을 지운 뒤 초점이 오는 곳 — 누르고 있던 Enter 가 확인 창을 열지 않게 막는다(WP-3664).
                                trigger={
                                  <Button variant="ghost" size="sm" onKeyDown={preventHeldEnter} aria-label={`${t.name} 삭제`} data-issue-template-delete="">
                                    삭제
                                  </Button>
                                }
                              />
                            </>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}

        {(isMember || isOwner) && typeList.length > 0 && (
          <div>
            <Button
              ref={addRef}
              variant="outline"
              // 마지막 템플릿을 지운 뒤 초점이 오는 곳 — 누르고 있던 Enter 가 추가 창을 열지 않게 막는다(WP-3664).
              onKeyDown={preventHeldEnter}
              onClick={() => setTarget({ mode: 'create', typeId: typeList.find((t) => t.name === 'BUG')?.id ?? typeList[0].id })}
            >
              템플릿 추가
            </Button>
          </div>
        )}
      </div>

      <IssueTemplateEditDialog
        target={target}
        types={typeList}
        labels={labels.data ?? []}
        canSetDefault={isOwner}
        onSave={(body) =>
          target?.mode === 'edit'
            ? update.mutateAsync({ id: target.template.id, body })
            : create.mutateAsync(body)
        }
        onClose={() => setTarget(null)}
      />
    </SettingsSection>
  );
}
