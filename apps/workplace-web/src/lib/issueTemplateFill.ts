// 이슈 템플릿 채우기 규칙(WP-2311) — 새 이슈 창에서 템플릿을 고를 때 어느 칸을 덮어쓸지 정하는 순수 함수.
// 사용자가 직접 쓴 내용을 템플릿이 지우지 않게 하는 것이 목적이다.

import type { IssueTemplateResponse } from '@/types/issueTemplate';

/** 지금 폼 상태 — 본문, 직전에 넣은 템플릿 원문, 우선순위·라벨을 사용자가 손댔는지. */
export interface TemplateFillState {
  body: string;
  lastAppliedBody: string | null;
  priorityTouched: boolean;
  labelsTouched: boolean;
}

/** 칸별로 템플릿 값을 넣을지 여부. */
export interface TemplateFill {
  applyBody: boolean;
  applyPriority: boolean;
  applyLabels: boolean;
}

/** 본문을 덮어써도 되는가 — 공백뿐이거나 직전에 넣은 템플릿 원문(lastAppliedBody)과 글자 그대로 같다. */
export function isBodyReplaceable(body: string, lastAppliedBody: string | null): boolean {
  return body.trim() === '' || (lastAppliedBody !== null && body === lastAppliedBody);
}

/**
 * 템플릿을 지금 상태에 넣을 때(「템플릿 없음」·기본 템플릿 없는 유형 포함) 어느 칸을 덮어쓸지.
 * 우선순위·라벨은 사람이 손대지 않았으면 늘 덮는다 — 값은 새 템플릿의 것이거나(없으면) 기본값(MID·라벨 없음)이라,
 * 앞 템플릿이 넣은 값이 템플릿을 바꾼 뒤에도 남지 않는다. 손댄 칸은 그대로 둔다. 본문은 직전 템플릿 원문일 때만 덮는다.
 */
export function planTemplateFill(state: TemplateFillState): TemplateFill {
  return {
    applyBody: isBodyReplaceable(state.body, state.lastAppliedBody),
    applyPriority: !state.priorityTouched,
    applyLabels: !state.labelsTouched,
  };
}

/** 유형의 기본 템플릿 — isDefault 인 것, 없으면 null(첫 템플릿으로 대신하지 않는다). 목록은 그 유형 것만 넘긴다. */
export function defaultTemplateOf(templates: IssueTemplateResponse[]): IssueTemplateResponse | null {
  return templates.find((t) => t.isDefault) ?? null;
}
