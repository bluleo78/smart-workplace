// 결재 표시 규칙 순수 함수 테스트(WP-3194) — 라벨·결재란 칸 글·이력 줄·칸 값 포맷·함 슬러그.
import { describe, expect, it } from 'vitest'

import { createApprovalSummary } from '@/test/kits/approval/factories'
import type { FormField, HistoryEntry, LineStep } from '@/types/approval'

import { boxFromSlug, boxPath, documentPath, MENU_ITEMS, menuItemOf, MY_STATUS_SLUGS } from './boxes'
import { actionLabel, formatFieldValue, historyLine, progressText, statusLabel, stepCellText, stepHeader } from './display'

const step = (over: Partial<LineStep>): LineStep => ({
  seq: 1,
  kind: 'APPROVAL',
  userId: 2,
  userName: '김팀장',
  state: 'WAITING',
  held: false,
  comment: null,
  actedAt: null,
  ...over,
})

const field = (type: FormField['type']): FormField => ({ key: 'k', label: '칸', type, required: false, options: [], help: '' })

describe('상태·진행 문구', () => {
  it('진행 중은 n/m, 그 밖은 상태 라벨', () => {
    expect(progressText({ status: 'IN_PROGRESS', doneSteps: 1, totalSteps: 3 })).toBe('진행 중 1/3')
    expect(progressText({ status: 'REJECTED', doneSteps: 1, totalSteps: 3 })).toBe('반려')
    expect(statusLabel('DRAFT')).toBe('임시 저장')
    expect(statusLabel('APPROVED')).toBe('완료')
    expect(statusLabel('WITHDRAWN')).toBe('회수')
    expect(createApprovalSummary().status).toBe('IN_PROGRESS')
  })
})

describe('결재란 칸 글', () => {
  it('상태별 문구', () => {
    expect(stepCellText(step({ state: 'APPROVED' }))).toBe('승인')
    expect(stepCellText(step({ state: 'AGREED' }))).toBe('동의')
    expect(stepCellText(step({ state: 'REJECTED' }))).toBe('반려')
    expect(stepCellText(step({ state: 'DISAGREED' }))).toBe('반대')
    expect(stepCellText(step({ state: 'CURRENT' }))).toBe('결재할 차례')
    expect(stepCellText(step({ state: 'CURRENT', kind: 'AGREEMENT' }))).toBe('합의할 차례')
    expect(stepCellText(step({ state: 'CURRENT', held: true }))).toBe('보류')
    expect(stepCellText(step({ state: 'WAITING' }))).toBe('대기')
  })
  it('머리글·동작 라벨', () => {
    expect(stepHeader('APPROVAL')).toBe('결재')
    expect(stepHeader('AGREEMENT')).toBe('합의')
    expect(actionLabel('REDRAFT')).toBe('재기안')
    expect(actionLabel('DELETE')).toBe('삭제')
  })
})

describe('historyLine', () => {
  const entry = (over: Partial<HistoryEntry>): HistoryEntry => ({
    action: 'APPROVE',
    actorId: 2,
    actorName: '김팀장',
    stepSeq: 1,
    comment: null,
    at: '2026-12-22T03:00:00Z',
    ...over,
  })
  it('의견이 있으면 덧붙인다', () => {
    expect(historyLine(entry({ comment: '확인' }))).toEqual({ at: '2026-12-22T03:00:00Z', text: '김팀장 승인 — 확인' })
    expect(historyLine(entry({ action: 'SUBMIT' })).text).toBe('김팀장 기안')
  })
  it('처리자가 지워졌으면 (알 수 없음)', () => {
    expect(historyLine(entry({ action: 'REJECT', actorName: null, comment: 'x' })).text).toBe('(알 수 없음) 반려 — x')
  })
})

describe('formatFieldValue', () => {
  const none = () => undefined
  it('금액·숫자', () => {
    expect(formatFieldValue(field('MONEY'), 12000, none)).toBe('12,000원')
    expect(formatFieldValue(field('NUMBER'), 1234567, none)).toBe('1,234,567')
  })
  it('기간은 한쪽이 비면 — 로', () => {
    expect(formatFieldValue(field('DATE_RANGE'), { start: '2026-12-29', end: '2026-12-31' }, none)).toBe('2026-12-29 ~ 2026-12-31')
    expect(formatFieldValue(field('DATE_RANGE'), { start: '2026-12-29' }, none)).toBe('2026-12-29 ~ —')
  })
  it('사용자는 이름 또는 #id', () => {
    expect(formatFieldValue(field('USER'), 7, none)).toBe('#7')
    expect(formatFieldValue(field('USER'), 7, () => '박대리')).toBe('박대리')
  })
  it('빈 값·문자열·어긋난 값', () => {
    expect(formatFieldValue(field('TEXT'), null, none)).toBe('—')
    expect(formatFieldValue(field('TEXT'), '', none)).toBe('—')
    expect(formatFieldValue(field('DATE_RANGE'), null, none)).toBe('—')
    expect(formatFieldValue(field('TEXTAREA'), '내용', none)).toBe('내용')
    expect(formatFieldValue(field('MONEY'), 'abc', none)).toBe('abc')
    expect(formatFieldValue(field('DATE_RANGE'), '2026-12-29', none)).toBe('2026-12-29')
  })
})

describe('함 슬러그', () => {
  it('슬러그 ↔ 서버 함', () => {
    expect(boxFromSlug('my-drafts')?.box).toBe('MY_DRAFTS')
    expect(boxFromSlug('pending')?.label).toBe('결재 대기')
    expect(boxFromSlug('x')).toBeNull()
  })
  it('제목 — 기안 상태 네 함은 「내 기안」, 나머지는 함 이름', () => {
    expect(boxFromSlug('my-rejected')).toMatchObject({ label: '반려', title: '내 기안' })
    expect(boxFromSlug('done')).toMatchObject({ label: '처리한 문서', title: '처리한 문서' })
    expect(boxFromSlug('department')).toMatchObject({ box: 'DEPARTMENT', label: '부서 문서함', title: '부서 문서함' })
  })
  it('메뉴 — 순서·이름·건수, 기안 상태 네 함은 「내 기안」', () => {
    expect(MENU_ITEMS.map((m) => [m.slug, m.label, m.showCount])).toEqual([
      ['pending', '결재 대기', true],
      ['upcoming', '결재 예정', true],
      ['done', '처리한 문서', false],
      ['reference', '참조', true],
      ['my-in-progress', '내 기안', true],
      ['my-drafts', '임시 저장', true],
      ['department', '부서 문서함', false],
    ])
    for (const slug of MY_STATUS_SLUGS) expect(menuItemOf(slug)?.slug).toBe('my-in-progress')
    expect(menuItemOf('my-drafts')?.slug).toBe('my-drafts')
    expect(menuItemOf('x')).toBeNull()
    expect(menuItemOf(null)).toBeNull()
  })
  it('경로', () => {
    expect(boxPath('pending')).toBe('/approval/pending')
    expect(documentPath(3, 'pending')).toBe('/approval/documents/3?box=pending')
    expect(documentPath(3)).toBe('/approval/documents/3')
  })
})
