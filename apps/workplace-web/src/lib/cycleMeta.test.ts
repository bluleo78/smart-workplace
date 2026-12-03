// 사이클 순수 규칙 단위 테스트(WP-412) — 모바일 행 2줄째 문구·폼 기간 검증·상태 라벨.
// 모바일 행 문구 — 이전 E2E mobile/cycles 의 시작만/끝만/날짜 없음/이슈 0건 문구 단언을 옮겼다.
// 행에 실제로 그려지는지·말줄임·넘침 같은 모바일 레이아웃은 E2E 가 계속 지킨다.
import { describe, expect, it } from 'vitest'

import { CYCLE_STATUS_LABEL, CYCLE_STATUSES } from '@/types/cycle'

import { canPickCycle, capacityInputText, capacitySummary, cycleMetaText, emptyCycleProgress, isCycleDateMissing, isCycleDateRangeInvalid, parseCapacityInput } from './cycleMeta'

const progress = { cycleId: 1, total: 20, done: 9, byStatus: { DONE: 9, TODO: 11 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }

describe('cycleMetaText', () => {
  it('기간 + 완료 비율(반올림)', () => {
    expect(cycleMetaText({ startDate: '2026-09-29', endDate: '2026-10-10', capacityMinutes: null }, progress)).toBe('9월 29일 ~ 10월 10일 · 45%')
  })
  it('시작만·끝만은 열린 범위, 날짜 없으면 「—」, 이슈 0건이면 「이슈 없음」', () => {
    expect(cycleMetaText({ startDate: '2026-10-13', endDate: null, capacityMinutes: null }, undefined)).toBe('10월 13일 ~ · 이슈 없음')
    expect(cycleMetaText({ startDate: null, endDate: '2026-10-31', capacityMinutes: null }, undefined)).toBe('~ 10월 31일 · 이슈 없음')
    expect(cycleMetaText({ startDate: null, endDate: null, capacityMinutes: null }, emptyCycleProgress(1))).toBe('— · 이슈 없음')
  })
})

describe('isCycleDateRangeInvalid (#804)', () => {
  it('종료일이 시작일보다 빠르면 오류', () => {
    expect(isCycleDateRangeInvalid('2026-09-10', '2026-09-01')).toBe(true)
  })

  it('같은 날·이후·한쪽이라도 비면 정상', () => {
    expect(isCycleDateRangeInvalid('2026-09-10', '2026-09-10')).toBe(false)
    expect(isCycleDateRangeInvalid('2026-09-10', '2026-09-15')).toBe(false)
    expect(isCycleDateRangeInvalid('', '2026-09-01')).toBe(false)
    expect(isCycleDateRangeInvalid('2026-09-10', '')).toBe(false)
  })
})

describe('isCycleDateMissing (WP-1316)', () => {
  it('시작일·종료일 중 하나라도 비면 true, 둘 다 있으면 false', () => {
    expect(isCycleDateMissing('', '')).toBe(true)
    expect(isCycleDateMissing('2026-09-10', '')).toBe(true)
    expect(isCycleDateMissing('', '2026-09-10')).toBe(true)
    expect(isCycleDateMissing('2026-09-10', '2026-09-15')).toBe(false)
  })
})

describe('CYCLE_STATUS_LABEL', () => {
  it('모든 상태 enum 을 한국어로 표시한다(영문 enum 노출 금지)', () => {
    expect(CYCLE_STATUSES.map((s) => CYCLE_STATUS_LABEL[s])).toEqual(['예정', '진행 중', '완료됨'])
  })
})

describe('canPickCycle (WP-659)', () => {
  it('완료 사이클은 붙어 있지 않으면 고를 수 없다', () => {
    expect(canPickCycle({ id: 2, status: 'COMPLETED' }, new Set([1]))).toBe(false)
  })
  it('이미 붙은 완료 사이클은 뗄 수 있게 고를 수 있다', () => {
    expect(canPickCycle({ id: 2, status: 'COMPLETED' }, new Set([2]))).toBe(true)
  })
  it('완료가 아닌 사이클은 늘 고를 수 있다', () => {
    expect(canPickCycle({ id: 3, status: 'ACTIVE' }, new Set())).toBe(true)
    expect(canPickCycle({ id: 4, status: 'PLANNED' }, new Set())).toBe(true)
  })
})

describe('parseCapacityInput (WP-2308)', () => {
  it('시간 문구를 분으로 읽는다', () => {
    expect(parseCapacityInput('40')).toEqual({ ok: true, minutes: 2400 })
    expect(parseCapacityInput('37.5')).toEqual({ ok: true, minutes: 2250 })
    expect(parseCapacityInput('37h 30m')).toEqual({ ok: true, minutes: 2250 })
  })
  it('빈 칸은 null(가용량 지움)', () => {
    expect(parseCapacityInput('')).toEqual({ ok: true, minutes: null })
    expect(parseCapacityInput('  ')).toEqual({ ok: true, minutes: null })
  })
  it('0·글자·음수는 오류', () => {
    for (const t of ['0', 'abc', '-3']) {
      expect(parseCapacityInput(t)).toEqual({ ok: false, error: '팀 가용량은 40 이나 37h 30m 처럼 0보다 큰 시간으로 적어 주세요' })
    }
  })
  it('상한(9999시간) 초과는 상한 오류, 상한 값은 통과', () => {
    expect(parseCapacityInput('10000')).toEqual({ ok: false, error: '9999시간까지 적을 수 있어요' })
    expect(parseCapacityInput('9999')).toEqual({ ok: true, minutes: 9999 * 60 })
  })
})

describe('capacityInputText (WP-2308)', () => {
  it('null 은 빈 칸, 정시는 숫자, 나머지는 h m', () => {
    expect(capacityInputText(null)).toBe('')
    expect(capacityInputText(2400)).toBe('40')
    expect(capacityInputText(2250)).toBe('37h 30m')
  })
})

describe('capacitySummary (WP-2308)', () => {
  const P = (estimateMinutes: number, spentMinutes = 720, remainingMinutes = 1320) => ({ estimateMinutes, spentMinutes, remainingMinutes })

  it('가용량 40시간·담은 양 34시간 → 85%, 넘침 없음, 쓴·남은 합', () => {
    expect(capacitySummary(2400, P(2040))).toEqual({
      label: '담은 양 34시간 / 팀 가용량 40시간 (85%)', percent: 85, overflowText: null, timeText: '쓴 12시간 · 남은 22시간',
    })
  })
  it('담은 양이 넘치면 115% 와 「6시간 넘침」', () => {
    const r = capacitySummary(2400, P(2760))
    expect(r?.label).toBe('담은 양 46시간 / 팀 가용량 40시간 (115%)')
    expect(r?.percent).toBe(115)
    expect(r?.overflowText).toBe('6시간 넘침')
  })
  it('진행 집계가 아직 없으면(undefined) 가용량이 있어도 null — 0% 깜빡임 방지', () => {
    expect(capacitySummary(2400, undefined)).toBeNull()
  })
  it('가용량도 담은 양도 없으면 null', () => {
    expect(capacitySummary(null, P(0, 0, 0))).toBeNull()
    expect(capacitySummary(null, undefined)).toBeNull()
  })
  it('가용량만 있고 담은 양 0 이면 0% — NaN 없음, 시간 합 없음', () => {
    expect(capacitySummary(2400, P(0, 0, 0))).toEqual({
      label: '담은 양 0분 / 팀 가용량 40시간 (0%)', percent: 0, overflowText: null, timeText: null,
    })
  })
  it('가용량 없이 담은 양만 있으면 퍼센트 없이 담은 양만', () => {
    const r = capacitySummary(null, P(2040))
    expect(r?.label).toBe('담은 양 34시간')
    expect(r?.percent).toBeNull()
    expect(r?.overflowText).toBeNull()
  })
})

describe('cycleMetaText 담은 양 (WP-2308)', () => {
  it('진행 집계가 없으면 가용량이 있어도 꼬리를 붙이지 않는다', () => {
    expect(cycleMetaText({ startDate: '2026-09-29', endDate: '2026-10-10', capacityMinutes: 2400 }, undefined)).toBe('9월 29일 ~ 10월 10일 · 이슈 없음')
  })
  const c = { startDate: '2026-09-29', endDate: '2026-10-10', capacityMinutes: 2400 }
  it('가용량이 있으면 끝에 「담은 양 34/40시간」', () => {
    expect(cycleMetaText(c, { ...progress, estimateMinutes: 2040 })).toBe('9월 29일 ~ 10월 10일 · 45% · 담은 양 34/40시간')
  })
  it('넘치면 「(6시간 넘침)」', () => {
    expect(cycleMetaText(c, { ...progress, estimateMinutes: 2760 })).toBe('9월 29일 ~ 10월 10일 · 45% · 담은 양 46/40시간 (6시간 넘침)')
  })
  it('가용량 없고 담은 양만 있으면 「담은 양 34시간」, 둘 다 없으면 덧붙이지 않는다', () => {
    expect(cycleMetaText({ ...c, capacityMinutes: null }, { ...progress, estimateMinutes: 2040 })).toBe('9월 29일 ~ 10월 10일 · 45% · 담은 양 34시간')
    expect(cycleMetaText({ ...c, capacityMinutes: null }, progress)).toBe('9월 29일 ~ 10월 10일 · 45%')
  })
})

describe('capacitySummary 비율과 넘침 판정 맞춤 (WP-2308 리뷰 후속)', () => {
  const p = (estimateMinutes: number) => ({ estimateMinutes, spentMinutes: 0, remainingMinutes: 0 })
  it('1분 모자라면 내려서 99% · 넘침 없음', () => {
    const s = capacitySummary(2400, p(2399))!
    expect(s.percent).toBe(99)
    expect(s.overflowText).toBeNull()
  })
  it('딱 맞으면 100% · 넘침 없음', () => {
    const s = capacitySummary(2400, p(2400))!
    expect(s.percent).toBe(100)
    expect(s.overflowText).toBeNull()
  })
  it('딱 29%·110% 는 부동소수 오차 없이 29·110', () => {
    expect(capacitySummary(6000, p(1740))!.percent).toBe(29)
    const s = capacitySummary(6000, p(6600))!
    expect(s.percent).toBe(110)
    expect(s.overflowText).toBe('10시간 넘침')
  })
  it('1분 넘치면 올려서 101% · 「1분 넘침」', () => {
    const s = capacitySummary(2400, p(2401))!
    expect(s.percent).toBe(101)
    expect(s.label).toContain('(101%)')
    expect(s.overflowText).toBe('1분 넘침')
  })
})
