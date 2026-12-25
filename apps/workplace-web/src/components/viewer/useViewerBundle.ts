import { useMemo, useState } from 'react'

import type { ViewerItem } from './types'
import { resolveBundle } from './viewerItems'

/**
 * 뷰어 호출부(드라이브·첨부 모아보기·이슈 첨부) 공통 묶음 상태(WP-277).
 * - 현재 키(URL ?preview)를 목록에서 찾고, 목록에서 빠지면(재조회·필터 변경·다른 곳에서 삭제) 마지막으로 본 원본(스냅숏) 1건으로 유지한다.
 *   왜: 열린 뷰어가 목록 재조회로 다른 파일로 바뀌거나 사라지고 낡은 ?preview 만 URL 에 남는 일을 막는다.
 * - 호출부가 「없다」고 판정할 수 있는데(ready) 목록에도 스냅숏에도 없으면 missing — 호출부가 ViewerNotFound 로 안내한다.
 *   받은 적 없는 조회 실패는 「없는 파일」의 근거가 아니다 — 최근·별표·첨부 모아보기는 ready 에서 빼고, DrivePage 는 안내를 그릴 때 거른다(WP-3513).
 * - 넘김(onIndexChange)은 현재 묶음 범위 안에서만 URL 을 바꾼다.
 * - 볼 수 없게 된 원본(isRevoked — 잠긴 드라이브 링크)의 스냅숏은 버린다(WP-3411). 이름·내용을 더 보이지 않고 missing + revoked 가 된다.
 *   한 번 회수하면 잠긴 항목까지 목록에서 사라져도 되살리지 않고, 목록에 다시 나타나야 풀린다.
 * 지금 열린 원본(T)은 current 로 내보내 호출부가 화면 컨텍스트(AI) 등에 재사용한다.
 *
 * @param toItem 원본 → ViewerItem. 렌더마다 새 함수면 목록 변환 memo 가 깨지므로 모듈 함수나 useCallback 으로 넘긴다.
 * @param openKey 묶음 키 → URL 반영(드라이브는 `drive:{id}` 를 숫자 id 로 바꿔 쓴다).
 * @param scope 스냅숏이 속한 범위(메일 = 열린 메일 id). 바뀌면 이전 범위의 스냅숏을 버린다 — 다른 메일 URL 에서
 *   앞 메일 첨부를 계속 보여 주지 않게. 넘기지 않으면(드라이브·이슈) 늘 같은 범위라 기존 동작 그대로다.
 * @param isRevoked 목록에서 빠진 원본이 「볼 수 없게 됨」인지. 넘기지 않으면(드라이브·메일) 늘 스냅숏을 유지한다.
 */
export function useViewerBundle<T>({
  list,
  toItem,
  currentKey,
  ready,
  openKey,
  scope,
  isRevoked,
}: {
  list: T[]
  toItem: (t: T) => ViewerItem
  currentKey: string | null
  ready: boolean
  openKey: (key: string) => void
  scope?: unknown
  isRevoked?: (t: T) => boolean
}) {
  // 스냅숏은 찍은 범위와 함께 든다 — 범위가 바뀌면 렌더 중 바로 무효(이펙트 없이, 다음 set 에서 새 범위로 덮인다).
  const [snap, setSnap] = useState<{ t: T; scope: unknown; revoked?: boolean } | null>(null)
  const snapshot = snap != null && Object.is(snap.scope, scope) ? snap.t : null
  const setSnapshot = (t: T) => setSnap({ t, scope })
  const items = useMemo(() => list.map(toItem), [list, toItem])
  const listIndex = currentKey == null ? -1 : items.findIndex((i) => i.key === currentKey)
  // 목록에서 찾은 현재 원본을 스냅숏으로 기억한다(렌더 중 갱신 — 같은 원본이면 다시 set 하지 않아 수렴한다).
  // 클릭 외 경로(다른 인스턴스·딥링크·넘김)로 연 파일도 이후 목록에서 빠지면 그대로 유지된다.
  const hit = listIndex >= 0 ? list[listIndex] : null
  // 회수 표시가 있으면 같은 원본이어도 다시 찍어 표시를 푼다.
  if (hit != null && (hit !== snapshot || snap?.revoked)) setSnapshot(hit)
  const snapItem = useMemo(() => (snapshot != null ? toItem(snapshot) : null), [snapshot, toItem])
  // 닫아 둔 사이 회수된 항목이 목록에 돌아오면 표시를 푼다 — 열려 있을 때는 위의 hit 가 푼다.
  const restored = hit == null && snap?.revoked && snapItem != null ? list[items.findIndex((i) => i.key === snapItem.key)] : undefined
  if (restored !== undefined && isRevoked?.(restored) !== true) setSnapshot(restored)
  // 들고 있는 스냅숏이 회수됐는가 — 뷰어가 닫혀 있어도(키 없음) 판정한다. 닫은 사이 잠기고 링크까지 제거되면
  // 뒤로 가기로 다시 열 때 회수된 줄 알 길이 없다(WP-3411 리뷰 후속).
  const snapRevoked = hit == null && snapshot != null && (snap?.revoked === true || isRevoked?.(snapshot) === true)
  // 회수를 스냅숏에 새겨 둔다(렌더 중 갱신 — 한 번 새기면 다시 set 하지 않는다). 다음 조회에서 잠긴 항목이 빠져도 유지된다.
  if (snapRevoked && snap != null && !snap.revoked) setSnap({ ...snap, revoked: true })
  // 화면에는 현재 키의 것일 때만 회수로 알린다 — 스냅숏은 한 칸이라 다른 키의 것일 수 있다.
  const revoked = snapRevoked && snapItem?.key === currentKey
  const bundle = resolveBundle(items, currentKey, revoked ? null : snapItem)
  // 묶음 항목과 같은 순서의 원본 — 목록 묶음이면 목록, 스냅숏 묶음이면 [스냅숏].
  const sources: T[] = listIndex >= 0 ? list : bundle && snapshot != null ? [snapshot] : []

  /** 목록에서 클릭해 연다 — 목록이 placeholder 등으로 잠시 비어도 바로 보이도록 스냅숏을 먼저 둔다. */
  const open = (t: T) => {
    setSnapshot(t)
    openKey(toItem(t).key)
  }
  /** 뷰어 넘김 — 목록이 줄어 범위를 벗어난 요청은 무시한다. */
  const onIndexChange = (i: number) => {
    const t = sources[i]
    if (t !== undefined) open(t)
  }
  return {
    bundle,
    /** 지금 열린 원본(목록 → 스냅숏 순으로 해석) — 호출부가 같은 조회를 반복하지 않고 화면 컨텍스트(AI) 등에 쓴다. */
    current: bundle ? (sources[bundle.index] ?? null) : null,
    missing: currentKey != null && bundle == null && ready,
    /** 현재 키의 원본이 볼 수 없게 되어 거둔 상태 — 호출부가 안내 문구를 가른다. */
    revoked,
    open,
    onIndexChange,
  }
}
