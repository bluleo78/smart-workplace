// 뷰어 묶음 상태의 스냅숏 유지·회수 규칙(WP-3411).
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { ViewerItem } from './types'
import { useViewerBundle } from './useViewerBundle'

interface Row {
  id: number
}

const toItem = (r: Row): ViewerItem => ({
  key: `file:${r.id}`,
  name: `파일${r.id}`,
  mimeType: 'text/plain',
  sizeBytes: 1,
  contentPath: '/c',
  downloadPath: '/c',
})

const row: Row = { id: 1 }

/** 목록·회수 판정을 바꿔 가며 다시 그리는 훅 렌더 — 처음엔 항목이 목록에 있어 스냅숏이 찍힌다. */
function setup() {
  return renderHook(
    ({ list, isRevoked }: { list: Row[]; isRevoked?: (r: Row) => boolean }) =>
      useViewerBundle({ list, toItem, currentKey: 'file:1', ready: true, openKey: vi.fn(), isRevoked }),
    { initialProps: { list: [row] } as { list: Row[]; isRevoked?: (r: Row) => boolean } },
  )
}

describe('useViewerBundle — 스냅숏 회수', () => {
  it('목록에서 잠시 빠지면 마지막 항목을 유지한다', () => {
    const { result, rerender } = setup()
    rerender({ list: [], isRevoked: () => false })
    expect(result.current.bundle?.items[0]?.name).toBe('파일1')
    expect(result.current.missing).toBe(false)
    expect(result.current.revoked).toBe(false)
  })

  it('회수된 항목은 버리고 missing 이 된다', () => {
    const { result, rerender } = setup()
    rerender({ list: [], isRevoked: () => true })
    expect(result.current.bundle).toBeNull()
    expect(result.current.current).toBeNull()
    expect(result.current.missing).toBe(true)
    expect(result.current.revoked).toBe(true)
  })

  it('회수 뒤 잠긴 항목마저 목록에서 사라져도 옛 스냅숏이 되살아나지 않는다', () => {
    const { result, rerender } = setup()
    rerender({ list: [], isRevoked: () => true })
    rerender({ list: [], isRevoked: () => false })
    expect(result.current.bundle).toBeNull()
    expect(result.current.revoked).toBe(true)
  })

  it('isRevoked 를 넘기지 않으면 유지한다', () => {
    const { result, rerender } = setup()
    rerender({ list: [] })
    expect(result.current.bundle?.items[0]?.name).toBe('파일1')
    expect(result.current.revoked).toBe(false)
  })

  it('회수 뒤 목록에 돌아오면 다시 보인다', () => {
    const { result, rerender } = setup()
    rerender({ list: [], isRevoked: () => true })
    // 같은 원본 객체가 돌아와도 회수 표시가 풀려야 한다.
    rerender({ list: [row], isRevoked: () => false })
    expect(result.current.bundle?.items[0]?.name).toBe('파일1')
    expect(result.current.revoked).toBe(false)
    expect(result.current.missing).toBe(false)
    // 다시 빠져도(잠김 아님) 새로 찍은 스냅숏이 유지된다.
    rerender({ list: [], isRevoked: () => false })
    expect(result.current.bundle?.items[0]?.name).toBe('파일1')
  })
})
