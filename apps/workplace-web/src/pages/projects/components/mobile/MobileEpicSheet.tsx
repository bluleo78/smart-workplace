// 모바일 「◆ 에픽」 칩 + 선택 시트(WP-194) — 데스크톱 EpicSidePanel(224px 고정, 목록을 118px 로 줄임)을 대체.
// 선택은 패널과 같은 useEpicFilter 로 URL(parent/topLevel)에 반영. 칩은 선택 시 「◆ 에픽명 ✕」(✕ = 전체로 복귀).
// 에픽 행 끝 「›」 = 시트를 닫고 에픽 상세로 이동(WP-227, 데스크톱 패널 hover ↗ 의 모바일 대응).
// 진행 중 사이클에 할당된 종료 에픽은 진행 중 에픽 아래에 종료 배지와 함께 둔다(WP-389, 데스크톱 패널과 같은 규칙).
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { EpicColorDot } from '@/components/issues/EpicColorDot';
import { MobilePickerSheet, type PickerOption } from '@/components/mobile/MobilePickerSheet';
import { closedEpicTitleClass } from '@/lib/closedEpicStyles';
import { formatIssueKey } from '@/lib/issueKey';
import { cn } from '@/lib/utils';

import { ClosedStatusBadge } from '../../../../components/issues/ClosedStatusBadge';
import { useClosedEpics, usePanelEpics } from '../../../../hooks/queries/useProjectEpics';
import { parseFilters } from '../../../../lib/issueFilters';
import { isClosedStatus } from '../../../../lib/issueGrouping';
import { useEpicFilter } from '../../hooks/useEpicFilter';
import { IssueCreateDialog } from '../IssueCreateDialog';
import { HIT_EXPAND, MOBILE_CHIP, MOBILE_CHIP_ACTIVE } from './chipStyles';
import { MobileClosedEpicsFooter } from './MobileClosedEpicsFooter';

