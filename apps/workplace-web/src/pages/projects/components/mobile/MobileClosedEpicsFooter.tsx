// 모바일 에픽 시트 맨 아래 「종료된 에픽」 구역(WP-245) — MobilePickerSheet 의 listFooter 로 들어간다.
// 검색 중이면(검색어로 거른 목록을 받는다) 항상 펼쳐 보여 준다. 거르기·빈 결과 처리는 호출부의 listFooter 함수가 맡는다 —
// 맞는 것이 없을 때 null 을 돌려줘야 시트가 「결과가 없습니다」를 띄우기 때문(요소는 안에서 null 을 그려도 truthy).
// 선택·「›」 는 시트가 넘겨 준 close 로 닫는다 — 검색어까지 함께 비워 다음에 열 때 걸러진 목록이 남지 않게.
import { Check, ChevronRight } from 'lucide-react';

import { EpicColorDot } from '@/components/issues/EpicColorDot';
import { MOBILE_SHEET_ROW } from '@/components/mobile/MobileSheetShell';
import { RemainingPagesError } from '@/components/RemainingPagesError';
import { CLOSED_EPIC_DIM, closedEpicTitleClass } from '@/lib/closedEpicStyles';
import { formatIssueKey } from '@/lib/issueKey';
import { SELECTED_ROW_CLASS } from '@/lib/selectionStyles';
import { cn } from '@/lib/utils';

import { ClosedStatusBadge } from '../../../../components/issues/ClosedStatusBadge';
import type { IssueResponse } from '../../../../types/issue';

export function MobileClosedEpicsFooter({
  epics, projectKey, searching, open, selectedNumber, onToggle, onSelect, onOpenDetail, close, loadError = false, onRetry,
}: {
  /** 보여 줄 종료 에픽 — 검색 중이면 검색어로 거른 목록(비어 있지 않음). */
  epics: IssueResponse[];
  /** 에픽 키(WP-<번호>) 표기용 프로젝트 키(WP-2641). */
  projectKey: string;
  /** 시트에 검색어가 있음 — 이때는 맞는 종료 에픽이 보이도록 항상 펼친다. */
  searching: boolean;
  /** 검색 중이 아닐 때의 펼침 상태(접힘 기본, 선택된 종료 에픽이 있으면 펼침 — 상위가 정한다). */
  open: boolean;
  selectedNumber: number | null;
  onToggle: (next: boolean) => void;
  onSelect: (epicNumber: number) => void;
  onOpenDetail: (epicNumber: number) => void;
  close: () => void;
  /** 남은 종료 에픽 페이지를 못 받았다(WP-1007) — 개수·목록이 일부라 접혀 있어도 안내와 다시 시도를 보인다. */
  loadError?: boolean;
  onRetry?: () => void;
}) {
  const expanded = searching || open;

  return (
    <div className="border-t">
      <button
        type="button"
        aria-expanded={expanded}
        data-testid="mobile-epic-closed-toggle"
        // 검색 중에는 맞는 종료 에픽을 늘 펼쳐 두므로 접을 수 없다 — 눌러도 반응 없는 버튼처럼 보이지 않게 비활성·쉐브론 숨김.
        disabled={searching}
        onClick={() => onToggle(!expanded)}
        className={cn(MOBILE_SHEET_ROW, 'text-sm text-muted-foreground disabled:opacity-100')}
      >
        <ChevronRight className={cn('transition-transform', expanded && 'rotate-90', searching && 'invisible')} aria-hidden />
        <span className="flex-1">종료된 에픽</span>
        <span>{epics.length}</span>
      </button>
      {/* 터치 — 데스크톱보다 큰 글자·여백(시트 행 좌우 여백과 맞춤). */}
      {loadError && onRetry && (
        <RemainingPagesError message="나머지 종료 에픽을 불러오지 못했습니다." onRetry={onRetry} className="px-4 py-3 text-sm" data-testid="mobile-epic-closed-load-error" />
      )}
      {expanded &&
        epics.map((ep) => {
          const selected = selectedNumber === ep.number;
          return (
            <div key={ep.number} className={cn('flex items-stretch', selected && SELECTED_ROW_CLASS)}>
              <button
                type="button"
                role="option"
                aria-selected={selected}
                data-testid={`mobile-epic-closed-${ep.number}`}
                onClick={() => {
                  close();
                  // 이미 선택된 에픽 재탭은 해제하지 않는다(시트의 진행 중 옵션과 같은 규칙).
                  if (!selected) onSelect(ep.number);
                }}
                className={cn(MOBILE_SHEET_ROW, 'min-w-0 flex-1')}
              >
                <EpicColorDot epic={ep} className={CLOSED_EPIC_DIM} />
                {/* 제목 아래 에픽 키 한 줄(WP-2641) — 진행 중 옵션의 부제와 같은 모양. */}
                <span className="flex min-w-0 flex-1 flex-col text-left">
                  <span className={cn('truncate', closedEpicTitleClass(ep.status, selected, false))}>{ep.title}</span>
                  <span className="truncate text-xs font-normal text-muted-foreground">{formatIssueKey(projectKey, ep.number)}</span>
                </span>
                <ClosedStatusBadge status={ep.status} />
                {selected ? <Check className="text-primary" aria-hidden /> : <span className="size-5 shrink-0" aria-hidden />}
              </button>
              <button
                type="button"
                aria-label={`${ep.title} 상세 열기`}
                data-testid={`mobile-epic-closed-${ep.number}-detail`}
                onClick={() => {
                  close();
                  onOpenDetail(ep.number);
                }}
                className="flex w-11 shrink-0 items-center justify-center border-l text-muted-foreground active:bg-accent"
              >
                <ChevronRight className="size-5" aria-hidden />
              </button>
            </div>
          );
        })}
    </div>
  );
}
