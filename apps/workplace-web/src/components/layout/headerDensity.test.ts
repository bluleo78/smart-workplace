// 단계 순서와 실측 접기 이동량에 따른 복귀 경계를 검증한다.
// WP-1611: 마지막 단계(헤더 넣기, docked)의 진입 순서·이력(160 미만 진입, 200 초과 해제)·헤더 자리 없는 화면도 본다.
import { describe, expect, it } from 'vitest'

import { chipExpandDisplacement, type HeaderDensityState, nextHeaderDensityState, titleLeadDeficit } from './headerDensity'

/** 테스트용 상태 — 생략한 단계는 꺼져 있다. */
const state = (partial: Partial<HeaderDensityState> = {}): HeaderDensityState => ({ folded: false, circle: false, docked: false, ...partial })

describe('nextHeaderDensityState', () => {
  it('검색 전용은 동그라미를 켜지 않고 접기 복귀 경계를 적용한다', () => {
    expect(nextHeaderDensityState({ titleSpace: 100, hasAuxiliaryActions: true, hasAiChip: false, current: state({ folded: true }), foldDisplacement: 50 })).toEqual(state({ folded: true }))
    expect(nextHeaderDensityState({ titleSpace: 220, hasAuxiliaryActions: true, hasAiChip: false, current: state({ folded: true, circle: true }), foldDisplacement: 50 })).toEqual(state())
  })

  it.each([
    [159, true, false, false, 250, true, false],
    [159, true, true, false, 250, true, true],
    [410, true, true, false, 250, true, false],
    [411, true, true, false, 250, false, false],
    [268, true, true, true, 250, true, true],
    [269, true, true, true, 250, true, false],
    [159, false, false, false, 0, false, true],
    [269, false, false, true, 0, false, false],
    [160, true, false, false, 250, false, false],
  ])('공간 %ipx, 보조 %s, 접힘 %s, 동그라미 %s, 이동 %ipx → %s/%s',
    (titleSpace, hasAuxiliaryActions, folded, circle, foldDisplacement, nextFolded, nextCircle) => {
      expect(nextHeaderDensityState({ titleSpace, hasAuxiliaryActions, current: state({ folded, circle }), foldDisplacement }))
        .toEqual(state({ folded: nextFolded, circle: nextCircle }))
    })
})

