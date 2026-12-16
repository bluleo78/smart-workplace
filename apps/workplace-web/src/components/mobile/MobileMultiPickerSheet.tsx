// 모바일 다중 선택 바텀시트(WP-196) — 담당자처럼 여러 개를 고르는 값. 행을 탭해 토글하고, 시트가 닫힐 때(완료·바깥 탭·아래로 끌기)
// 한 번만 onClose(최종 선택)으로 알린다 — 데스크톱 AssigneePickerPopover 의 "닫을 때 집합 교체" 의미와 같다.
// WP-394: onCreate·createName 을 주면 createName 이 만들 이름을 돌려줄 때 「만들기」 행을 보이고, 만든 항목을 바로 선택한다.
import { Check, Plus } from 'lucide-react';
import { useState } from 'react';

import { cn, eulReul } from '@/lib/utils';

import { groupRuns, type PickerOption, searchOptions } from './MobilePickerSheet';
import { MOBILE_SHEET_ROW, MobileSheetShell } from './MobileSheetShell';

export function MobileMultiPickerSheet({
  open, onClose, title, options, value, searchable = false, testId = 'mobile-multi-picker-sheet', onCreate, createName, createError, countUnit = '개',
}: {
  open: boolean;
  onClose: (selected: string[]) => void;
  title: string;
  options: PickerOption[];
  value: string[];
  searchable?: boolean;
  testId?: string;
  /** 검색어로 새 항목을 만들고 그 value 를 돌려준다(실패하면 reject — 오류 표시는 호출부 몫). searchable 일 때만 쓰인다. */
  onCreate?: (name: string) => Promise<string>;
  /**
   * 검색어 → 만들 이름(이미 있거나 비면 null). 「이미 있음」 판정은 항목 종류마다 규칙이 달라 호출부가 준다 — 라벨은 데스크톱 선택기와 같은
   * labelNameToCreate(WP-1386). 없으면 만들기 행을 보이지 않는다.
   */
  createName?: (query: string) => string | null;
  /** 만들 이름의 화면 검증 — 오류 문구를 돌려주면 「만들기」 행 대신 그 문구를 보이고 만들지 않는다(라벨 쉼표 금지, WP-1386). */
  createError?: (name: string) => string | null;
  /** 안내 문구의 세는 단위 — 사람(담당자)은 「명」, 그 밖(라벨 등)은 「개」(WP-499). */
  countUnit?: '명' | '개';
}) {
  const [picked, setPicked] = useState<string[]>(value);
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  // 열릴 때마다 현재 값으로 다시 시작 — 지난번 열었다가 닫은 선택이 남지 않게. effect 대신 렌더 중 상태 조정
  // (React 권장 패턴, eslint-disable 불필요). 열린 동안 value 가 바뀌어도 사용자의 편집 중 선택은 덮지 않는다.
  // key 리마운트는 닫힘 애니메이션 중 체크가 초기화돼 깜빡이므로 쓰지 않는다.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setPicked(value);
      setQ('');
    }
  }
  const keyword = q.trim().toLowerCase();
  // 검색은 label + searchText(username·그룹명)로 맞추고 검색 중엔 group 머리를 걷는다 — 단일 시트와 같은 규칙(WP-2918, searchOptions).
  const shown = searchOptions(options, keyword);
  const toggle = (v: string) => setPicked((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]));
  // 만드는 중엔 닫지 않는다 — 새 항목이 picked 에 들기 전에 onClose 가 불리면 이슈에 안 붙는다.
  const close = () => {
    if (!creating) onClose(picked);
  };
  // 만들 이름 — 판정은 호출부의 createName(라벨은 데스크톱과 같은 labelNameToCreate, WP-1386). 이름이 있어도 createError 가 문구를 주면
  // 만들기 행 대신 그 문구를 보인다(라벨 쉼표 금지).
  const newName = searchable && onCreate && createName ? createName(q) : null;
  const createMessage = newName !== null ? (createError?.(newName) ?? null) : null;
  const canCreate = newName !== null && !createMessage;
  const create = async () => {
    if (!onCreate || newName === null || !canCreate || creating) return;
    setCreating(true);
    try {
      const v = await onCreate(newName);
      setPicked((p) => (p.includes(v) ? p : [...p, v]));
      setQ('');
    } catch {
      // 실패 안내는 onCreate 쪽(mutation onError)이 맡는다 — 시트는 검색어를 그대로 둬 다시 시도할 수 있게 한다.
    } finally {
      setCreating(false);
    }
  };

  return (
    <MobileSheetShell
      open={open}
      onClose={close}
      title={title}
      description={`${title}${eulReul(title)} 여러 ${countUnit} 고를 수 있습니다.`}
      testId={testId}
      autoFocus={searchable}
      headerAction={
        <button type="button" data-testid={`${testId}-done`} onClick={close} className="h-11 px-2 text-sm font-medium text-primary">
          완료
        </button>
      }
    >
      {searchable && (
        <div className="px-4 pb-2">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="검색"
            data-testid={`${testId}-search`}
            className="h-10 w-full rounded-md border bg-background px-3 text-base"
          />
        </div>
      )}
      <div role="listbox" aria-multiselectable aria-label={title} className="min-h-0 flex-1 overflow-y-auto py-1">
        {/* group 이 있는 행은 같은 group 끼리 role="group" + 머리 한 줄로 묶는다(WP-2918, 단일 시트와 같은 groupRuns). */}
        {groupRuns(shown.map((o) => {
          const on = picked.includes(o.value);
          return {
            group: o.group,
            groupKey: o.groupKey,
            node: (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={on}
                data-testid={`multi-option-${o.value}`}
                onClick={() => toggle(o.value)}
                className={cn(MOBILE_SHEET_ROW, on && 'font-medium')}
              >
                {o.icon}
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {o.hint && <span className="shrink-0 text-xs text-muted-foreground">{o.hint}</span>}
                <span className={cn('flex size-5 items-center justify-center rounded border', on && 'border-primary bg-primary text-primary-foreground')}>
                  {on && <Check className="size-3.5" aria-hidden />}
                </span>
              </button>
            ),
          };
        }))}
        {shown.length === 0 && !canCreate && !createMessage && <p className="px-4 py-6 text-center text-sm text-muted-foreground">결과가 없습니다</p>}
        {createMessage && (
          <p role="alert" data-testid={`${testId}-create-error`} className="border-t px-4 py-3 text-sm text-destructive">
            {createMessage}
          </p>
        )}
        {canCreate && (
          <button
            type="button"
            data-testid={`${testId}-create`}
            onClick={create}
            disabled={creating}
            className={cn(MOBILE_SHEET_ROW, 'border-t disabled:opacity-60')}
          >
            <Plus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium">「{newName}」</span> {title} 만들기
            </span>
          </button>
        )}
      </div>
    </MobileSheetShell>
  );
}
