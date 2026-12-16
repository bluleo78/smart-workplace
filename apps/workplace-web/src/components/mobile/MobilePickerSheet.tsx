// 모바일 단일 선택 바텀시트 — 상태·우선순위·에픽·담당자 등 "목록에서 하나 고르기"의 공용 부품(WP-193~196).
// 선택하면 onSelect 후 닫힌다. searchable 이면 상단 검색창(키보드는 시트 안에서만 — 시트·키보드 동시 표시 원칙상 바깥 입력칸은 이미 blur).
// 그래버·제목 줄·safe-area 등 시트 껍데기는 MobileSheetShell 이 맡는다.
// 옵션에 detail 이 있으면 행 끝에 「›」 버튼을 붙인다 — 선택 버튼 안에 중첩할 수 없어 형제로 둔다.
import { Check, ChevronRight } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { SELECTED_ROW_CLASS } from '@/lib/selectionStyles';
import { cn } from '@/lib/utils';

import { MOBILE_SHEET_ROW, MobileSheetShell } from './MobileSheetShell';

export interface PickerOption {
  value: string;
  label: string;
  icon?: ReactNode;
  /** 묶음 머리 — 앞 행과 값이 다르면 이 행 앞에 머리 한 줄을 그린다(같은 값이 이어지면 한 번만, WP-2357). 없으면 머리 없음. */
  group?: string;
  /**
   * 묶음을 가르는 안정 키(WP-2918). 있으면 이어진 행을 묶는 기준·React key 로 group(머리 글자) 대신 이 값을 쓴다 —
   * 머리 글자가 같은 서로 다른 구역(관리자가 만든 「그룹 없음」 그룹 vs 그룹 없는 AI)이 합쳐지거나 key 가 겹치지 않게. 없으면 group 을 그대로 쓴다.
   */
  groupKey?: string;
  /** 이름 아래 한 줄 부제(예: 만든 사람, WP-2357). */
  sub?: ReactNode;
  /** 오른쪽 보조 정보(개수·진행률 등). */
  hint?: ReactNode;
  /**
   * 검색에서 label 과 함께 맞출 글(예: 담당자의 username·그룹명, WP-2918). 없으면 label 만.
   * 이 값이 있는 옵션은 검색 중 group 머리도 걷는다(구역이 걸러져 빈 머리가 남지 않게 평평한 목록으로) — 없는 옵션(에픽·템플릿)은 머리를 유지한다(WP-2357).
   */
  searchText?: string;
  /** 검색 중에는 hint 대신 이 보조 정보를 그린다(예: 구역 머리가 걷힌 담당자 목록의 AI 배지+그룹 꼬리표, WP-2918). 없으면 hint 그대로. */
  searchHint?: ReactNode;
  /** 이름 글자에 더할 클래스 — 끝난 에픽의 흐림·삭선처럼 행마다 이름 모양이 다를 때(WP-2101). */
  labelClassName?: string;
  /** 행 끝 「›」 보조 버튼(예: 에픽 상세 열기, WP-227) — 행 탭(선택)과 별개로 동작한다. 누르면 시트를 닫고 실행. */
  detail?: { label: string; onOpen: () => void };
}

/**
 * 검색어로 옵션을 거른다(WP-2918) — label 에 searchText(username·그룹명 등)를 더해 맞춘다. 검색어가 없으면 그대로.
 * searchText 가 있는 옵션(담당자)은 검색 중 group 머리를 걷고 hint 를 searchHint 로 바꾼다(구역 머리가 걷힌 평평한 목록에서도 AI 가 알아보이게).
 * 단일·다중 시트가 같은 규칙을 쓰도록 여기 한 곳에 둔다.
 */
// eslint-disable-next-line react-refresh/only-export-components -- 순수 보조 함수라 같은 파일에 둔다(MobileMultiPickerSheet 가 같이 쓴다)
export function searchOptions(options: PickerOption[], keyword: string): PickerOption[] {
  if (!keyword) return options;
  return options
    .filter((o) => `${o.label} ${o.searchText ?? ''}`.toLowerCase().includes(keyword))
    .map((o) => (o.searchText === undefined ? o : { ...o, group: undefined, groupKey: undefined, hint: o.searchHint ?? o.hint }));
}

