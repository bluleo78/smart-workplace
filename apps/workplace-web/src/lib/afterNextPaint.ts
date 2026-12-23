// 무거운 계산 때문에 누른 상태가 늦게 그려지지 않도록, 작업을 화면 갱신 뒤로 나누는 도우미(WP-3290).

/** 다음 화면 갱신 뒤의 작업에서 끝난다 — rAF 는 그리기 직전이라, 그 안에서 건 setTimeout 0 이 그린 뒤에 돈다. */
export function afterNextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0))
  })
}
