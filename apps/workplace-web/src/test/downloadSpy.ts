// 테스트 공용 — 다운로드의 a[download] 클릭 가로채기(WP-2432). 드라이브 행 액션 페이지 테스트들이 같이 쓴다.
import { afterEach, beforeEach, type MockInstance,vi } from 'vitest'

/**
 * 파일 맨 위에서 한 번 부른다 — 각 테스트 전에 a[download] 클릭을 막고 파일 이름만 기록하는 스파이를 건다(끝나면 이 스파이만 복원).
 * jsdom 은 이 클릭을 이동으로 처리해 다음 테스트의 주소를 흐트러뜨리므로 막아야 한다. 돌려주는 배열은 같은 참조를 매번 비워 쓴다.
 */
export function spyDownloads(): string[] {
  const savedAs: string[] = []
  let spy: MockInstance | undefined
  beforeEach(() => {
    savedAs.length = 0
    spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      savedAs.push(this.download)
    })
  })
  // 이 스파이만 되돌린다 — restoreAllMocks 는 mockViewport() 의 matchMedia 스파이까지 걷어 둘째 테스트부터 모바일 전제를 깬다.
  afterEach(() => spy?.mockRestore())
  return savedAs
}
