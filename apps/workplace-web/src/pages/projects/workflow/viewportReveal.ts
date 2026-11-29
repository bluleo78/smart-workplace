import type { Viewport } from '@xyflow/react'

/** 화면 좌표 사각형(좌상단·우하단) — 캔버스 시야와 노드 위치를 같은 단위로 다룬다 */
export type Rect = { left: number; top: number; right: number; bottom: number }

/**
 * revealOffset 의 선택 인자(WP-2178).
 * topInset — 캔버스 위쪽에서 떠 있는 도구 패널이 덮는 높이(px). 위쪽 여백을 max(pad, topInset) 으로 잡아 노드가 도구 밑에 깔리지 않게 한다.
 * holdIfCramped — 보이는 세로(위쪽 inset·아래 여백 제외)가 노드 높이보다 작고 노드가 그 띠에 HOLD_VISIBLE 이상 보이면 세로로는 옮기지 않는다(아래 시트가 캔버스를 거의 덮을 때:
 * 어디로 옮겨도 노드가 다 보이지 않아 위로 밀어 올리기만 하고, 시트를 닫으면 노드가 도구 밑에 남는다. 시트 제목이 노드를 이미 알려 준다).
 */
export type RevealOptions = { topInset?: number; holdIfCramped?: boolean }

/** holdIfCramped 로 붙들려면 노드가 띠에 보여야 하는 최소 높이(px) — 노드 이름 줄이 보이는 정도 */
const HOLD_VISIBLE = 32

/**
 * 새 노드를 더한 뒤 캔버스 밖이면 최소한만큼 시야를 옮기기 위한 순수 계산 — 좌표는 화면(px) 기준.
 * 반환값은 `setViewport` 에 더할 이동량이다(양수 = 대상이 화면에서 오른쪽·아래로 밀린다 = 시야는 왼쪽·위를 더 본다).
 * 캔버스가 이미 대상을 다 담으면 `{ dx: 0, dy: 0 }`, 한 축만 벗어났으면 그 축만 보정한다.
 * 대상이 캔버스 안쪽보다 넓(높)어 잘릴 수 없으면 왼쪽(위) 모서리를 맞춘다.
 */
export function revealOffset(
  canvas: Rect,
  target: Rect,
  pad = 8,
  { topInset = 0, holdIfCramped = false }: RevealOptions = {},
): { dx: number; dy: number } {
  // 아직 그려지지 않은 곳(첫 페인트·jsdom)에서는 오프셋을 만들지 않는다
  if (canvas.right - canvas.left <= 0 || canvas.bottom - canvas.top <= 0) {
    return { dx: 0, dy: 0 }
  }

  // 캔버스 안쪽(여백 제외)보다 넓거나 높은 대상은 어느 쪽을 맞춰도 한쪽은 잘린다.
  // 이때는 늘 왼쪽·위 모서리를 맞춘다 — 오른쪽·아래를 맞추면 왼쪽 모서리가 잘려
  // 새 노드가 어디서 시작하는지 보이지 않는다(「+ 노드」 처럼 오른쪽에만 벗어나면서 더 넓은 노드).
  const innerWidth = canvas.right - canvas.left - pad * 2

  let dx = 0
  if (target.left < canvas.left + pad || target.right - target.left > innerWidth) {
    dx = canvas.left + pad - target.left
  } else if (target.right > canvas.right - pad) {
    dx = canvas.right - pad - target.right
  }

  // 위쪽은 도구 패널 inset 이 여백보다 크면 그 값을 쓴다
  const top = canvas.top + Math.max(pad, topInset)
  const usableHeight = canvas.bottom - pad - top
  const targetHeight = target.bottom - target.top

  // 띠가 노드보다 낮아도 노드가 띠에 HOLD_VISIBLE 이상 보이면(이름 줄이 보이면) 그대로 둔다. 그보다 적게 보이거나 띠 밖(시트 밑·도구 위)에
  // 숨었으면 아래 갈래대로 노드 위 끝을 띠 위에 맞춘다 — 붙들면 검사 결과로 연 아래쪽 노드가 시트 밑에 그대로 숨는다.
  // 보이는 높이는 여백 없이 캔버스(=시트 위 띠) 끝까지로 잰다
  const visible = Math.min(target.bottom, canvas.bottom) - Math.max(target.top, top)
  const partlyVisible = visible >= Math.min(HOLD_VISIBLE, targetHeight)
  let dy = 0
  if (holdIfCramped && usableHeight < targetHeight && partlyVisible) {
    dy = 0
  } else if (target.top < top || targetHeight > usableHeight) {
    dy = top - target.top
  } else if (target.bottom > canvas.bottom - pad) {
    dy = canvas.bottom - pad - target.bottom
  }

  return { dx, dy }
}

/** 시트 높이를 모를 때(아직 그려지기 전) 시트가 캔버스 높이에서 덮는 것으로 보는 비율(WP-2178) */
const FALLBACK_FRACTION = 0.55
/** 시트가 캔버스를 거의 다 덮어도 노드가 보일 자리로 남기는 띠의 최소 높이(px) */
const MIN_STRIP = 96

/**
 * 아래 시트가 캔버스 위를 덮을 때 노드가 보여야 하는 영역(WP-2178) — 시트는 캔버스 크기를 바꾸지 않고 그 위에 뜨므로
 * 캔버스 사각형을 그대로 쓰면 아래쪽 노드가 시트 밑에 숨는다. 시트 높이(sheetHeight)를 알면 캔버스 아래에서 그만큼,
 * 모르면(아직 그려지기 전) 캔버스 높이의 FALLBACK_FRACTION 만큼 덜어 낸 사각형을 돌려준다.
 * 시트가 캔버스를 거의 다 덮어도 보이는 띠가 MIN_STRIP 아래로 줄지 않게 한다(노드가 보일 자리를 남긴다).
 * sheetBottomGap 은 시트 아래 모서리와 캔버스 아래 모서리의 차(캔버스 아래에 다른 줄이 있을 때, 0 이상).
 */
export function visibleAboveSheet(
  canvas: Rect,
  sheetHeight: number | null,
  { sheetBottomGap = 0 }: { sheetBottomGap?: number } = {},
): Rect {
  const height = canvas.bottom - canvas.top
  if (height <= 0) return canvas
  const covered = sheetHeight !== null && sheetHeight > 0 ? Math.max(0, sheetHeight - sheetBottomGap) : height * FALLBACK_FRACTION
  const bottom = Math.max(canvas.bottom - covered, canvas.top + Math.min(MIN_STRIP, height))
  return { ...canvas, bottom: Math.min(bottom, canvas.bottom) }
}

/**
 * 그래프 좌표의 노드 사각형을 화면 좌표로 바꾼다 — 화면 = 캔버스 원점 + 그래프 좌표 × 배율 + 이동(x·y).
 * revealOffset 이 화면 단위로 계산하므로 기준 시야로 노드 위치를 환산할 때 쓴다.
 */
export function nodeScreenRect(
  bounds: { x: number; y: number; width: number; height: number },
  viewport: Viewport,
  origin: { x: number; y: number },
): Rect {
  const left = origin.x + bounds.x * viewport.zoom + viewport.x
  const top = origin.y + bounds.y * viewport.zoom + viewport.y
  return { left, top, right: left + bounds.width * viewport.zoom, bottom: top + bounds.height * viewport.zoom }
}
