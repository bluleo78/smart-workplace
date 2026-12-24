import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { nextRunLabel, nextRunTooltip } from './agentWork'

// 기준 시각 — 2026-10-18(일) 14:30 KST(= 05:30Z).
describe('nextRunLabel', () => {
  const now = new Date('2026-10-18T05:30:00Z')
  it('없으면 none — 다른 작업 뒤 이어서', () => {
    expect(nextRunLabel(null, now)).toEqual({ kind: 'none', text: '다른 작업 뒤 이어서', absolute: null })
    expect(nextRunLabel(undefined, now)).toEqual({ kind: 'none', text: '다른 작업 뒤 이어서', absolute: null })
  })
  it('이미 지났거나 지금이면 due — 곧 시작', () => {
    expect(nextRunLabel('2026-10-18T04:00:00Z', now)).toMatchObject({ kind: 'due', text: '곧 시작' })
    expect(nextRunLabel('2026-10-18T05:30:00Z', now)).toMatchObject({ kind: 'due', text: '곧 시작' })
  })
  it('기본 TZ=KST 아래서 같은 날이면 오늘 HH:mm 이후', () => {
    expect(nextRunLabel('2026-10-18T07:30:00Z', now)).toMatchObject({ kind: 'at', text: '오늘 16:30 이후' })
  })
  it('기본 TZ=KST 아래서 자정 경계 — UTC 로는 같은 날이어도 KST 다음 날이면 내일', () => {
    expect(nextRunLabel('2026-10-18T15:00:00Z', now).text).toBe('내일 00:00 이후')
    expect(nextRunLabel('2026-10-18T14:59:00Z', now).text).toBe('오늘 23:59 이후')
    expect(nextRunLabel('2026-10-19T00:00:00Z', now).text).toBe('내일 09:00 이후')
  })
  it('기본 TZ=KST 아래서 기준 시각이 자정 직전이어도 다음 날 시각은 내일이다', () => {
    const lateNow = new Date('2026-10-18T14:50:00Z') // 10/18 23:50 KST
    expect(nextRunLabel('2026-10-18T15:30:00Z', lateNow).text).toBe('내일 00:30 이후')
  })
  it('기본 TZ=KST 아래서 모레 이후는 월/일(요일) — 한 자리 월·일은 zero-pad 하지 않는다', () => {
    expect(nextRunLabel('2026-10-21T00:00:00Z', now).text).toBe('10/21(수) 09:00 이후')
    expect(nextRunLabel('2026-11-03T00:05:00Z', now).text).toBe('11/3(화) 09:05 이후')
    // 10/20 22:00Z = 10/21 07:00 KST → 수요일.
    expect(nextRunLabel('2026-10-20T22:00:00Z', now).text).toBe('10/21(수) 07:00 이후')
  })
  it('기본 TZ=KST 아래서 다른 해면 연도를 붙인다 — 연말 경계 포함', () => {
    expect(nextRunLabel('2027-01-05T00:00:00Z', now).text).toBe('2027/1/5(화) 09:00 이후')
    // 12/31 15:30Z = 2027-01-01 00:30 KST → 다음 해(UTC 로는 아직 올해).
    expect(nextRunLabel('2026-12-31T15:30:00Z', now).text).toBe('2027/1/1(금) 00:30 이후')
    // 12/31 14:30Z = 12/31 23:30 KST → 올해.
    expect(nextRunLabel('2026-12-31T14:30:00Z', now).text).toBe('12/31(목) 23:30 이후')
    // 기준이 연말이면 다음 날(1/1)은 내일.
    expect(nextRunLabel('2026-12-31T15:30:00Z', new Date('2026-12-31T05:00:00Z')).text).toBe('내일 00:30 이후')
  })
  it('해석할 수 없는 값은 없는 것과 같다', () => {
    expect(nextRunLabel('not-a-date', now).kind).toBe('none')
  })
  it('절대시각은 기기 YYYY-MM-DD HH:mm — 기본 TZ=KST 아래라 값은 KST 와 같다', () => {
    expect(nextRunLabel('2026-10-19T00:00:00Z', now).absolute).toBe('2026-10-19 09:00')
    expect(nextRunLabel('2026-12-31T15:05:00Z', now).absolute).toBe('2027-01-01 00:05')
    expect(nextRunLabel('2026-10-18T04:00:00Z', now).absolute).toBe('2026-10-18 13:00')
    expect(nextRunLabel('x', now).absolute).toBeNull()
  })
})

