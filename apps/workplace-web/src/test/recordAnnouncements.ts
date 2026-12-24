// 화면 밖 결과 안내(role=status) 테스트 공용 도우미(WP-3395) — 문구가 바뀌는 순간의 낭독 설정을 기록한다.

/**
 * 안내 영역의 문구가 바뀔 때마다 [문구, aria-live] 를 모은다. 다 보았으면 `stop()` 으로 끊는다.
 * 끝난 뒤의 속성만 보면 문구보다 늦게 off 가 되는 회귀를 놓친다 — 그때 낭독기는 이미 읽은 뒤다.
 */
export function recordAnnouncements(region: HTMLElement): { records: [string, string | null][]; stop: () => void } {
  const records: [string, string | null][] = []
  const observer = new MutationObserver(() => records.push([region.textContent ?? '', region.getAttribute('aria-live')]))
  observer.observe(region, { childList: true, characterData: true, subtree: true })
  return { records, stop: () => observer.disconnect() }
}
