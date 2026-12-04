// 이슈 템플릿 채우기 규칙 순수 함수 테스트 (WP-2311).
import { describe, expect, it } from 'vitest';

import type { IssueTemplateResponse } from '@/types/issueTemplate';

import { defaultTemplateOf, isBodyReplaceable, planTemplateFill } from './issueTemplateFill';

const base = { body: '쓴 글', lastAppliedBody: null, priorityTouched: false, labelsTouched: false };

function tpl(id: number, isDefault: boolean): IssueTemplateResponse {
  return {
    id, projectId: 1, typeId: 1, name: 'T' + id, body: '', defaultPriority: null,
    isDefault, position: id, labels: [], createdBy: null, viewerCanManage: true,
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
  it('쓴 글이 있으면 본문은 두고 손대지 않은 칸은 덮는다', () => {
    expect(planTemplateFill(base)).toEqual({ applyBody: false, applyPriority: true, applyLabels: true });
  });
  it('손댄 칸은 덮지 않는다', () => {
    expect(planTemplateFill({ ...base, priorityTouched: true }).applyPriority).toBe(false);
    expect(planTemplateFill({ ...base, labelsTouched: true }).applyLabels).toBe(false);
  });
  it('본문이 비었거나 직전 템플릿 원문이면 본문도 덮는다', () => {
    expect(planTemplateFill({ ...base, body: '' }).applyBody).toBe(true);
    expect(planTemplateFill({ ...base, body: 'T', lastAppliedBody: 'T' }).applyBody).toBe(true);
  });
});

describe('defaultTemplateOf', () => {
  it('기본 표시된 것을 고르고 없으면 null', () => {
    expect(defaultTemplateOf([])).toBeNull();
    expect(defaultTemplateOf([tpl(1, false), tpl(2, true)])?.id).toBe(2);
    expect(defaultTemplateOf([tpl(1, false)])).toBeNull();
  });
});
