import { useId } from 'react';

/**
 * 실시간 검증 안내(FieldError)와 그 안내를 가리키는 입력칸을 잇는 값 — 안내 리전 id 와 칸에 줄 ARIA 속성(WP-1934).
 * 안내가 떠 있는 동안만 칸이 오류(aria-invalid)이고 안내를 가리킨다(aria-describedby) — 빈 리전은 가리키지 않는다.
 * id 는 useId 로 만들어 같은 화면에 같은 폼이 둘 떠도 겹치지 않는다.
 *
 * 사용: `const hint = useFieldHint(!!message)` → `<Input {...hint.inputProps} />` · `<FieldError id={hint.id}>{message}</FieldError>`
 * 제출 실패 안내(FormError)도 같은 방식으로 잇는다 — FormError 는 빈 안내를 그리지 않으므로 `!!message` 로 켜야 없는 문단을 가리키지 않는다.
 */
export function useFieldHint(active: boolean) {
  const id = useId();
  return {
    id,
    inputProps: {
      'aria-invalid': active || undefined,
      'aria-describedby': active ? id : undefined,
    },
  };
}
