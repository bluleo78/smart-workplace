// 결재 양식 편집 초안 순수 로직 테스트(WP-3192).
import { describe, expect, it } from 'vitest'

import type { ApprovalForm, ApprovalFormField } from '@/types/approval'

import {
  type ApprovalFormDraft,
  changeFieldType,
  draftFromForm,
  draftToRequest,
  moveItem,
  newField,
  nextFieldKey,
  validateFormDraft,
} from './approvalFormDraft'

function field(key: string, over: Partial<ApprovalFormField> = {}): ApprovalFormField {
  return { key, label: key, type: 'TEXT', required: false, options: [], help: '', ...over }
}

function draft(over: Partial<ApprovalFormDraft> = {}): ApprovalFormDraft {
  return { ...draftFromForm(), name: '휴가', ...over }
}

describe('nextFieldKey', () => {
  // 서버 칸 key 규칙(ApprovalFormValidator): ^[a-z][a-z0-9_]{0,39}$
  const SERVER_KEY = /^[a-z][a-z0-9_]{0,39}$/
  it('서버 key 규칙 안의 field_ 접두 고유 토큰이다', () => {
    const key = nextFieldKey([])
    expect(key).toMatch(/^field_[a-z0-9]+$/)
    expect(key).toMatch(SERVER_KEY)
  })
  it('현재 칸의 key 와 겹치지 않는다', () => {
    const first = nextFieldKey([])
    expect(nextFieldKey([field(first)])).not.toBe(first)
  })
  it('지운 칸 key 를 다시 쓰지 않는다', () => {
    const a = field(nextFieldKey([]))
    const b = field(nextFieldKey([a]))
    // b 를 지운 뒤 다시 더해도 b 의 key 가 돌아오지 않는다 — 임시 저장 문서의 옛 값이 새 칸에 붙는 일을 막는다.
    const c = nextFieldKey([a])
    expect(c).not.toBe(b.key)
    expect(c).not.toBe(a.key)
  })
})

describe('newField', () => {
  it('빈 한 줄 글 칸을 새 키로 만든다', () => {
    const made = newField([field('field_1')])
    expect(made.key).toMatch(/^field_[a-z0-9]+$/)
    expect(made.key).not.toBe('field_1')
    expect(made).toEqual({ key: made.key, label: '', type: 'TEXT', required: false, options: [], help: '' })
  })
})

