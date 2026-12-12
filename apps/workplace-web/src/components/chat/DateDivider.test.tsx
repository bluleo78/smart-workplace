import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { formatChatTimestamp } from '@/pages/projects/components/chat/formatChatTimestamp'

import { DateDivider } from './DateDivider'

// WP-2046: 날짜로 읽지 못하는 시각이 오면 화면 전체가 깨지지 않고 구분선만 그리지 않는다(당시에는 Intl.format 이 RangeError 를 던졌고, 지금은 라벨을 부품으로 조립한다).
describe('DateDivider', () => {
  it('정상 시각은 기기 날짜로 그린다', () => {
    render(<DateDivider date="2026-06-01T16:00:00Z" />)
    expect(screen.getByTestId('date-divider')).toHaveTextContent('2026년 6월 2일')
  })
  it('읽지 못하는 시각이면 아무것도 그리지 않는다', () => {
    const { container } = render(<DateDivider date={'1795518215.835331' as string} />)
    expect(container).toBeEmptyDOMElement()
  })
})

// WP-833(E2E timezoneId UTC 에서 이관, WP-2431) — 구분선과 그 아래 메시지 시각은 같은 기준이어야 한다.
// UTC 16:28Z 는 기기(UTC) 로는 10/22 이고 KST 로는 10/23 01:28 — 구분선을 KST 로 그리던 시절엔 제목 10/23 아래 시각이 10/22 로 놓였다.
describe('DateDivider — 브라우저가 UTC 시간대일 때', () => {
  const originalTz = process.env.TZ
  beforeEach(() => {
    process.env.TZ = 'UTC'
  })
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  })

  it('KST 날짜가 아니라 기기(UTC) 날짜로 그린다', () => {
    expect(new Date('2026-10-22T16:28:00Z').getDate()).toBe(22) // 전제: 로컬 시간대가 실제로 UTC
    render(<DateDivider date="2026-10-22T16:28:00Z" />)
    expect(screen.getByTestId('date-divider')).toHaveTextContent('2026년 10월 22일')
  })

  // WP-833 재발 방지 — 구분선이 가리키는 날과 그 아래 메시지 시각이 다른 날이면 안 된다.
  it('같은 시각의 메시지 시각 표시와 같은 날을 가리킨다', () => {
    const at = '2026-10-22T16:28:00Z'
    render(<DateDivider date={at} />)
    expect(screen.getByTestId('date-divider')).toHaveTextContent('2026년 10월 22일')
    expect(formatChatTimestamp(at, new Date('2026-10-22T16:30:00Z'))).toBe('16:28')
  })
})
