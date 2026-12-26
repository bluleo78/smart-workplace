// 앱 안 이동(<Link>·코드의 navigate)을 붙들기 — 라우터 navigator 의 push·replace 를 감싼다(WP-3158).
// UNSAFE_NavigationContext 를 쓰는 까닭: 앱은 BrowserRouter 라 라우터 차단(useBlocker)이 없고, 알림 클릭·검색 결과·사용자 메뉴처럼
// 코드가 부르는 navigate 를 막을 공개 API 가 없다. react-router 내부에 기대는 곳은 이 파일 하나다 — 저장 안 한 글을 지키는
// useLeaveGuard 와 새 이슈 창(IssueCreateDialog, WP-3640)이 함께 쓴다. 뒤로 가기·새로고침은 여기서 다루지 않는다.
import { useContext, useEffect, useEffectEvent } from 'react'
import { type Navigator, parsePath, type Path, UNSAFE_NavigationContext, useLocation } from 'react-router-dom'

/** 이동해도 이 화면에 남는지 — pathname 은 지금 주소의 것, replace 는 히스토리를 늘리지 않고 주소만 바꾸는 이동인지. */
export type StaysOn = (to: Partial<Path>, pathname: string, replace: boolean) => boolean

/** 기본 — pathname 이 같으면 남는다. */
const staysOnSamePath: StaysOn = (to, pathname) => to.pathname === pathname

/** 붙드는 쪽 하나 — leaves 면 그 이동을 hold 로 넘긴다. */
type Guard = { leaves: (to: Partial<Path>, replace: boolean) => boolean; hold: (run: () => void) => void }

/** navigator 마다 감싸기는 한 번 — 붙드는 쪽이 여럿이어도 걷는 순서와 무관하게 원래 것이 돌아온다. */
const guardsOf = new WeakMap<Navigator, { guards: Guard[]; restore: () => void }>()

/** push·replace 를 감싸 guards 를 나중에 건 것부터 묻는다. 붙든 이동을 실행하면 그 아래 것에 이어 묻는다. */
function wrapNavigator(navigator: Navigator) {
  const { push, replace } = navigator
  const guards: Guard[] = []
  const wrap =
    (original: Navigator['push'], replacing: boolean): Navigator['push'] =>
    (to, state, opts) => {
      const target = typeof to === 'string' ? parsePath(to) : to
      const pass = ([guard, ...rest]: Guard[]) => {
        if (!guard) original(to, state, opts)
        // 그사이 걷힌 쪽은 건너뛴다.
        else if (guards.includes(guard) && guard.leaves(target, replacing)) guard.hold(() => pass(rest))
        else pass(rest)
      }
      pass([...guards].reverse())
    }
  navigator.push = wrap(push, false)
  navigator.replace = wrap(replace, true)
  return {
    guards,
    restore: () => {
      navigator.push = push
      navigator.replace = replace
    },
  }
}

/** guard 를 걸고, 걷는 함수를 돌려준다. */
function addGuard(navigator: Navigator, guard: Guard) {
  const entry = guardsOf.get(navigator) ?? wrapNavigator(navigator)
  guardsOf.set(navigator, entry)
  entry.guards.push(guard)
  return () => {
    entry.guards.splice(entry.guards.indexOf(guard), 1)
    if (entry.guards.length > 0) return
    entry.restore()
    guardsOf.delete(navigator)
  }
}

/**
 * active 인 동안 화면을 벗어나는 push·replace 를 붙들어 hold 로 넘긴다 — 벗어나는지는 staysOn 이 정한다(기본은 pathname 이 다르면 벗어남).
 * pathname 없는 이동(?preview·해시, 뒤로 가기 표식)은 그대로 보낸다. hold 가 받은 run 을 부르면 붙든 이동을 한다.
 */
export function useNavigationHold(active: boolean, hold: (run: () => void) => void, staysOn: StaysOn = staysOnSamePath) {
  const { navigator } = useContext(UNSAFE_NavigationContext)
  const { pathname } = useLocation()
  // 렌더마다 새 함수가 와도 감싼 것을 갈아끼우지 않는다.
  const stays = useEffectEvent(staysOn)
  const onHold = useEffectEvent(hold)
  useEffect(() => {
    if (!active) return
    return addGuard(navigator, {
      leaves: (to, replace) => to.pathname !== undefined && !stays(to, pathname, replace),
      hold: (run) => onHold(run),
    })
  }, [active, navigator, pathname])
}
