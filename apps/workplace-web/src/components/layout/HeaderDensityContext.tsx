// 포털 AI 칩과 페이지 헤더가 하나의 밀도 상태를 공유한다. 헤더 ref 등록으로 라우트 교체도 추적한다.
// 마지막 단계(docked, WP-1611)에서도 떠 있는 틀은 숨긴 채(visibility) 마운트돼 있어 같은 측정으로 복귀 시점을 판정한다.
import { createContext, type Dispatch, type ReactNode, type SetStateAction, useCallback, useContext, useEffect, useLayoutEffect, useState } from 'react'

import { TOP_CENTER_FRAME_SELECTOR } from '@/components/ai/aiPanelSurface'

import { ACTIONS_GAP, chipExpandDisplacement, COVER_TITLE_SELECTOR, HEADER_DOCK_SELECTOR, HEADER_TITLE_SELECTOR, type HeaderDensityState, isModalCover, nextHeaderDensityState, observeCoverValue, readChipRightStop, titleLeadDeficit } from './headerDensity'
import { createShellRootObserver, touchesFrame } from './shellRootObserver'

const expanded: HeaderDensityState = { folded: false, circle: false, docked: false }
/** 두 밀도 상태가 같은지 — 단계가 바뀔 때만 다시 그리고 안정 대기를 건다. */
const sameState = (a: HeaderDensityState, b: HeaderDensityState) =>
  a.folded === b.folded && a.circle === b.circle && a.docked === b.docked
/** 틀이 left 전환으로 옮겨 가는 중인지 — 이때의 자리는 중간값이다. */
const isMovingLeft = (chip: HTMLElement) =>
  chip.getAnimations?.().some((a) => (a as CSSTransition).transitionProperty === 'left') ?? false
/** 글자 변화는 표식을 단 제목 안의 것만 제목 자리를 바꾼다(WP-3539) — 다른 글자(단추 이름·개수)가 바뀔 때마다 재지 않는다. */
const affectsDensity = (record: MutationRecord) =>
  record.type !== 'characterData' || !!record.target.parentElement?.closest(HEADER_TITLE_SELECTOR)
const DensityContext = createContext(expanded)
const HeaderContext = createContext<HTMLElement | null>(null)
/** 헤더 ref 콜백 — 돌려주는 정리 함수(React 19)가 그 헤더만 등록에서 뺀다. */
type RegisterHeader = (header: HTMLElement | null) => (() => void) | undefined
const RegisterContext = createContext<RegisterHeader>(() => undefined)
/** 상단 가운데 단추를 떠 있게 붙든 창의 수와, 그 수를 바꾸는 함수(WP-3640). */
const FloatingCountContext = createContext(0)
const SetFloatingCountContext = createContext<Dispatch<SetStateAction<number>>>(() => {})

