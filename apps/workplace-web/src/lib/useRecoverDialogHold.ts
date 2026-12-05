// 조치 창 유지 훅(WP-2438) — 이슈 워크플로우 카드·배너·실행 상세가 함께 쓴다.
// 왜: 조치 창이 열려 있는 동안 실행이 멈춤에서 풀려도(다른 사람의 조치 등) 창이 요청 결과(실패 오류)를 보여 주고 닫힐 수 있어야 한다.
// 창이 "제출을 이미 보냈는지" 를 호출자가 이슈 단위 요청 수로 짐작하지 않고, 창이 직접 알린 신호(markSent)만 쓴다.
import { useCallback, useState } from 'react'

export interface RecoverDialogHold {
  /** 열린 창이 고정한 run.revision — 닫혀 있으면 null. */
  openRevision: number | null
  /** 창이 열려 있고 확인(제출)을 이미 보낸 상태 — 이때는 멈춤이 풀려도 창을 내리지 않고 결과를 보인다. */
  held: boolean
  /**
   * 보낸 창을 아직 그려 두어야 하는가 — held 와 같되 창을 닫은 뒤 닫힘(퇴장 애니메이션·포커스 복원)이 끝나 release 가 불릴 때까지 true 다.
   * 닫는 순간 창을 언마운트하면 닫힘 애니메이션과 포커스 복원이 끊기므로 호출자는 이 값으로 창을 그린다(WP-2428 리뷰 후속 2).
   */
  retained: boolean
  /** 창을 연다 — 고정할 revision 을 정하고 제출 표시는 지운다. */
  open: (revision: number) => void
  /** 창을 닫는다 — revision 을 지운다. 제출 표시는 닫힘이 끝난 뒤 release 가 지운다. */
  close: () => void
  /** 닫힘이 끝났을 때 제출 표시를 지운다(RecoverDialog.onClosed 에 연결). */
  release: () => void
  /** 창이 확인을 눌러 제출을 시작했음을 표시한다(RecoverDialog.onSubmitted 에 연결). */
  markSent: () => void
}

/** 열림 revision 과 제출 표시를 한 상태로 묶는다 — 둘이 따로 놀아 「닫혔는데 제출 표시만 남는」 조합이 생기지 않게(WP-2438 리뷰 후속). */
interface HoldState {
  openRevision: number | null
  sent: boolean
}

const CLOSED: HoldState = { openRevision: null, sent: false }

export function useRecoverDialogHold(): RecoverDialogHold {
  const [state, setState] = useState<HoldState>(CLOSED)
  const open = useCallback((revision: number) => setState({ openRevision: revision, sent: false }), [])
  // 닫을 때 제출 표시는 남긴다 — 닫힘이 끝나(release) 지워진다. 보내지 않은 창은 지울 것이 없다.
  const close = useCallback(() => setState((s) => (s.openRevision === null ? s : { ...s, openRevision: null })), [])
  const release = useCallback(() => setState((s) => (s.sent ? { ...s, sent: false } : s)), [])
  // 열려 있을 때만 받는다 — 닫힌 채 늦게 도착한 신호는 아무도 release 하지 않아 표시가 영영 남는다.
  const markSent = useCallback(() => setState((s) => (s.openRevision === null || s.sent ? s : { ...s, sent: true })), [])
  const { openRevision, sent } = state
  // sent 는 열린 동안 또는 닫힘이 끝나기 전에만 참이므로 retained 는 sent 그대로, held 는 열린 동안만이다.
  return { openRevision, held: openRevision !== null && sent, retained: sent, open, close, release, markSent }
}
