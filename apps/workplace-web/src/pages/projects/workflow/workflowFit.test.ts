import { getViewportForBounds } from '@xyflow/react'
import { describe, expect, it } from 'vitest'

import { FIT_VIEW_OPTIONS, fitButtonDuration, fitViewportFor, INITIAL_FIT_VIEW_OPTIONS, MAX_ZOOM, MIN_ZOOM } from './workflowFit'

/** 처음 맞춤 시야 계산 테스트(WP-2282) — 캔버스 1000×700 */
const W = 1000
const H = 700
const PAD = FIT_VIEW_OPTIONS.padding

describe('fitViewportFor', () => {
  it('fitViewportFor_smallGraph_capsAt120AndCenters', () => {
    const b = { x: 0, y: 0, width: 200, height: 100 }
    const v = fitViewportFor(b, W, H, 'initial')
    expect(v.zoom).toBe(1.2)
    expect(v).toEqual(getViewportForBounds(b, W, H, 0.8, 1.2, PAD))
  })

  it('fitViewportFor_largeGraph_floorsAt80AndAlignsTop', () => {
    const v = fitViewportFor({ x: 0, y: 0, width: 400, height: 3000 }, W, H, 'initial')
    expect(v.zoom).toBe(0.8)
    expect(v.y).toBe(64)
  })

  it('fitViewportFor_largeGraph_offsetBounds_alignsTopOfBounds', () => {
    const v = fitViewportFor({ x: 0, y: 100, width: 400, height: 3000 }, W, H, 'initial')
    expect(v.y).toBeCloseTo(64 - 100 * 0.8)
  })

  it('fitViewportFor_midGraph_staysCentered', () => {
    const b = { x: 0, y: 0, width: 800, height: 520 }
    const v = fitViewportFor(b, W, H, 'initial')
    expect(v.zoom).toBeGreaterThan(0.8)
    expect(v.zoom).toBeLessThan(1.2)
    expect(v).toEqual(getViewportForBounds(b, W, H, 0.8, 1.2, PAD))
  })

  it('fitViewportFor_fullMode_keepsWholeRange', () => {
    const small = { x: 0, y: 0, width: 100, height: 50 }
    expect(fitViewportFor(small, W, H, 'full').zoom).toBe(2)
    const big = { x: 0, y: 0, width: 400, height: 3000 }
    const v = fitViewportFor(big, W, H, 'full')
    expect(v.zoom).toBeLessThan(0.5)
    expect(v).toEqual(getViewportForBounds(big, W, H, MIN_ZOOM, MAX_ZOOM, PAD))
  })
})

describe('INITIAL_FIT_VIEW_OPTIONS', () => {
  it('initialFitViewOptions_bounds', () => {
    expect(INITIAL_FIT_VIEW_OPTIONS.minZoom).toBe(0.8)
    expect(INITIAL_FIT_VIEW_OPTIONS.maxZoom).toBe(1.2)
    expect(INITIAL_FIT_VIEW_OPTIONS.padding).toEqual(FIT_VIEW_OPTIONS.padding)
  })
})

// WP-3290 — 가상화하는 큰 그래프는 「맞춤」을 애니메이션 없이 건다
describe('fitButtonDuration', () => {
  it('40개 미만은 200ms, 40개부터는 0', () => {
    expect(fitButtonDuration(39)).toBe(200)
    expect(fitButtonDuration(40)).toBe(0)
  })
})