/** 공통 조상에서 헤더를 등록받아 문서 전체 subtree 관찰 없이 밀도를 계산한다. */
export function HeaderDensityProvider({ children }: { children: ReactNode }) {
  // 붙어 있는 헤더를 붙은 순서로 둔다 — 가장 나중 것으로 잰다. 창 안에 끼운 화면의 헤더가 떨어지면 페이지 헤더가 다시 쓰인다(WP-3657).
  const [headers, setHeaders] = useState<HTMLElement[]>([])
  const header = headers.at(-1) ?? null
  // 콜백이 바뀌면 React 가 뗐다 다시 붙여 순서가 뒤바뀌므로 고정한다.
  const registerHeader = useCallback<RegisterHeader>((element) => {
    if (!element) return undefined
    setHeaders((list) => [...list, element])
    return () => setHeaders((list) => list.filter((item) => item !== element))
  }, [])
  const [state, setState] = useState(expanded)
  const [floatingCount, setFloatingCount] = useState(0)

  useEffect(() => {
    let current = expanded
    let chip: HTMLElement | null = null
    let left: HTMLElement | null = null
    let actions: HTMLElement | null = null
    let foldDisplacement = 0
    let unfoldedActionsWidth: number | null = null
    let settling = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // 미리 보기가 페이지를 덮기 직전의 단계(WP-3483) — 덮은 동안만 있다. 되돌아갈 때는 여유를 더 요구해(동그라미 268px·헤더 200px)
    // 다시 재기만 하면 닫은 뒤에도 좁은 단계에 남으므로, 닫히면 이 단계로 되돌리고 거기서부터 잰다.
    let beforeCover: { state: HeaderDensityState; unfoldedActionsWidth: number | null } | null = null
    let coverFrame = 0
    // 옆 패널이 닫힌 채 화면 전체를 덮은 미리 보기(WP-3490). 이때 페이지 헤더는 미리 보기 뒤에 가려져, 묶음을 넣으면
    // 미리 보기에서 AI·검색·「?」를 쓸 수 없다(WP-2925) — 미리 보기 제목으로 재고 헤더 넣기를 쓰지 않는다.
    let modalCover = false
    const publish = (next: HeaderDensityState) => {
      if (sameState(next, current)) return
      current = next
      setState(next)
    }
    // 틀의 left 전환(200ms) 중간값은 판정에 쓰지 않는다 — 안정 시간 뒤에 다시 잰다.
    const settle = () => {
      settling = true
      clearTimeout(timer)
      timer = setTimeout(() => { settling = false; measure() }, 250)
    }
    /** 미리 보기가 덮고 걷히는 순간을 잡는다. 요소가 아니라 있고 없음을 본다 — 뷰어는 덮은 채 다시 마운트될 수 있다(Provider 밖·휴대폰 등). */
    const trackCover = (covered: boolean) => {
      if (covered && !beforeCover) {
        // body 관찰자 알림은 액션 자리가 넓어지기(ResizeObserver) 전에 와 current 가 아직 열기 전 단계다.
        beforeCover = { state: current, unfoldedActionsWidth }
      } else if (!covered && beforeCover) {
        unfoldedActionsWidth = beforeCover.unfoldedActionsWidth
        publish(beforeCover.state)
        beforeCover = null
      } else return
      // 틀은 위치만 옮겨 가 크기 알림이 없고, 움직임을 줄인 환경에서는 transitionend 도 없다 — 자리를 잡은 뒤 직접 다시 잰다.
      // 덮은 동안 창·패널 폭이 바뀌었어도 이 재측정이 되돌린 단계에서부터 맞춘다.
      settle()
      // 틀은 다음 프레임에 액션 자리가 고쳐진 뒤에야 움직인다 — 그 프레임이 늦어도 옛 자리를 재지 않게 거기서부터 다시 센다.
      cancelAnimationFrame(coverFrame)
      coverFrame = requestAnimationFrame(settle)
    }
    function measure() {
      if (!chip || !left) { publish(expanded); return }
      if (settling) return
      // 화면이 바빠 전환이 늦게 시작했으면 아직 움직이는 중이다 — 끝날 때까지 미룬다(WP-3483).
      if (isMovingLeft(chip)) { settle(); return }
      const chipBox = chip.getBoundingClientRect()
      const leftBox = left.getBoundingClientRect()
      // 제목은 clamp로 폭이 0이 되어도 시작 좌표가 유효하므로 계속 밀도를 판정한다.
      // 헤더에 넣은(docked) 동안에도 틀은 visibility 로만 숨겨 폭·위치가 남는다 — 그 자리가 돌아갔을 때의 자리다(WP-1611).
      if (!chipBox.width) return
      // 제목 앞 요소(캘린더 「오늘 ‹ ›」)는 제목 자리가 아니라 그만큼 뺀다(WP-3539). left 안에서만 찾는다 —
      // 미리 보기가 덮으면 left 는 미리 보기 제목이라, 가려진 페이지 제목의 값을 빼지 않는다.
      const title = left.querySelector<HTMLElement>(HEADER_TITLE_SELECTOR)
      // scrollWidth 는 정수로 반올림돼 1px 을 더한다 — 소수점 차이로 말줄임이 남지 않게.
      const leadDeficit = title
        ? titleLeadDeficit({ lead: title.getBoundingClientRect().left - leftBox.left, titleWidth: title.scrollWidth + 1 })
        : 0
      const titleSpace = chipBox.left - leftBox.left - 16 - leadDeficit
      const actionsBox = actions?.getBoundingClientRect()
      if (unfoldedActionsWidth !== null && actionsBox) {
        // 같은 시점의 액션 오른쪽 경계에서 펼친 액션의 정지선을 복원한다.
        // 현재 칩이 중앙/패널 한계에 먼저 닿았다면 실제 이동분만 남는다.
        const unfoldedRightStop = actionsBox.right - unfoldedActionsWidth - ACTIONS_GAP
        foldDisplacement = Math.max(0, chipBox.right - unfoldedRightStop)
      }
      const next = nextHeaderDensityState({
        titleSpace,
        leadDeficit,
        hasAuxiliaryActions: header?.dataset.aiHasAuxiliaryActions === 'true',
        hasAiChip: !!chip.querySelector('[data-ai-density-chip]'),
        // 헤더 안 자리가 없는 화면(페이지 헤더 없음)은 떠 있는 틀을 끝까지 유지한다.
        // 가려진 헤더의 자리도 쓰지 않는다 — 이미 들어가 있던 묶음은 다시 위로 나온다(WP-3490).
        hasDockSlot: !modalCover && !!header?.querySelector(HEADER_DOCK_SELECTOR),
        current,
        foldDisplacement,
        // 미리 보기가 덮은 동안의 정지선은 미리 보기 머리 줄에도 달려 있어 페이지 액션만으로 알 수 없다 — 가장 큰 이동분으로 본다.
        circleDisplacement: header && !beforeCover
          ? chipExpandDisplacement({ circleRight: chipBox.right, rightStop: readChipRightStop(header, actions) })
          : undefined,
      })
      if (!sameState(next, current)) {
        if (next.folded && !current.folded) unfoldedActionsWidth = actionsBox?.width ?? null
        if (!next.folded) unfoldedActionsWidth = null
        // 칩 폭 전환에도 같은 안정 시간을 둔다.
        settle()
      }
      publish(next)
    }
    // 틀이 옮겨 간 「뒤」에 다시 잰다(WP-1612). 크기 변화(패널 열림·창 크기)는 틀의 left 를 CSS 변수로 바꿔 200ms 전환을 일으키는데,
    // 그 순간 잰 값은 전환 전 옛 자리다. 위치만 바뀌는 이동은 ResizeObserver 가 보지 못하고, 좌측 그룹이 이미 최소 폭(useAiChipClamp 의 120px)
    // 이하로 짧으면(드라이브 같은 짧은 경로) clamp 변화로도 크기가 안 바뀌어, 전에는 단계가 옛 자리 기준으로 남았다.
    //  - 틀 자신의 left transitionend 에서 다시 잰다 — 색·폭 전환이나 자식에서 버블된 종료는 위치와 무관하다(useAiChipClamp 와 같은 거름).
    //  - 전환이 끊기면(패널 손잡이 끌기의 transition-none 등) 종료 이벤트가 오지 않고, 안정 대기(settling) 중에 온 종료는 건너뛰므로
    //    마지막 크기 변화 250ms 뒤에도 한 번 더 잰다(useAiChipClamp 의 안정 재측정과 같은 대비). 종료가 먼저 오면 그 예약은 거둔다.
    let trailing: ReturnType<typeof setTimeout> | undefined
    // WP-2934: 크기 변화 경로(resize·RO·안정 대기)도 잴 때마다 attach 로 지금 셸의 틀을 다시 찾는다. resize 는 셸 교체보다 먼저 올 수 있어
    // 새 셸로 옮기는 것은 헤더가 옮겨진 뒤의 RO 알림(또는 안정 대기 재측정)이다(리뷰 후속).
    // 헤더가 다른 셸로 옮겨져도 옛 틀을 붙들고 재지 않게 한다(attach 는 레이아웃을 읽지 않는다).
    const remeasure = () => {
      attach()
      measure()
    }
    const measureNowAndSettled = () => {
      remeasure()
      clearTimeout(trailing)
      trailing = setTimeout(remeasure, 250)
    }
    const ro = new ResizeObserver(measureNowAndSettled)
    // WP-2925: 상단 틀은 body 포털이 아니라 셸([data-ai-page-root]) 직속이라 body 관찰로는 늦게 붙는 틀을 못 본다.
    // 셸 직속 자식만 보되(하위 트리 제외) 셸이 바뀌면 관찰 대상을 옮긴다(WP-2934).
    const shellObserver = createShellRootObserver((records) => { if (touchesFrame(records)) scheduleMeasure() })
    const onTransitionEnd = (e: TransitionEvent) => {
      if (e.target !== chip || e.propertyName !== 'left' || settling) return
      clearTimeout(trailing)
      measure()
    }
    function attach() {
      // WP-2934: 헤더가 지금 속한 셸을 따라 관찰 대상을 옮긴다 — 셸 직속에 늦게 붙는 틀(WP-2925)을 새 셸에서도 본다.
      shellObserver.track(header)
      const nextChip = document.querySelector<HTMLElement>(TOP_CENTER_FRAME_SELECTOR)
      const coverTitle = document.querySelector<HTMLElement>(COVER_TITLE_SELECTOR)
      trackCover(coverTitle !== null)
      modalCover = isModalCover(coverTitle)
      // 페이지 헤더가 없는 화면(404 등)은 덮은 미리 보기의 제목으로 잰다 — 묶음이 제목 자리를 먹으면 동그라미로 줄인다(WP-3483).
      // 패널이 닫힌 미리 보기는 페이지 헤더가 있어도 그 제목이 보이는 제목이다(WP-3490).
      const nextLeft = header && !modalCover ? header.querySelector<HTMLElement>('[data-ai-left-group]') : coverTitle
      const nextActions = header?.querySelector<HTMLElement>('[data-ai-actions]') ?? null
      if (nextChip !== chip || nextLeft !== left || nextActions !== actions) {
        ro.disconnect()
        // 틀이 교체되면(모드 전환·재마운트) 전환 종료 듣기도 새 틀로 옮긴다.
        if (nextChip !== chip) {
          chip?.removeEventListener('transitionend', onTransitionEnd)
          nextChip?.addEventListener('transitionend', onTransitionEnd)
        }
        chip = nextChip
        left = nextLeft
        actions = nextActions
        for (const element of [header, chip, left, actions]) if (element) ro.observe(element)
      }
    }
    let rafId: number | null = null
    let fallbackId: ReturnType<typeof setTimeout> | undefined
    // 포털이 삽입된 직후 레이아웃을 강제로 읽지 않도록 body·헤더의 변경 알림을 한 프레임에 모은다(WP-2799).
    // 관찰 대상 교체(attach)는 레이아웃을 읽지 않으니 바로 하고, 크기 측정만 미룬다 — 숨은 탭에서는 rAF 가 돌지 않으므로
    // 짧은 타이머를 함께 걸어 먼저 오는 쪽에서 한 번만 잰다(useMountAfterPaint 의 대비와 같은 이유, 코드 리뷰).
    const runScheduled = () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      clearTimeout(fallbackId)
      rafId = null
      measure()
    }
    const scheduleMeasure = () => {
      attach()
      if (rafId !== null) return
      rafId = requestAnimationFrame(runScheduled)
      fallbackId = setTimeout(runScheduled, 100)
    }
    // 페이지 교체 시 이전 페이지의 상태와 이동량을 물려주지 않는다.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState(expanded)
    attach()
    measure()
    const bodyObserver = new MutationObserver(scheduleMeasure)
    bodyObserver.observe(document.body, { childList: true })
    const coverObserver = observeCoverValue(scheduleMeasure)
    // 제목 칸이 이미 최대 폭이면 글자만 길어져도 크기 알림이 없다 — 글자 변화도 듣는다(WP-3539).
    const headerObserver = new MutationObserver((records) => { if (records.some(affectsDensity)) scheduleMeasure() })
    if (header) headerObserver.observe(header, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['data-ai-has-auxiliary-actions'] })
    window.addEventListener('resize', measureNowAndSettled)
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      clearTimeout(fallbackId)
      cancelAnimationFrame(coverFrame)
      clearTimeout(timer)
      clearTimeout(trailing)
      ro.disconnect()
      bodyObserver.disconnect()
      coverObserver.disconnect()
      shellObserver.disconnect()
      headerObserver.disconnect()
      window.removeEventListener('resize', measureNowAndSettled)
      chip?.removeEventListener('transitionend', onTransitionEnd)
    }
  }, [header])

  return <RegisterContext.Provider value={registerHeader}>
    <HeaderContext.Provider value={header}>
      <SetFloatingCountContext.Provider value={setFloatingCount}>
        <FloatingCountContext.Provider value={floatingCount}>
          <DensityContext.Provider value={state}>{children}</DensityContext.Provider>
        </FloatingCountContext.Provider>
      </SetFloatingCountContext.Provider>
    </HeaderContext.Provider>
  </RegisterContext.Provider>
}