/**
 * 같은 group 이 이어진 행을 role="group" aria-label 로 감싸고 머리 한 줄을 단다(데스크톱 SelectGroup 과 맞춤, WP-2357).
 * 보이는 행 기준이라 검색으로 걸러져도 머리가 맞게 나온다. group 이 없는 행은 그대로 둔다(기존 사용처 불변).
 */
// eslint-disable-next-line react-refresh/only-export-components -- 순수 렌더 보조 함수라 같은 파일에 둔다(MobileMultiPickerSheet 가 같이 쓴다, WP-2918)
export function groupRuns(items: { group?: string; groupKey?: string; node: ReactNode }[]): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  while (i < items.length) {
    const g = items[i].group;
    // 묶음을 가르는 기준 — groupKey 가 있으면 머리 글자가 같아도 다른 구역으로 본다(WP-2918).
    const k = items[i].groupKey ?? g;
    let j = i + 1;
    if (g) while (j < items.length && (items[j].groupKey ?? items[j].group) === k) j++;
    if (!g) out.push(items[i].node);
    else {
      out.push(
        // key 는 묶음 키(없으면 이름) — 앞 묶음이 검색으로 걸러져 위치가 바뀌어도 같은 노드를 재사용한다.
        // 전제: 같은 묶음 키는 이어서 한 번만 나온다(옵션이 묶음별로 정렬돼 있다) — 떨어져 두 번 나오면 key 가 겹친다.
        <div key={`group-${k}`} role="group" aria-label={g}>
          <div aria-hidden data-testid="picker-group" className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground">{g}</div>
          {items.slice(i, j).map((x) => x.node)}
        </div>,
      );
    }
    i = j;
  }
  return out;
}

