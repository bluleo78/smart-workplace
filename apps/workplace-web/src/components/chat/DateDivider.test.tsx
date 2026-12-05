import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { DateDivider } from './DateDivider'

// WP-2046: 날짜로 읽지 못하는 시각이 오면 Intl.format 의 RangeError 로 화면 전체가 깨지지 않고 구분선만 그리지 않는다.
describe('DateDivider', () => {
  it('정상 시각은 KST 날짜로 그린다', () => {
    render(<DateDivider date="2026-06-01T16:00:00Z" />)
    expect(screen.getByTestId('date-divider')).toHaveTextContent('2026년 6월 2일')
  })
  it('읽지 못하는 시각이면 아무것도 그리지 않는다', () => {
    const { container } = render(<DateDivider date={'1795518215.835331' as string} />)
    expect(container).toBeEmptyDOMElement()
  })
})

// WP-833(E2E timezoneId UTC 에서 이관, WP-2431) — 브라우저가 UTC 여도 구분선은 KST 날짜다. UTC 16:28Z 는 UTC 로는 10/22, KST 로는 10/23 01:28.
describe('DateDivider — 브라우저가 UTC 시간대일 때', () => {
  const originalTz = process.env.TZ
  beforeEach(() => {
    process.env.TZ = 'UTC'
  })
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  })

  it('UTC 날짜가 아니라 KST 날짜로 그린다', () => {
    expect(new Date('2026-10-22T16:28:00Z').getDate()).toBe(22) // 전제: 로컬 시간대가 실제로 UTC 다
    render(<DateDivider date="2026-10-22T16:28:00Z" />)
    expect(screen.getByTestId('date-divider')).toHaveTextContent('2026년 10월 23일')
  })
})
