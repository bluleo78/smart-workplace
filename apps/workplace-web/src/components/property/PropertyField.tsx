import { type ReactNode, useId } from 'react';

/**
 * 이슈 상세 속성 레일의 한 칸 — 라벨 줄(라벨 + 오른쪽 보조 동작)과 그 아래 입력 본문(WP-2835).
 * 칸마다 제각각이던 라벨·간격을 한 곳에서 맞춘다. 라벨과 본문 사이 간격은 라벨 줄의 mb-1 이 맡는다 —
 * 본문 블록끼리의 간격(mt-*)은 본문이 정하도록 감싸개가 space-y 를 걸지 않는다. 색은 시맨틱 토큰만 쓴다.
 * 접근성: 라벨에 id 를 주고 감싼 요소를 role="group" + aria-labelledby 로 이름 붙인다 — 일정 그룹 다섯 칸이
 * 같은 방식으로 이름을 가져 영역 이동·제목 읽기에서 빠지지 않는다(제목 태그를 span 으로 통일하면서 잃은 이름을 되살린다).
 */
export function PropertyField({
  label,
  labelId,
  labelHidden = false,
  action,
  testId,
  children,
}: {
  label: string;
  /** 라벨 id — 안 주면 자동으로 만든다(같은 화면에 칸이 여럿 떠도 겹치지 않게). */
  labelId?: string;
  /** true 면 라벨을 화면에서 숨기고 접근 이름으로만 둔다 — 시트 제목이 이미 같은 말을 할 때(제목 중복 방지). */
  labelHidden?: boolean;
  /** 라벨 줄 오른쪽에 두는 보조 동작(예: 추가 단추). */
  action?: ReactNode;
  testId?: string;
  children: ReactNode;
}) {
  const autoId = useId();
  const headingId = labelId ?? `${autoId}-label`;
  const labelEl = (
    <span id={headingId} className={labelHidden ? 'sr-only' : 'text-xs font-medium text-muted-foreground'}>
      {label}
    </span>
  );
  return (
    <div data-testid={testId} role="group" aria-labelledby={headingId}>
      {labelHidden && !action ? (
        // 라벨을 숨기고 보조 동작도 없으면 라벨 줄(mb-1·min-h-6)을 그리지 않는다 — 빈 띠가 남지 않게 접근 이름만 둔다.
        labelEl
      ) : (
        <div className="mb-1 flex min-h-6 items-center justify-between gap-2">
          {labelEl}
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

/** 속성 칸의 빈 값 표기 — 「없음」을 흐린 글자로(WP-2835, 일정 그룹 칸들이 같은 모양을 쓴다). */
export function NoneValue() {
  return <span className="text-muted-foreground">없음</span>;
}
