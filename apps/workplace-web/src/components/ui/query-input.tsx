import { type LucideIcon, X } from 'lucide-react';
import { useCallback, useRef } from 'react';

import { SEARCH_QUERY_MAX_LENGTH } from '@/lib/searchLimits';
import { cn } from '@/lib/utils';

import { Input } from './input';

/** 검색 칸(SearchInput)·필터 칸(FilterInput)이 함께 받는 controlled 입력 Props. */
/**
 * 결과 목록을 고르는 검색 칸을 combobox 로 노출할 때 입력에 그대로 넘기는 속성(WP-2516) —
 * role·aria-expanded·aria-autocomplete·aria-activedescendant 와 방향키·Enter·한글 조합 처리.
 */
type ComboboxInputProps = Pick<
  React.InputHTMLAttributes<HTMLInputElement>,
  'role' | 'aria-expanded' | 'aria-autocomplete' | 'aria-activedescendant' | 'onKeyDown' | 'onCompositionEnd'
>;

export interface QueryInputProps extends ComboboxInputProps {
  placeholder?: string;
  /** 스크린리더용 접근 가능 이름. 미지정 시 placeholder를 대신 사용 */
  'aria-label'?: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  /** 이 입력이 바꾸는 결과 영역의 id — 보조기기가 입력과 결과의 관계를 알게 한다(WP-2486). */
  'aria-controls'?: string;
  /** 입력칸 data-testid(E2E 가 fill 할 대상). */
  inputTestId?: string;
  /**
   * 입력 요소 ref — 화면이 다른 단추(빈 상태 「검색 초기화」 등)에서 입력으로 포커스를 돌려줄 때 쓴다(WP-2786).
   * 지우기(X) 버튼의 포커스 복원은 내부 ref 로 하므로 그것만을 위해 이 prop 을 넘길 필요는 없다.
   */
  inputRef?: React.Ref<HTMLInputElement>;
}

interface QueryInputBaseProps extends QueryInputProps {
  /** 왼쪽 장식 아이콘 — 검색은 돋보기, 필터는 깔때기로 하는 일을 모양으로 구분한다(WP-1352). */
  icon: LucideIcon;
  /** 지우기 버튼의 접근 가능 이름 — 「검색어 지우기」/「입력 지우기」(필터 줄 「필터 지우기」와 겹치지 않게). */
  clearLabel: string;
}

/**
 * 아이콘 + 입력 + 지우기 버튼으로 된 한 줄 질의 칸의 공용 구현.
 * SearchInput·FilterInput 은 아이콘·지우기 라벨·기본 자리표시만 다르고 동작은 같아서 여기 하나로 모은다.
 * 화면 코드는 이 컴포넌트를 직접 쓰지 않고 SearchInput(상단 검색) 또는 FilterInput(목록 필터)을 쓴다.
 */
export function QueryInputBase({ icon: Icon, clearLabel, placeholder, 'aria-label': ariaLabel, 'aria-controls': ariaControls, value, onChange, className, inputTestId, inputRef, ...comboboxProps }: QueryInputBaseProps) {
  // 지우기 버튼은 값이 비면 사라진다 — 포커스가 그 버튼에 있었다면 body 로 떨어지므로 비운 뒤 입력으로 잇는다(WP-2786, ChannelBrowser 와 같은 규칙).
  const innerRef = useRef<HTMLInputElement | null>(null);
  // 화면이 넘긴 ref 와 내부 ref 를 함께 채운다(callback·object ref 모두).
  // useCallback: 렌더마다 새 함수면 React 가 키를 칠 때마다 ref 를 null·요소로 다시 불러, callback ref 를 넘긴 화면이 매번 풀렸다 붙는다.
  const setRefs = useCallback(
    (el: HTMLInputElement | null) => {
      innerRef.current = el;
      if (typeof inputRef === 'function') inputRef(el);
      else if (inputRef) (inputRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
    },
    [inputRef],
  );
  // 값이 있을 때만 노출되는 X(clear) 버튼 — 한 번에 입력을 비울 수 있게 한다.
  // 결과 0건 화면(EmptyState)의 「검색 초기화」는 화면이 onChange('') 와 함께 inputRef 로 입력에 포커스해야 한다 — 그 단추도 사라지며 포커스가 body 로 떨어진다(WP-2786).
  const hasValue = value.length > 0;

  return (
    <div className={cn('relative flex-1 max-w-sm', className)}>
      <Icon aria-hidden="true" className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        placeholder={placeholder}
        // aria-label: 스크린리더에서 입력 목적을 인식할 수 있도록 aria-label 전달.
        // placeholder는 VoiceOver/NVDA에서 accessible name으로 처리되지 않으므로 명시 필요.
        aria-label={ariaLabel ?? placeholder}
        aria-controls={ariaControls}
        // combobox 속성·키 처리는 그대로 입력에 넘긴다(WP-2516)
        {...comboboxProps}
        data-testid={inputTestId}
        ref={setRefs}
        value={value}
        // 입력 길이 상한 — 검색어·필터 값 모두 서버로 가므로 요청 줄 한도를 넘겨 목록이 실패하지 않게(WP-732)
        maxLength={SEARCH_QUERY_MAX_LENGTH}
        onChange={(e) => onChange(e.target.value)}
        className={cn('pl-9', hasValue && 'pr-9')}
      />
      {hasValue && (
        <button
          type="button"
          onClick={() => {
            onChange('');
            innerRef.current?.focus();
          }}
          aria-label={clearLabel}
          className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
