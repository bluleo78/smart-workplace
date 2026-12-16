// memberOptions — 모바일 담당자 시트 옵션의 구역 순서·group·검색 보조(WP-2918).
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'

import { MobilePickerSheet } from '@/components/mobile/MobilePickerSheet'

import { memberOptions } from './issuePropOptions'

// 그룹명(검수팀)이 어떤 이름(label)에도 없게 둔다 — 그룹명 검색이 searchText 경로로만 맞는지 보려는 것.
const dev = { id: 5, name: '검수팀', sortOrder: 0 }
const members = [
  { userId: 1, username: 'me', name: '나', kind: 'HUMAN' as const },
  { userId: 90, username: 'free', name: '자유AI', kind: 'AGENT' as const, agentGroup: null },
  { userId: 91, username: 'devbot', name: '리뷰봇', kind: 'AGENT' as const, agentGroup: dev },
  { userId: 2, username: 'kim', name: '김개발', kind: 'HUMAN' as const },
]

describe('memberOptions', () => {
  test('사람 → AI · 그룹 → AI · 그룹 없음 순으로 펴고 group 에 머리말을 단다', () => {
    const opts = memberOptions(members)
    expect(opts.map((o) => [o.value, o.group])).toEqual([
      ['1', '사람'],
      ['2', '사람'],
      ['91', 'AI · 검수팀'],
      ['90', 'AI · 그룹 없음'],
    ])
  })

  test('검색 글(searchText)에 username 과 그룹명이 들고, AI 행만 검색 보조(searchHint)가 있다', () => {
    const byValue = Object.fromEntries(memberOptions(members).map((o) => [o.value, o]))
    expect(byValue['91'].searchText).toBe('devbot 검수팀')
    expect(byValue['90'].searchText).toBe('free')
    expect(byValue['91'].searchHint).toBeTruthy()
    expect(byValue['1'].searchHint).toBeFalsy()
    // 구역 안(검색 없음)에서는 배지를 달지 않는다 — hint 는 비어 있다.
    expect(byValue['91'].hint).toBeFalsy()
  })

  test('비활성 구성원은 후보에서 빼되 이미 담당(keepIds)이면 「(비활성)」으로 남는다', () => {
    const opts = memberOptions([{ ...members[3], active: false }, { ...members[0], active: false }], [2])
    expect(opts.map((o) => o.label)).toEqual(['김개발 (비활성)'])
  })
})

describe('memberOptions — 구역 key 와 시트 렌더', () => {
  test('그룹명으로만 맞는 검색: 이름에 없는 그룹명(검수팀)으로 AI 가 걸린다', () => {
    render(<MobilePickerSheet open onClose={vi.fn()} title="담당자" options={memberOptions(members)} value={null} onSelect={vi.fn()} searchable />)
    fireEvent.change(screen.getByTestId('mobile-picker-sheet-search'), { target: { value: '검수팀' } })
    expect(screen.getByTestId('picker-option-91')).toBeInTheDocument()
    expect(screen.queryByTestId('picker-option-90')).not.toBeInTheDocument()
    expect(screen.queryByTestId('picker-option-1')).not.toBeInTheDocument()
  })

  test('「그룹 없음」이라는 이름의 그룹과 그룹 없는 AI 는 머리 이름이 같아도 별개 구역으로 그려진다', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const named = { id: 7, name: '그룹 없음', sortOrder: 0 }
    const other = { id: 8, name: '검수팀', sortOrder: 1 }
    const list = [
      { userId: 10, username: 'a', name: 'A봇', kind: 'AGENT' as const, agentGroup: named },
      { userId: 11, username: 'b', name: 'B봇', kind: 'AGENT' as const, agentGroup: other },
      { userId: 12, username: 'c', name: 'C봇', kind: 'AGENT' as const, agentGroup: null },
    ]
    render(<MobilePickerSheet open onClose={vi.fn()} title="담당자" options={memberOptions(list)} value={null} onSelect={vi.fn()} />)
    expect(screen.getAllByTestId('picker-group').map((e) => e.textContent)).toEqual(['AI · 그룹 없음', 'AI · 검수팀', 'AI · 그룹 없음'])
    expect(err).not.toHaveBeenCalled()
    err.mockRestore()
  })

  test('「그룹 없음」 그룹이 마지막 그룹이어도 이어진 그룹 없는 AI 와 한 구역으로 합쳐지지 않는다', () => {
    const named = { id: 7, name: '그룹 없음', sortOrder: 0 }
    const list = [
      { userId: 10, username: 'a', name: 'A봇', kind: 'AGENT' as const, agentGroup: named },
      { userId: 12, username: 'c', name: 'C봇', kind: 'AGENT' as const, agentGroup: null },
    ]
    render(<MobilePickerSheet open onClose={vi.fn()} title="담당자" options={memberOptions(list)} value={null} onSelect={vi.fn()} />)
    expect(screen.getAllByTestId('picker-group')).toHaveLength(2)
  })
})
