// 프로젝트 사이클 관리 — 목록 + 진행 막대 + 생성/수정/삭제/완료(WP-1578). 생성·수정·삭제·완료는 프로젝트 OWNER(·ADMIN)만 보인다(WP-1008 — 서버 가드와 같다).
import { CheckCircle2, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import { Page, pageReadingWidthClass } from '@/components/layout/Page';
import { MobileActionSheet } from '@/components/mobile/MobileActionSheet';
import { TOUCH_ROW_TRIGGER } from '@/components/mobile/TouchRowActionsMenu';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useLastPresent, useValueWhileOpen } from '@/hooks/useLastPresent';

import { CycleCapacityBar } from '../../components/cycle/CycleCapacityBar';
import { CycleCompleteDialog } from '../../components/cycle/CycleCompleteDialog';
import { CycleFormDialog } from '../../components/cycle/CycleFormDialog';
import { CycleProgressBar } from '../../components/cycle/CycleProgressBar';
import { useCycleProgress, useCycles, useDeleteCycle } from '../../hooks/queries/useCycles';
import { useCanManageProjectOf } from '../../hooks/useCanManageProject';
import { cycleMetaText, emptyCycleProgress } from '../../lib/cycleMeta';
import { deletionImpactNote } from '../../lib/deletionImpact';
import { cycleDetailPath } from '../../lib/projectTabPaths';
import type { CycleProgress, CycleResponse } from '../../types/cycle';
import { CYCLE_STATUS_LABEL } from '../../types/cycle';
import { useProjectTabs } from './tabs/ProjectTabsContext';
import { TabScreen, TabToolbar } from './tabs/TabToolbar';

