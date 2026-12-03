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
 * 템플릿(없으면 null)을 지금 상태에 넣을 때 어느 칸을 덮어쓸지.
 * 템플릿이 null 이면 우선순위·라벨은 건드리지 않고, 본문만 직전 템플릿 원문일 때 비운다.
 */
export function planTemplateFill(
  state: TemplateFillState,
  template: Pick<IssueTemplateResponse, 'defaultPriority' | 'labels'> | null,
): TemplateFill {
  return {
    applyBody: isBodyReplaceable(state.body, state.lastAppliedBody),
    applyPriority: template !== null && template.defaultPriority !== null && !state.priorityTouched,
    applyLabels: template !== null && !state.labelsTouched,
  };
}

/** 유형의 기본 템플릿 — isDefault 인 것, 없으면 null(첫 템플릿으로 대신하지 않는다). 목록은 그 유형 것만 넘긴다. */
export function defaultTemplateOf(templates: IssueTemplateResponse[]): IssueTemplateResponse | null {
  return templates.find((t) => t.isDefault) ?? null;
}
