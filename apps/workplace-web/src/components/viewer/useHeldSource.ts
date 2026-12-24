// 같은 파일을 다시 받는 동안 보던 내용을 지키는 훅(WP-3355 리뷰 후속) — 원본이 바뀌어 받는 경로가 달라져도 화면이 비지 않게.
import { useState } from 'react'

import type { PreviewSource } from './usePreviewBlob'

/** 보던 내용을 든 출처. */
export interface HeldSource extends PreviewSource {
  /** 지금 blob 이 새 내용을 기다리며(또는 받지 못해) 대신 보이는 옛 내용인가 — 공유·저장에는 넘기지 않는다. */
  held: boolean
  /** 새 내용 받기에 실패했고 다시 받으면 될 수 있는가 — 호출부가 알맞은 때 refresh 로 다시 받는다. 다시 받는 중에는 거짓. */
  stale: boolean
  /** 보던 내용을 둔 채 다시 받는다(retry 는 비우고 처음부터). */
  refresh: () => void
}

/**
 * 출처가 마지막으로 준 blob 을 들고 있다가, 다시 받는 동안(비었을 때)과 실패했을 때 그것을 대신 준다.
 * 원본 받기·서버 변환 출처 모두 경로가 바뀌면 결과를 비우므로, 두 훅에 같은 규칙을 두 번 넣지 않고 그 위에 한 겹만 둔다.
 * 한 파일의 본문 안에서만 쓴다 — 항목이나 형식이 바뀌면 호출부의 key 로 새로 붙어 앞 내용이 남지 않는다.
 * 파일이 커져 10MB 확인을 새로 물으면 들고 있던 것을 버린다 — 동의한 뒤 옛 내용이 되살아나지 않게.
 */
export function useHeldSource(source: PreviewSource): HeldSource {
  const [last, setLast] = useState<Blob | null>(null)
  const asking = source.confirmSize != null
  // 렌더 중 보정 — 새 blob 이 오면 갈아 들고, 확인을 물으면 버린다(같은 값이면 다시 set 하지 않아 수렴한다).
  const next = asking ? null : (source.blob ?? last)
  if (next !== last) setLast(next)
  const retry = () => {
    setLast(null)
    source.retry()
  }
  const base = { ...source, retry, refresh: source.retry }
  if (source.blob || !next) return { ...base, held: false, stale: false }
  return {
    ...base,
    blob: next,
    error: false,
    failed: null,
    unsupported: false,
    held: true,
    // 다시 물어도 같은 답일 실패(변환 대상 아님·영구 실패)는 되풀이하지 않는다.
    stale: source.error || source.failed?.transient === true,
  }
}