export function MobileEpicChip({ projectKey, canCreateIssue }: { projectKey: string; canCreateIssue: boolean }) {
  // 진행 중 에픽 + 진행 중 사이클 소속 종료 에픽(WP-389, 뒤쪽) — 데스크톱 패널 위쪽 목록과 같은 조회.
  const { epicType, epics } = usePanelEpics(projectKey);
  const [open, setOpen] = useState(false);
  // 선택된 에픽 번호(URL parent) — 종료 에픽 조회 조건에 필요해 useEpicFilter(종료 목록을 받는다)보다 먼저 읽는다.
  const selectedNumber = parseFilters(useSearchParams()[0]).parentNumber;
  // 종료 에픽 조회는 시트를 열 때, 또는 선택된 에픽이 위쪽 목록에 없을 때(칩 라벨용)만 — 매 진입마다 요청하지 않는다.
  // 종료 에픽이 선택돼 있으면 늘 조회되므로, 에픽 필터가 그 에픽에서 벗어날 때 토글을 끌 판단(WP-390)에도 충분하다.
  const closed = useClosedEpics(projectKey, open || (selectedNumber != null && !epics.some((e) => e.number === selectedNumber)));
  const { choice, select } = useEpicFilter(projectKey, closed.epics);
  const [closedToggled, setClosedToggled] = useState<boolean | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const navigate = useNavigate();

  // 펼침 — 누른 값이 없으면 선택된 에픽이 종료 목록에 있을 때 펼친다(데스크톱 ClosedEpicsSection 과 같은 규칙).
  const closedOpen = closedToggled ?? (selectedNumber != null && closed.epics.some((e) => e.number === selectedNumber));

  // 칩 라벨 — 진행 중·종료 목록 모두에서 찾고, 어디에도 없으면(URL 직접 진입) 번호로 표시.
  const label =
    choice.kind === 'epic'
      ? (epics.find((e) => e.number === choice.number)?.title ??
        closed.epics.find((e) => e.number === choice.number)?.title ??
        `에픽 #${choice.number}`)
      : choice.kind === 'unassigned'
        ? '에픽 미할당'
        : null;

  const options: PickerOption[] = [
    { value: 'all', label: '전체 이슈' },
    ...(epicType ? [{ value: 'unassigned', label: '에픽 미할당' }] : []),
    ...epics.map((ep) => {
      const pct = ep.childCount > 0 ? Math.round((ep.childDoneCount / ep.childCount) * 100) : 0;
      return {
        value: `epic-${ep.number}`,
        label: ep.title,
        // 이름 아래 에픽 키(WP-2641) — 이슈의 상위 에픽을 정할 때 번호로 확인한다.
        sub: formatIssueKey(projectKey, ep.number),
        // 끝난 에픽(진행 중 사이클 소속)은 제목을 흐림, 취소는 삭선으로 — 상세·목록과 같은 규칙(WP-2101).
        // 선택된 종료 에픽은 흐림을 빼 전경색으로 둔다 — 데스크톱 EpicSidePanel·종료 에픽 footer 와 같은 선택 규칙.
        labelClassName: isClosedStatus(ep.status) ? closedEpicTitleClass(ep.status, selectedNumber === ep.number, false) : undefined,
        icon: <EpicColorDot epic={ep} />,
        detail: { label: `${ep.title} 상세 열기`, onOpen: () => navigate(`/projects/${projectKey}/issues/${ep.number}`) },
        // 진행 중 사이클 소속 종료 에픽(WP-389)은 진행률 대신 종료 배지로 구분한다.
        // 진행률 바 + 완료/전체 — 데스크톱 패널과 같은 정보. 트랙은 bg-border — bg-muted 는 시트 배경과 거의 같아 0% 가 안 보인다.
        // 숫자 칸은 폭 고정(7ch — 「/」 가 0 보다 넓어 「999/999」 까지 여유)·오른쪽 정렬 — 「0/0」과 「10/125」처럼 길이가 달라도 바가 줄마다 같은 x 에 선다.
        hint: isClosedStatus(ep.status) ? (
          <ClosedStatusBadge status={ep.status} />
        ) : (
          <span className="flex items-center gap-1.5 tabular-nums">
            <span className="h-1 w-11 overflow-hidden rounded-full bg-border" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <span className="block h-full bg-primary" style={{ width: `${pct}%` }} />
            </span>
            <span className="min-w-[7ch] text-right">{ep.childDoneCount}/{ep.childCount}</span>
          </span>
        ),
      };
    }),
  ];
  const value = choice.kind === 'epic' ? `epic-${choice.number}` : choice.kind;

  function onSelect(v: string) {
    // 이미 선택된 항목을 다시 누르면 아무것도 하지 않는다 — useEpicFilter.select 는 같은 선택을 해제(토글)하는데
    // (데스크톱 패널 의미), 시트에선 체크된 항목 재탭이 필터를 지우면 의도와 반대라서.
    if (v === value) return;
    if (v === 'all') select({ kind: 'all' });
    else if (v === 'unassigned') select({ kind: 'unassigned' });
    else select({ kind: 'epic', number: Number(v.slice('epic-'.length)) });
  }

  return (
    <>
      {label ? (
        // 감싼 span 의 ::after 는 끈다(after:hidden) — 두 버튼 위를 덮어 클릭을 가로채지 않게. 터치 확장은 각 버튼의 ::after 가 맡는다.
        <span className={cn(MOBILE_CHIP, MOBILE_CHIP_ACTIVE, 'gap-0 p-0 after:hidden')}>
          <button type="button" onClick={() => setOpen(true)} data-testid="mobile-chip-epic" className={cn('flex h-full max-w-[7rem] items-center pl-3 pr-1', HIT_EXPAND)}>
            <span className="truncate">◆ {label}</span>
          </button>
          {/* ✕ — 칩 테두리(1px)까지 덮어 보이는 영역 36×32, ::after 로 위아래를 넓혀 터치 영역 36×44. 칩·툴바 높이는 그대로. */}
          <button type="button" onClick={() => select({ kind: 'all' })} aria-label="에픽 필터 해제" data-testid="mobile-chip-epic-clear" className={cn('-my-px -mr-px flex h-8 min-w-9 items-center justify-center rounded-r-full pl-1 pr-3', HIT_EXPAND)}>
            <X className="size-3.5" />
          </button>
        </span>
      ) : (
        <button type="button" onClick={() => setOpen(true)} data-testid="mobile-chip-epic" className={MOBILE_CHIP}>
          ◆ 에픽
        </button>
      )}
      <MobilePickerSheet
        open={open}
        onClose={() => setOpen(false)}
        title="에픽"
        testId="mobile-epic-sheet"
        options={options}
        value={value}
        onSelect={onSelect}
        searchable={epics.length + closed.epics.length > 8}
        reserveCheck
        listFooter={({ close, keyword }) => {
          // 종료된 에픽(WP-245) — 옵션 목록 아래 접힘 구역. 시트 검색어로 함께 거르고, 맞는 것이 없으면 null(시트의 「결과가 없습니다」 표시).
          const matched = keyword ? closed.epics.filter((ep) => ep.title.toLowerCase().includes(keyword)) : closed.epics;
          if (matched.length === 0) return null;
          return (
            <MobileClosedEpicsFooter
              epics={matched}
              projectKey={projectKey}
              searching={keyword !== ''}
              open={closedOpen}
              selectedNumber={selectedNumber}
              onToggle={setClosedToggled}
              onSelect={(n) => select({ kind: 'epic', number: n })}
              onOpenDetail={(n) => navigate(`/projects/${projectKey}/issues/${n}`)}
              close={close}
              loadError={closed.loadError}
              onRetry={closed.retry}
            />
          );
        }}
        headerAction={
          canCreateIssue && epicType ? (
            <button
              type="button"
              data-testid="mobile-epic-create"
              onClick={() => {
                // 시트와 다이얼로그를 동시에 띄우지 않는다 — 시트 닫고 생성 다이얼로그.
                setOpen(false);
                setCreateOpen(true);
              }}
              className="inline-flex min-h-11 items-center gap-1 text-sm text-primary"
            >
              <Plus className="size-4" /> 에픽 만들기
            </button>
          ) : null
        }
      />
      {/* 열 때만 마운트 — 닫힌 생성 다이얼로그(폼·쿼리)를 칩마다 상시 들고 있지 않는다. */}
      {createOpen && epicType && (
        <IssueCreateDialog projectKey={projectKey} open onOpenChange={setCreateOpen} initialTypeId={epicType.id} />
      )}
    </>
  );
}
