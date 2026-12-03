// 이슈 템플릿 채우기 규칙 순수 함수 테스트 (WP-2311).
import { describe, expect, it } from 'vitest';

import type { IssueTemplateResponse } from '@/types/issueTemplate';

import { defaultTemplateOf, isBodyReplaceable, planTemplateFill } from './issueTemplateFill';

const 라벨1 = { id: 1, name: '버그', color: '#ff0000' };
const base = { body: '쓴 글', lastAppliedBody: null, priorityTouched: false, labelsTouched: false };

function tpl(id: number, isDefault: boolean): IssueTemplateResponse {
  return {
    id, projectId: 1, typeId: 1, name: 'T' + id, body: '', defaultPriority: null,
    isDefault, position: id, labels: [],
  };
}

describe('isBodyReplaceable', () => {
  it('공백뿐이면 덮어쓸 수 있다', () => {
    expect(isBodyReplaceable('', null)).toBe(true);
    expect(isBodyReplaceable(' \n ', null)).toBe(true);
    expect(isBodyReplaceable('쓴 글', null)).toBe(false);
  });
  it('직전에 넣은 템플릿 원문과 글자 그대로 같을 때만 덮어쓴다', () => {
    expect(isBodyReplaceable('T', 'T')).toBe(true);
    expect(isBodyReplaceable('T ', 'T')).toBe(false);
  });
});

describe('planTemplateFill', () => {
  const t = { defaultPriority: 'HIGH' as const, labels: [라벨1] as never };
  it('쓴 글이 있으면 본문은 두고 나머지는 채운다', () => {
    expect(planTemplateFill(base, t)).toEqual({ applyBody: false, applyPriority: true, applyLabels: true });
  });
  it('손댄 칸은 채우지 않는다', () => {
    expect(planTemplateFill({ ...base, priorityTouched: true }, t).applyPriority).toBe(false);
    expect(planTemplateFill({ ...base, labelsTouched: true }, t).applyLabels).toBe(false);
  });
  it('기본 우선순위가 없으면 우선순위를 채우지 않는다', () => {
    expect(planTemplateFill(base, { ...t, defaultPriority: null }).applyPriority).toBe(false);
  });
  it('템플릿 없음이면 우선순위·라벨은 두고 본문만 비울 수 있다', () => {
    expect(planTemplateFill({ ...base, body: '' }, null)).toEqual({ applyBody: true, applyPriority: false, applyLabels: false });
    expect(planTemplateFill(base, null).applyBody).toBe(false);
  });
});

describe('defaultTemplateOf', () => {
  it('기본 표시된 것을 고르고 없으면 null', () => {
    expect(defaultTemplateOf([])).toBeNull();
    expect(defaultTemplateOf([tpl(1, false), tpl(2, true)])?.id).toBe(2);
    expect(defaultTemplateOf([tpl(1, false)])).toBeNull();
  });
});
