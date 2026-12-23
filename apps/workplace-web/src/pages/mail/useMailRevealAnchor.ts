// useMailRevealAnchor — 숨은 동안 바뀐 메일 목록을 다시 보일 때 보던 행에 맞추는 훅(WP-3280).
// 휴대폰에서 상세를 열면 목록이 숨는다. 그 사이 새 메일이 오면 공용 useScrollAnchor 는 숨은 영역의 scrollTop(0)을 앵커로 적어 버려,
// 다시 보일 때 끼어든 행만큼 밀린다. 그래서 마지막으로 보였던 목록을 기억했다가, 브라우저가 되살린 스크롤 위치의 행을 새 좌표에서 찾는다.
import { useLayoutEffect, useRef } from 'react'

import { anchorScrollTop, firstVisibleEntry } from '@/lib/rowWindow'

/** 마지막으로 보인 채 그려진 목록. */
type Shown = { keys: readonly string[]; offsets: readonly number[]; resetKey: string }

/**
 * useScrollAnchor 보다 먼저 호출한다 — 다시 보이는 커밋에서 목록이 또 바뀌면 그 훅이 맞춘 위치로 앵커를 기록한다.
 * @param offsets 스크롤 내용 좌표의 누적 오프셋(useScrollAnchor 에 넘기는 것과 같다).
 */
export function useMailRevealAnchor(
  scrollEl: HTMLElement | null,
  enabled: boolean,
  keys: readonly string[],
  offsets: readonly number[],
  resetKey: string,
): void {
  const shownRef = useRef<Shown | null>(null)
  // 직전 커밋까지 숨어 있었는가.
  const hiddenRef = useRef(false)

  // 숨고 보이는 것은 의존값에 드러나지 않아 커밋마다(의존성 없이) 본다.
  useLayoutEffect(() => {
    if (!enabled || !scrollEl) {
      shownRef.current = null
      hiddenRef.current = false
      return
    }
    const shown = shownRef.current
    if (scrollEl.clientHeight === 0) {
      hiddenRef.current = true
      return
    }
    // 숨은 동안 바뀌지 않았으면 되살아난 위치가 그대로 맞다. 맨 위에 있었으면 맨 위에 둔다(useScrollAnchor 와 같다).
    const changed = shown !== null && (shown.keys !== keys || shown.offsets !== offsets)
    if (hiddenRef.current && changed && shown.resetKey === resetKey && scrollEl.scrollTop > 1) {
      const anchor = firstVisibleEntry(shown.offsets, scrollEl.scrollTop, 0)
      // 맨 위에 보이던 행이 사라졌으면(옮김·삭제) 그 아래로 살아남은 첫 행을 보던 화면 위치에 둔다.
      for (let i = anchor?.index ?? shown.keys.length; i < shown.keys.length; i++) {
        const index = keys.indexOf(shown.keys[i])
        if (index < 0) continue
        const top = anchorScrollTop(offsets, index, shown.offsets[i] - scrollEl.scrollTop, 0)
        if (top !== null) scrollEl.scrollTo({ top, behavior: 'instant' })
        break
      }
    }
    shownRef.current = { keys, offsets, resetKey }
    // 다시 보인 커밋 — 되살아난 위치는 scroll 을 내지 않을 수 있어 직접 알린다. 안 하면 useScrollAnchor 는 숨은 동안 잃은 앵커를,
    // useRowWindow 는 맨 위로 어림한 범위를 다음 스크롤까지 들고 있다(새 메일에 밀림·빈 목록이 한 번 그려짐).
    if (hiddenRef.current) scrollEl.dispatchEvent(new Event('scroll'))
    hiddenRef.current = false
  })
}