describe('nextHeaderDensityState — 헤더 넣기(docked, WP-1611)', () => {
  /** 헤더 자리가 있는 화면에서 같은 제목 자리로 한 측정씩 다음 상태를 구한다. */
  const step = (titleSpace: number, current: HeaderDensityState, opts: { aux?: boolean; ai?: boolean; dock?: boolean } = {}) =>
    nextHeaderDensityState({
      titleSpace,
      hasAuxiliaryActions: opts.aux ?? true,
      hasAiChip: opts.ai ?? true,
      hasDockSlot: opts.dock ?? true,
      current,
      foldDisplacement: 250,
    })

  it('계속 좁으면 접기 → 동그라미 → 헤더 넣기 순서로 한 단계씩 나아간다', () => {
    const first = step(100, state())
    expect(first).toEqual(state({ folded: true }))
    const second = step(100, first)
    expect(second).toEqual(state({ folded: true, circle: true }))
    const third = step(100, second)
    expect(third).toEqual(state({ folded: true, circle: true, docked: true }))
    // 헤더에 넣은 뒤에도 좁으면 그대로 머문다.
    expect(step(100, third)).toEqual(third)
  })

  it('비서가 없으면 동그라미 단계를 건너뛰고 접기 다음에 헤더로 넣는다', () => {
    const first = step(100, state(), { ai: false })
    expect(first).toEqual(state({ folded: true }))
    expect(step(100, first, { ai: false })).toEqual(state({ folded: true, docked: true }))
  })

  it('보조 액션도 비서도 없으면 첫 측정에서 바로 헤더로 넣는다', () => {
    expect(step(100, state(), { aux: false, ai: false })).toEqual(state({ docked: true }))
  })

  it('보조 액션이 없고 비서가 있으면 동그라미 다음에 헤더로 넣는다', () => {
    const first = step(100, state(), { aux: false })
    expect(first).toEqual(state({ circle: true }))
    expect(step(100, first, { aux: false })).toEqual(state({ circle: true, docked: true }))
  })

  it('앞 단계를 다 썼어도 제목 자리가 160px 이상이면 헤더로 넣지 않는다', () => {
    expect(step(160, state({ folded: true, circle: true }))).toEqual(state({ folded: true, circle: true }))
  })

  it('헤더 자리가 없는 화면은 앞 단계를 다 써도 떠 있는 틀을 유지한다', () => {
    expect(step(50, state({ folded: true, circle: true }), { dock: false })).toEqual(state({ folded: true, circle: true }))
    // 이미 넣은 상태에서 헤더 자리가 사라지면 곧바로 푼다.
    expect(step(50, state({ folded: true, circle: true, docked: true }), { dock: false })).toEqual(state({ folded: true, circle: true }))
  })

  it.each([
    [159, true],
    [160, true],
    [200, true],
    [201, false],
  ])('헤더에 넣은 동안 제목 자리 %ipx → 유지 %s (160 + 여유 40px 를 넘어야 돌아간다)', (titleSpace, stays) => {
    const docked = state({ folded: true, circle: true, docked: true })
    expect(step(titleSpace, docked)).toEqual(stays ? docked : state({ folded: true, circle: true }))
  })

  it('가운데로 돌아간 뒤에는 동그라미·접기가 기존 규칙으로 차례로 풀린다', () => {
    const undocked = step(300, state({ folded: true, circle: true, docked: true }))
    expect(undocked).toEqual(state({ folded: true, circle: true }))
    const uncircled = step(300, undocked)
    expect(uncircled).toEqual(state({ folded: true }))
    expect(step(450, uncircled)).toEqual(state())
  })

  // WP-1611 리뷰: 넣은 뒤에 나타난 보조 액션은 접지 않고 그대로 두어 좌측 그룹이 0 폭까지 밀렸다.
  it('헤더에 넣은 뒤 펼친 보조 액션이 나타나 160px 보다 좁으면 넣은 채 접는다', () => {
    // 비서 없음 — 보조 액션 없이 바로 넣은 상태에서 보조 액션이 생겼다.
    expect(step(100, state({ docked: true }), { ai: false })).toEqual(state({ folded: true, docked: true }))
    // 비서 있음 — 동그라미·넣기는 유지하고 접기만 더한다.
    expect(step(100, state({ circle: true, docked: true }))).toEqual(state({ folded: true, circle: true, docked: true }))
    // 접은 뒤 같은 자리에서는 그대로 머문다.
    expect(step(100, state({ folded: true, circle: true, docked: true }))).toEqual(state({ folded: true, circle: true, docked: true }))
  })

  it.each([
    [159, true],
    [160, false],
    [200, false],
  ])('헤더에 넣은 채 펼친 보조 액션, 제목 자리 %ipx → 접기 %s (160 미만만 접는다)', (titleSpace, folds) => {
    expect(step(titleSpace, state({ circle: true, docked: true }))).toEqual(state({ folded: folds, circle: true, docked: true }))
  })

  it('헤더에 넣은 채 보조 액션이 없거나 헤더 자리가 없으면 접지 않는다', () => {
    expect(step(100, state({ circle: true, docked: true }), { aux: false })).toEqual(state({ circle: true, docked: true }))
    // 헤더 자리가 사라지면 넣기를 푸는 것이 먼저다(접기는 다음 측정에서 기존 규칙으로).
    expect(step(100, state({ circle: true, docked: true }), { dock: false })).toEqual(state({ circle: true }))
  })

  it('돌아간 직후 이력 구간(160~200px)에서는 다시 헤더로 들어가지 않는다', () => {
    const undocked = step(201, state({ folded: true, circle: true, docked: true }))
    expect(undocked.docked).toBe(false)
    expect(step(170, undocked).docked).toBe(false)
  })
})

