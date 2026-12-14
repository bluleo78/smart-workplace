// 이슈 상세 사이클 피커 트리거(입력칸) 안에 무엇을 그릴지 정한다(WP-2835).
// 칸이 좁은 속성 레일에서 칩이 줄바꿈으로 칸을 밀어내지 않도록 많으면 「첫 이름 외 N」 으로 줄인다.

/** 트리거 안에 이름 칩을 그대로 보이는 최대 개수. 이보다 많으면 첫 칩 + 「외 N」. */
export const CYCLE_TRIGGER_MAX_CHIPS = 2

type CycleRef = { id: number; name: string }

/** 트리거에 그릴 칩(items)과 칩 뒤 「외 N」 의 N(more, 0 이면 붙이지 않음). items 가 비면 「없음」. */
export type CycleTriggerDisplay = { items: CycleRef[]; more: number }

/** 트리거에 보이는 글자(이름들 + 「외 N」) — 접근 이름의 값 조각이 화면 글자와 같도록 화면과 같은 규칙으로 만든다(Label in Name). 비면 빈 문자열. */
export function cycleTriggerText(display: CycleTriggerDisplay): string {
  const names = display.items.map((c) => c.name).join(', ')
  return display.more > 0 ? `${names} 외 ${display.more}` : names
}

/** 붙은 사이클 목록 → 트리거 표시. 최대 개수까지는 전부 칩, 넘으면 첫 칩 + 나머지 수. */
export function cycleTriggerDisplay(attached: CycleRef[]): CycleTriggerDisplay {
  if (attached.length <= CYCLE_TRIGGER_MAX_CHIPS) return { items: attached, more: 0 }
  return { items: attached.slice(0, 1), more: attached.length - 1 }
}