/** 포털과 헤더가 같은 단계 결과를 소비한다. 제공자 밖의 개별 화면은 기본 표시를 유지한다. */
// eslint-disable-next-line react-refresh/only-export-components
export function useHeaderDensity() { return useContext(DensityContext) }
/** 헤더 등록은 ref 콜백으로 처리해 늦은 마운트와 제거를 놓치지 않는다. */
// eslint-disable-next-line react-refresh/only-export-components
export function useHeaderDensityHeader() { return useContext(RegisterContext) }
/** 액션 폭 관찰도 현재 헤더 안에만 한정한다. */
// eslint-disable-next-line react-refresh/only-export-components
export function useActiveDensityHeader() { return useContext(HeaderContext) }
/** 상단 가운데 단추를 헤더에 넣지 않고 띄워 둘지 — 붙든 창이 하나라도 있으면 참(TopCenterSlot 이 읽는다). */
// eslint-disable-next-line react-refresh/only-export-components
export function useTopCenterFloating() { return useContext(FloatingCountContext) > 0 }
/**
 * active 인 동안 검색·「?」를 헤더로 넣지 않고 떠 있게 둔다(WP-3640) — 페이지 헤더는 창의 흐린 막 아래라, 넣으면 누를 수 없다.
 * 밀도 단계는 그대로 재므로 창이 닫히면 곧바로 제 단계로 돌아간다. 화면에 그리기 전에 옮기려 layout effect 다.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useKeepTopCenterFloating(active: boolean) {
  const setCount = useContext(SetFloatingCountContext)
  useLayoutEffect(() => {
    if (!active) return
    setCount((n) => n + 1)
    return () => setCount((n) => n - 1)
  }, [active, setCount])
}