// WP-3539 리뷰 후속: 앞 요소 몫을 푸는 문턱에도 더하면 패널을 닫아도 동그라미로 남는다.
describe('nextHeaderDensityState — 제목 앞 요소가 있을 때 동그라미 풀기(WP-3539)', () => {
  it.each([
    // 틀이 가운데에 있으면 칩을 풀어도 왼쪽 끝은 54px 만 옮긴다 — 전과 같은 268px 를 넘으면 푼다.
    ['가운데, 268px', 268, 52, 54, true],
    ['가운데, 269px', 269, 52, 54, false],
    // 액션에 막혀 있으면 108px 를 옮긴다 — 268px 에서 풀면 연월이 잘려 곧 다시 줄어든다.
    ['액션에 막힘, 269px', 269, 52, 108, true],
    ['액션에 막힘, 320px', 320, 52, 108, true],
    ['액션에 막힘, 321px', 321, 52, 108, false],
    ['앞 요소 없음, 269px', 269, 0, 108, false],
  ])('%s', (_name, rawSpace, leadDeficit, circleDisplacement, stays) => {
    const base = { hasAuxiliaryActions: false, foldDisplacement: 0, leadDeficit }
    const next = nextHeaderDensityState({ ...base, titleSpace: rawSpace - leadDeficit, circleDisplacement, current: state({ circle: true }) })
    expect(next).toEqual(state({ circle: stays }))
    // 푼 자리에서 다시 재도 그대로여야 한다 — 풀었다 줄이기를 되풀이하지 않는다.
    if (!stays) expect(nextHeaderDensityState({ ...base, titleSpace: rawSpace - circleDisplacement - leadDeficit, circleDisplacement, current: next })).toEqual(next)
  })
})

describe('nextHeaderDensityState — 제목 앞 요소가 있을 때 헤더 넣기 풀기(WP-3539)', () => {
  it.each([
    // 앞 요소가 40px 보다 넓으면 전과 같은 200px 를 넘어도 제목 자리가 160px 이 될 때까지 기다린다.
    ['앞 52px, 211px', 211, 52, true],
    ['앞 52px, 212px', 212, 52, false],
    ['앞 20px, 200px', 200, 20, true],
    ['앞 20px, 201px', 201, 20, false],
  ])('%s', (_name, rawSpace, leadDeficit, stays) => {
    const measureAt = (current: HeaderDensityState) => nextHeaderDensityState({
      titleSpace: rawSpace - leadDeficit, leadDeficit, hasAuxiliaryActions: false, hasDockSlot: true, foldDisplacement: 0, current,
    })
    const next = measureAt(state({ circle: true, docked: true }))
    expect(next).toEqual(state({ circle: true, docked: stays }))
    // 숨긴 틀은 돌아갈 자리에 그대로 있어 푼 뒤에도 같은 값이 재진다 — 다시 들어가지 않아야 한다.
    expect(measureAt(next)).toEqual(next)
  })
})

describe('chipExpandDisplacement', () => {
  it.each([
    ['정지선이 멀다', 1000, 54],
    ['정지선이 54px 앞', 354, 54],
    ['정지선이 34px 앞', 334, 74],
    ['이미 정지선에 닿음', 300, 108],
    ['정지선을 넘어도 폭 차이까지만', 200, 108],
  ])('%s: 정지선 %ipx → %ipx', (_name, rightStop, expected) => {
    expect(chipExpandDisplacement({ circleRight: 300, rightStop })).toBe(expected)
  })
})

// WP-3539: 제목 앞 요소(캘린더 「오늘 ‹ ›」)가 제목 자리를 먹는 만큼만 빼는 값.
describe('titleLeadDeficit', () => {
  it.each([
    ['캘린더', 130, 82, 52],
    ['짧은 아이콘 + 짧은 제목', 28, 60, 0],
    ['앞 요소 없음', 0, 900, 0],
    ['긴 제목은 160px 까지만 보장', 130, 900, 130],
  ])('%s: 앞 %ipx + 제목 %ipx → %ipx', (_name, lead, titleWidth, expected) => {
    expect(titleLeadDeficit({ lead, titleWidth })).toBe(expected)
  })
})