export default function CyclesPage() {
  const { key = '' } = useParams();
  // 프로젝트는 탭 레이아웃이 불러와 넘긴다 — 로딩·접근 불가(403·404) 화면도 레이아웃이 맡는다(WP-480·WP-1477).
  const { project } = useProjectTabs();
  // 버전·마일스톤과 같은 관리 판정 — 아니면 목록·진행만 보이고 새 사이클·수정·삭제·⋯ 는 숨긴다.
  const canManage = useCanManageProjectOf(key, project);
  const cycles = useCycles(key);
  // 탭 제목 — 「사이클 · {프로젝트}」(WP-814).
  useDocumentTitle(['사이클', project.name]);
  const progress = useCycleProgress(key);
  const del = useDeleteCycle(key);
  const [editing, setEditing] = useState<CycleResponse | undefined>();
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobile();
  // 모바일 ⋯ 시트 대상 사이클(WP-197) — 시트·삭제 확인은 페이지에 하나만 두고 CycleMobileActions 가 그린다.
  const [sheetCycle, setSheetCycle] = useState<CycleResponse | null>(null);
  // 사이클 완료 창(WP-1578) — 대상과 열림을 따로 둬 닫히는 애니메이션 동안 제목이 비지 않게 한다.
  const [completing, setCompleting] = useState<CycleResponse | null>(null);
  const [completeOpen, setCompleteOpen] = useState(false);
  const openComplete = (c: CycleResponse) => {
    setCompleting(c);
    setCompleteOpen(true);
  };
  // 새 사이클 — 본문 맨 위 도구 줄의 단추가 연다(데스크톱·모바일 같은 단추).
  const openNew = () => {
    setEditing(undefined);
    setOpen(true);
  };

  const progressById = useMemo(() => {
    const m = new Map<number, CycleProgress>();
    (progress.data ?? []).forEach((p) => m.set(p.cycleId, p));
    return m;
  }, [progress.data]);

  // 프로젝트 탭 레이아웃(WP-1477) 안의 사이클 탭 — 머리줄은 레이아웃이 그리고, 주 액션(새 사이클)은 본문 맨 위 도구 줄에 둔다.
  // 읽기 폭(768px)은 본문 안 최대 폭으로 지킨다.
  return (
    <TabScreen testId="cycles-page">
      <TabToolbar>
        {canManage && (
          // size 미지정(default) — 04-components §E 주 액션 규정(#744/#747). 간격·아이콘 크기는 Button cva 가 담당.
          <Button onClick={openNew} data-testid="cycle-new">
            <Plus /> 새 사이클
          </Button>
        )}
      </TabToolbar>
      <Page.Body className={pageReadingWidthClass}>
      <ul className="space-y-3">
        {(cycles.data ?? []).map((c) =>
          isMobile ? (
            <CycleRowMobile
              key={c.id}
              projectKey={key}
              cycle={c}
              progress={progressById.get(c.id)}
              onMore={canManage ? () => setSheetCycle(c) : undefined}
            />
          ) : (
            <li key={c.id} className="rounded border p-4" data-testid={`cycle-row-${c.id}`}>
              {/* 긴 이름은 min-w-0·break-words 로 접고, 상태 배지·수정/삭제는 shrink-0 으로 줄지 않게(WP-1078 — 배지가 「예/정」으로 꺾였다) */}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    {/* 이름은 사이클 상세(완료·이월 이슈)로 가는 링크(WP-2504) */}
                    <Link
                      to={cycleDetailPath(key, c.id)}
                      className="min-w-0 font-medium break-words hover:underline"
                      data-testid={`cycle-name-link-${c.id}`}
                    >
                      {c.name}
                    </Link>
                    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs">
                      {CYCLE_STATUS_LABEL[c.status] ?? c.status}
                    </span>
                  </div>
                  {c.goal && <p className="mt-0.5 text-sm text-muted-foreground break-words">{c.goal}</p>}
                  {(c.startDate || c.endDate) && (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {c.startDate ?? '—'} ~ {c.endDate ?? '—'}
                    </p>
                  )}
                </div>
                {canManage && (
                  <div className="flex shrink-0 items-center gap-1">
                    {/* 진행 중 사이클만 완료할 수 있다(서버도 ACTIVE 아니면 400) — 수정 아이콘 왼쪽(시안 B안). */}
                    {c.status === 'ACTIVE' && (
                      <Button
                        variant="outline"
                        size="sm"
                        // 행마다 같은 글자라 어느 사이클인지 이름에 넣는다 — 수정·삭제 버튼과 같은 「{이름} 동작」 모양(WP-923).
                        aria-label={`${c.name} 사이클 완료`}
                        onClick={() => openComplete(c)}
                      >
                        사이클 완료
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      // 행마다 같은 「수정」이면 스크린리더가 어느 사이클의 버튼인지 알 수 없어 이름을 넣는다(WP-923).
                      aria-label={`${c.name} 수정`}
                      onClick={() => {
                        setEditing(c);
                        setOpen(true);
                      }}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <CycleDeleteButton cycle={c} issueCount={progressById.get(c.id)?.total} onDelete={() => del.mutate(c.id)} />
                  </div>
                )}
              </div>
              <div className="mt-3 space-y-2">
                {/* 담은 양 / 팀 가용량(WP-2308) — 둘 다 없으면 그리지 않는다. */}
                <CycleCapacityBar capacity={c.capacityMinutes} progress={progressById.get(c.id)} cycleId={c.id} />
                <CycleProgressBar
                  progress={progressById.get(c.id) ?? emptyCycleProgress(c.id)}
                />
              </div>
            </li>
          ),
        )}
        {(cycles.data?.length ?? 0) === 0 && (
          <li className="rounded border border-dashed p-8 text-center text-sm text-muted-foreground">
            아직 사이클이 없습니다.
          </li>
        )}
        </ul>
      </Page.Body>

      <CycleFormDialog projectKey={key} cycle={editing} open={open} onOpenChange={setOpen} />
      <CycleCompleteDialog projectKey={key} cycle={completing} open={completeOpen} onOpenChange={setCompleteOpen} />
      {isMobile && (
        <CycleMobileActions
          cycle={sheetCycle}
          onClose={() => setSheetCycle(null)}
          onEdit={(c) => {
            setEditing(c);
            setOpen(true);
          }}
          onDelete={(c) => del.mutate(c.id)}
          onComplete={openComplete}
          issueCountOf={(id) => progressById.get(id)?.total}
        />
      )}
    </TabScreen>
  );
}

// 데스크톱 행의 휴지통 단추 + 삭제 확인. 열림 상태를 들고 있어야 닫히는 동안의 처리를 가릴 수 있다(WP-3487).
function CycleDeleteButton({
  cycle: c,
  issueCount,
  onDelete,
}: {
  cycle: CycleResponse;
  /** 사이클의 이슈 수(진행률 total) — 삭제 확인창의 영향 안내(WP-488). */
  issueCount: number | undefined;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  // 삭제 뒤 진행률이 갱신돼도 닫히는 창의 안내는 그대로 둔다(WP-3487).
  const impact = useValueWhileOpen(deletionImpactNote('cycle', issueCount), open);
  return (
    // 삭제 확인 — shadcn AlertDialog로 교체 (#145). 트리거를 함께 넘겨 닫힌 뒤 포커스가 단추로 돌아온다.
    <DeleteConfirmDialog
      entityName="사이클"
      itemName={c.name}
      impact={impact}
      open={open}
      onOpenChange={setOpen}
      // 닫히는 중인 창의 단추도 눌린다 — 취소한 뒤의 누름이나 연타가 삭제를 보내지 않게 열려 있을 때만 부른다(WP-3487).
      onConfirm={() => { if (open) onDelete(); }}
      trigger={
        <Button variant="ghost" size="icon" aria-label={`${c.name} 삭제`} data-testid={`cycle-delete-${c.id}`}>
          <Trash2 className="h-4 w-4" />
        </Button>
      }
    />
  );
}

// 모바일 행(WP-197) — Link(행 탭 = 이 사이클 상세 화면, WP-2504)와 ⋯ 버튼을 형제로 둬 ⋯ 탭이 이동을 일으키지 않는다.
function CycleRowMobile({
  projectKey,
  cycle: c,
  progress,
  onMore,
}: {
  projectKey: string;
  cycle: CycleResponse;
  progress: CycleProgress | undefined;
  /** ⋯ 시트 열기 — 관리 권한이 없으면 없고 ⋯ 버튼도 그리지 않는다(WP-1008). */
  onMore?: () => void;
}) {
  return (
    <li className="flex items-start rounded border" data-testid={`cycle-row-${c.id}`}>
      {/* 사이클 상세 — 이슈 목록은 거기의 「이슈 목록에서 열기」로 간다(WP-2504) */}
      <Link to={cycleDetailPath(projectKey, c.id)} className="min-w-0 flex-1 py-3 pl-4">
        <span className="flex items-center gap-2">
          <span className="min-w-0 truncate font-medium">{c.name}</span>
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs">
            {CYCLE_STATUS_LABEL[c.status] ?? c.status}
          </span>
        </span>
        <span data-testid={`cycle-row-meta-${c.id}`} className="mt-0.5 block text-xs text-muted-foreground">
          {cycleMetaText(c, progress)}
        </span>
        {c.goal && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{c.goal}</span>}
      </Link>
      {/* ⋯ — 터치 행 트리거와 같은 44px 규격(TOUCH_ROW_TRIGGER). 아이콘은 세로 ⋮ 유지. */}
      {onMore && (
        <button
          type="button"
          aria-label={`${c.name} 더보기`}
          data-testid={`cycle-more-${c.id}`}
          onClick={onMore}
          className={TOUCH_ROW_TRIGGER}
        >
          <MoreHorizontal className="size-5" aria-hidden />
        </button>
      )}
    </li>
  );
}

// 모바일 ⋯ 액션 시트 + 삭제 확인. 시트를 먼저 닫고 확인창을 여므로 삭제 대상은 시트 대상과 따로 둔다(WP-197).
// 행마다 두지 않고 페이지에 하나 — 삭제 후 행이 언마운트돼도 닫히는 확인창이 함께 사라지지 않게.
function CycleMobileActions({
  cycle,
  onClose,
  onEdit,
  onDelete,
  onComplete,
  issueCountOf,
}: {
  cycle: CycleResponse | null;
  onClose: () => void;
  onEdit: (c: CycleResponse | undefined) => void;
  onDelete: (c: CycleResponse) => void;
  /** 사이클 완료 창 열기(WP-1578) — 진행 중 사이클일 때만 시트에 항목이 생긴다. */
  onComplete: (c: CycleResponse) => void;
  /** 사이클의 이슈 수(진행률 total) — 삭제 확인창의 영향 안내(WP-488). */
  issueCountOf: (cycleId: number) => number | undefined;
}) {
  const [deleteTarget, setDeleteTarget] = useState<CycleResponse | null>(null);
  // 닫는 순간 대상이 비므로 닫히는 동안에는 열려 있던 때의 이름·안내로 그린다(WP-3487). 열림·확인은 deleteTarget 을 그대로 본다.
  const shownTarget = useLastPresent(deleteTarget);
  const impact = useValueWhileOpen(
    deletionImpactNote('cycle', deleteTarget ? issueCountOf(deleteTarget.id) : undefined),
    deleteTarget != null,
  );
  return (
    <>
      <MobileActionSheet
        open={cycle != null}
        onClose={onClose}
        title={cycle?.name ?? ''}
        testId="cycle-sheet"
        actions={[
          // 진행 중 사이클만 완료 항목을 둔다(데스크톱 행 버튼과 같은 조건, WP-1578).
          ...(cycle?.status === 'ACTIVE'
            ? [{ key: 'complete', label: '사이클 완료', icon: <CheckCircle2 />, onSelect: () => onComplete(cycle) }]
            : []),
          {
            key: 'edit',
            label: '수정',
            icon: <Pencil />,
            // 시트는 MobileActionSheet 가 먼저 닫는다 — 같은 클릭에서 기존 폼 다이얼로그를 연다.
            onSelect: () => onEdit(cycle ?? undefined),
          },
          { key: 'delete', label: '삭제', icon: <Trash2 />, destructive: true, onSelect: () => setDeleteTarget(cycle) },
        ]}
      />
      <DeleteConfirmDialog
        entityName="사이클"
        itemName={shownTarget?.name ?? ''}
        impact={impact}
        open={deleteTarget != null}
        onOpenChange={(o) => { if (!o) setDeleteTarget(null); }}
        onConfirm={() => { if (deleteTarget) onDelete(deleteTarget); }}
      />
    </>
  );
}