// WP-3422 — 「다음 회차 대기」 배지 툴팁 문구. 라벨 뒤에 정확한 시각을 괄호로 붙인다.
describe('nextRunTooltip', () => {
  const now = new Date('2026-10-18T05:30:00Z')
  it('시각이 있으면 라벨 (예정 절대시각)', () => {
    expect(nextRunTooltip({ state: 'SCHEDULED', nextRunAt: '2026-10-19T00:00:00Z', overdue: false }, now)).toBe('내일 09:00 이후 (예정 2026-10-19 09:00)')
    expect(nextRunTooltip({ state: 'SCHEDULED', nextRunAt: '2026-10-18T04:00:00Z', overdue: false }, now)).toBe('곧 시작 (예정 2026-10-18 13:00)')
  })
  it('예정이 2시간 넘게 지났으면 「곧 시작」 없이 시각만', () => {
    expect(nextRunTooltip({ state: 'SCHEDULED', nextRunAt: '2026-10-18T01:00:00Z', overdue: true }, now)).toBe('예정 2026-10-18 10:00')
  })
  it('시각이 없으면 라벨만', () => {
    expect(nextRunTooltip({ state: 'SCHEDULED', nextRunAt: null, overdue: false }, now)).toBe('다른 작업 뒤 이어서')
  })
})

// WP-2709 — 날짜 경계(오늘/내일)와 시각을 KST 가 아니라 기기(UTC)로 잡는다.
describe('nextRunLabel — 기기 시간대가 UTC 일 때', () => {
  const originalTz = process.env.TZ
  beforeEach(() => { process.env.TZ = 'UTC' })
  afterEach(() => { if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz })

  const now = new Date('2026-10-18T05:30:00Z') // UTC 10/18 05:30 (KST 로면 14:30)
  it('오늘 판정은 기기 날짜로 — KST 로면 내일 05:00', () => {
    expect(nextRunLabel('2026-10-18T20:00:00Z', now).text).toBe('오늘 20:00 이후')
  })
  it('자정 경계도 기기 날짜로 — KST 로면 23:30 이 다음 날이 된다', () => {
    expect(nextRunLabel('2026-10-18T23:30:00Z', now).text).toBe('오늘 23:30 이후')
    expect(nextRunLabel('2026-10-19T00:30:00Z', now).text).toBe('내일 00:30 이후')
  })
  it('절대시각도 기기(UTC) 날짜·시각이다', () => {
    expect(nextRunLabel('2026-10-19T00:30:00Z', now).absolute).toBe('2026-10-19 00:30')
    expect(nextRunLabel('2026-10-21T00:00:00Z', now).text).toBe('10/21(수) 00:00 이후')
  })
})

// WP-2709 — 내일 판정은 로컬 자정 산술이어야 한다. 2026-03-08 은 미국 동부 DST 전환일이라
// 그 앞날(now)에서 24시간을 더하면 달력상 다음 날이 아니라 그 다음 날이 된다.
describe('nextRunLabel — DST 가 있는 시간대', () => {
  const originalTz = process.env.TZ
  beforeEach(() => { process.env.TZ = 'America/New_York' })
  afterEach(() => { if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz })

  it('내일은 24시간 뒤가 아니라 로컬 자정 하루 뒤 날이다', () => {
    const now = new Date(2026, 2, 7, 23, 30) // 로컬 2026-03-07 23:30 — 하루 뒤에 DST 전환
    expect(now.getTimezoneOffset()).toBe(300) // 전제: 로컬이 실제로 뉴욕(EST = UTC-5)
    expect(nextRunLabel('2026-03-08T14:00:00Z', now).text).toBe('내일 10:00 이후')
  })
})