describe('moveItem', () => {
  it('위로·아래로 옮긴다', () => {
    expect(moveItem(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c'])
    expect(moveItem(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b'])
  })
  it('경계 밖이면 같은 순서의 복사본', () => {
    const list = ['a', 'b']
    const up = moveItem(list, 0, -1)
    expect(up).toEqual(['a', 'b'])
    expect(up).not.toBe(list)
    expect(moveItem(list, 1, 1)).toEqual(['a', 'b'])
  })
})

describe('changeFieldType', () => {
  it('SELECT 에서 다른 종류로 바꾸면 options 를 비운다', () => {
    const f = field('k', { type: 'SELECT', options: ['a', 'b'] })
    expect(changeFieldType(f, 'TEXT')).toMatchObject({ type: 'TEXT', options: [] })
  })
  it('SELECT 로 바꿔도 기존 options 를 유지한다', () => {
    const f = field('k', { type: 'SELECT', options: ['a'] })
    expect(changeFieldType(f, 'SELECT').options).toEqual(['a'])
  })
})

describe('validateFormDraft', () => {
  it('정상이면 null', () => {
    expect(validateFormDraft(draft())).toBeNull()
  })
  it('이름이 비었다', () => {
    expect(validateFormDraft(draft({ name: '  ' }))).toBe('이름을 입력해 주세요')
  })
  it('칸 이름이 비었다', () => {
    expect(validateFormDraft(draft({ fields: [field('a'), field('b', { label: ' ' })] }))).toBe(
      '2번째 칸 이름을 입력해 주세요',
    )
  })
  it('SELECT 선택지가 없다', () => {
    const f = field('a', { label: '구분', type: 'SELECT', options: [' ', ''] })
    expect(validateFormDraft(draft({ fields: [f] }))).toBe('구분 칸의 선택지를 한 개 이상 입력해 주세요')
  })
  it('SELECT 선택지가 중복되었다', () => {
    const f = field('a', { label: '구분', type: 'SELECT', options: ['가', ' 가 '] })
    expect(validateFormDraft(draft({ fields: [f] }))).toBe('구분 칸의 선택지가 중복되었습니다')
  })
  it('단계에 사람이 없다', () => {
    expect(validateFormDraft(draft({ steps: [{ kind: 'APPROVAL', userId: 1 }, { kind: 'AGREEMENT', userId: null }] }))).toBe(
      '2번째 결재선 단계의 사람을 골라 주세요',
    )
  })
  // 편집 줄의 이름과 같은 번호여야 한다 — 참조는 세지 않는다(WP-3399).
  it('참조 뒤의 단계에 사람이 없다', () => {
    expect(validateFormDraft(draft({ steps: [{ kind: 'REFERENCE', userId: 1 }, { kind: 'APPROVAL', userId: null }] }))).toBe(
      '1번째 결재선 단계의 사람을 골라 주세요',
    )
  })
  it('참조에 사람이 없다', () => {
    expect(validateFormDraft(draft({ steps: [{ kind: 'APPROVAL', userId: 1 }, { kind: 'REFERENCE', userId: null }] }))).toBe(
      '참조할 사람을 골라 주세요',
    )
  })
  it('같은 사람이 두 번', () => {
    expect(validateFormDraft(draft({ steps: [{ kind: 'APPROVAL', userId: 1 }, { kind: 'REFERENCE', userId: 1 }] }))).toBe(
      '같은 사람을 결재선에 두 번 넣을 수 없습니다',
    )
  })
})

describe('draft 변환', () => {
  const form: ApprovalForm = {
    id: 1, builtInCode: null, name: '출장', description: '설명', bodyTemplate: '본문',
    fields: [field('b'), field('a')],
    defaultLine: { orgApprovers: false, steps: [{ kind: 'APPROVAL', userId: 7 }] },
    enabled: false, sortOrder: 3, version: 4, updatedAt: '2026-12-22T00:00:00Z',
  }
  it('없으면 빈 새 양식', () => {
    expect(draftFromForm()).toEqual({
      name: '', description: '', bodyTemplate: '', enabled: true, fields: [], orgApprovers: true, steps: [],
    })
  })
  it('양식에서 초안을 만든다', () => {
    const d = draftFromForm(form)
    expect(d).toMatchObject({ name: '출장', enabled: false, orgApprovers: false })
    expect(d.steps).toEqual([{ kind: 'APPROVAL', userId: 7 }])
  })
  it('요청은 순서를 유지하고 이름·칸을 trim 하되 본문은 그대로 두며 version 을 싣는다', () => {
    const d = draft({
      name: ' 출장 ', description: ' 설명 ', bodyTemplate: ' 본문\n  들여쓰기 ',
      fields: [
        field('z', { label: ' 나중 ' }),
        field('a', { label: '구분', type: 'SELECT', options: [' 가 ', '', '나'], help: ' 도움 ' }),
      ],
      steps: [{ kind: 'APPROVAL', userId: 5 }, { kind: 'REFERENCE', userId: null }],
    })
    const req = draftToRequest(d, 9)
    expect(req.fields?.map((f) => f.key)).toEqual(['z', 'a'])
    expect(req.fields?.[0].label).toBe('나중')
    expect(req.fields?.[1]).toMatchObject({ options: ['가', '나'], help: '도움' })
    expect(req).toMatchObject({ name: '출장', description: '설명', bodyTemplate: ' 본문\n  들여쓰기 ', version: 9, enabled: true })
    expect(req.defaultLine).toEqual({ orgApprovers: true, steps: [{ kind: 'APPROVAL', userId: 5 }] })
  })
  it('version 이 없으면 싣지 않는다', () => {
    expect('version' in draftToRequest(draft())).toBe(false)
  })
})