export function MobilePickerSheet({
  open, onClose, title, options, value, onSelect, searchable = false, testId = 'mobile-picker-sheet', headerAction, listFooter, reserveCheck = false,
  wrapLabels = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  options: PickerOption[];
  /** 현재 값 — ✓ 표시. 없으면 null. */
  value: string | null;
  onSelect: (value: string) => void;
  searchable?: boolean;
  testId?: string;
  /** 제목 줄 오른쪽 액션(예: 「에픽 만들기」). 없으면 제목만 렌더한다. */
  headerAction?: ReactNode;
  /**
   * 옵션 목록 아래에 붙는 영역. 함수면 현재 검색어·닫기 함수(검색어도 비움)·검색어에 맞은 옵션 수를 받는다(WP-245, WP-1039). null 을 돌려주면
   * 옵션이 0건일 때 「결과가 없습니다」를 띄운다 — 요소를 돌려주면 그 안내도 footer 가 맡는다(matchedCount 로 판단).
   */
  listFooter?: ReactNode | ((ctx: { close: () => void; keyword: string; matchedCount: number }) => ReactNode);
  /** 미선택 줄에도 ✓ 자리를 비워 둔다 — hint 가 줄마다 같은 x 에 서야 하는 시트(진행률 등)용. 선택된 줄만 hint 가 밀리지 않게. */
  reserveCheck?: boolean;
  /** 이름을 한 줄 말줄임 대신 두 줄까지 보인다 — 서로 앞부분만 같은 긴 이름(상태 30자 등)을 구별해야 하는 시트용. */
  wrapLabels?: boolean;
}) {
  const [q, setQ] = useState('');
  const keyword = q.trim().toLowerCase();
  const shown = searchOptions(options, keyword);
  // 한 행이라도 「›」가 있으면 없는 행에도 같은 폭 자리를 비워 ✓·힌트 열을 맞춘다.
  const hasDetail = options.some((o) => o.detail);
  const close = () => {
    setQ('');
    onClose();
  };
  const footer = typeof listFooter === 'function' ? listFooter({ close, keyword, matchedCount: shown.length }) : listFooter;

  return (
    <MobileSheetShell
      open={open}
      onClose={close}
      title={title}
      description={`${title} 중 하나를 고르세요.`}
      testId={testId}
      headerAction={headerAction}
      // 검색 없는 시트는 열릴 때 첫 항목에 포커스를 주지 않는다(모바일에서 포커스 링이 튀어 보임).
      autoFocus={searchable}
    >
      {searchable && (
        <div className="px-4 pb-2">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="검색"
            data-testid={`${testId}-search`}
            // 16px 미만이면 iOS 가 입력 시 화면을 확대한다.
            className="h-10 w-full rounded-md border bg-background px-3 text-base"
          />
        </div>
      )}
      <div role="listbox" aria-label={title} className="min-h-0 flex-1 overflow-y-auto py-1">
        {groupRuns(shown.map((o) => {
          const selected = o.value === value;
          const optionButton = (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={selected}
              data-testid={`picker-option-${o.value}`}
              onClick={() => {
                close();
                onSelect(o.value);
              }}
              // 상세 버튼이 붙는 행은 선택 막대·배경을 바깥 래퍼가 맡고(아래), 굵기는 상속받는다.
              className={cn(MOBILE_SHEET_ROW, wrapLabels && 'py-2', hasDetail && 'min-w-0 flex-1', selected && !hasDetail && SELECTED_ROW_CLASS)}
            >
              {o.icon}
              {o.sub ? (
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn(wrapLabels ? 'line-clamp-2 wrap-break-word break-keep' : 'truncate', o.labelClassName)}>{o.label}</span>
                  <span className="truncate text-xs font-normal text-muted-foreground">{o.sub}</span>
                </span>
              ) : (
                <span className={cn('min-w-0 flex-1', wrapLabels ? 'line-clamp-2 wrap-break-word break-keep' : 'truncate', o.labelClassName)}>{o.label}</span>
              )}
              {/* hint 는 선택 줄(font-semibold)에서도 보통 굵기 — 굵기가 바뀌면 ch 폭이 달라져 줄마다 위치가 어긋난다. */}
              {o.hint && <span className="shrink-0 text-xs font-normal text-muted-foreground">{o.hint}</span>}
              {selected ? <Check className="text-primary" aria-hidden /> : reserveCheck && <span className="size-5 shrink-0" aria-hidden />}
            </button>
          );
          // 묶음 머리·role="group" 은 아래 groupRuns 가 이어진 같은 group 행끼리 묶어 단다.
          if (!hasDetail) return { group: o.group, groupKey: o.groupKey, node: optionButton };
          const { detail } = o;
          return { group: o.group, groupKey: o.groupKey, node: (
            // 행 key 는 값 — 위치가 바뀌어도 DOM 을 유지한다(Fragment 대신 바깥 div 가 key 를 가진다).
            <div key={o.value} className={cn('flex items-stretch', selected && SELECTED_ROW_CLASS)}>
              {optionButton}
              {detail ? (
                <button
                  type="button"
                  aria-label={detail.label}
                  data-testid={`picker-option-${o.value}-detail`}
                  onClick={() => {
                    close();
                    detail.onOpen();
                  }}
                  // 보이는 폭 44px · 행 높이 그대로(≥44px) — 터치 영역 기준 충족. 왼쪽 구분선으로 행 탭 영역과 나눈다.
                  className="flex w-11 shrink-0 items-center justify-center border-l text-muted-foreground active:bg-accent"
                >
                  <ChevronRight className="size-5" aria-hidden />
                </button>
              ) : (
                <span className="w-11 shrink-0" aria-hidden />
              )}
            </div>
          ) };
        }))}
        {footer}
        {shown.length === 0 && !footer && <p className="px-4 py-6 text-center text-sm text-muted-foreground">결과가 없습니다</p>}
      </div>
    </MobileSheetShell>
  );
}
