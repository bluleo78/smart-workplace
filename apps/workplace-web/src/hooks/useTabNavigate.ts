import { useNavigate } from 'react-router-dom'

/**
 * 주소가 값인 탭의 이동(WP-3433) — 탭을 한 번 바꾸면 방문 기록이 하나만 쌓이게 한다.
 * Radix Tabs 는 마우스 한 번에 mousedown 과 focus 에서 onValueChange 를 두 번 부르는데, 라우터의 위치 갱신이
 * 전환(transition)에 밀려 있는 동안이라 탭 값은 아직 예전 것이어서 같은 곳으로 두 번 push 된다.
 * 그래서 push 때 동기로 바뀌는 `window.location` 과 갈 주소를 비교해 이미 거기면 이동하지 않는다.
 * 비교는 pathname+search 를 URL 로 정규화해서 한다(인코딩 차이 흡수). `to` 는 `/` 로 시작하는 절대 경로를 준다.
 * 해시(#)는 비교하지 않는다 — 해시만 다른 탭에는 이 훅을 쓰지 않는다(이동하지 않는다).
 */
export function useTabNavigate(): (to: string) => void {
  const navigate = useNavigate()
  return (to) => {
    const target = new URL(to, window.location.href)
    if (target.pathname + target.search === window.location.pathname + window.location.search) return
    navigate(to)
  }
}
