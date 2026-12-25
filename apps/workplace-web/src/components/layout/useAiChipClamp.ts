// 헤더 좌측 그룹을 AI 칩 좌측 경계 앞에서 자르는 훅 — 칩 위치를 실측해 max-width 를 직접 정한다.
// 왜: 칩은 body 에 portal 된 fixed 요소라 위치가 레일 폭(56↔152px)·AI 옆 패널 폭(--ai-side-width)에 따라 바뀐다.
// 고정식(50vw-360px)은 레일 펼침에서 겹치고, 칩이 비켜난 상황에선 필요 이상으로 제목을 잘랐다(#830 일반화).
// 칩 오른쪽 검색·「?」(WP-1505)·도움말 패널 폭(--help-side-width)은 칩 위치(TopCenterSlot 의 min() 항)에만 들어가고,
// 이 훅은 그 결과인 칩 왼쪽 경계만 재므로 계산이 바뀌지 않는다.
import { type RefObject, useLayoutEffect } from 'react'

import { TOP_CENTER_FRAME_SELECTOR } from '@/components/ai/aiPanelSurface'

import { createShellRootObserver, touchesFrame } from './shellRootObserver'

/** 칩과 좌측 그룹 사이 최소 간격(px). */
const CHIP_GAP = 16
/** 칩이 아무리 가까워도 남기는 좌측 그룹 최소 폭의 기본값(px) — 칩이 그룹보다 왼쪽에 있는 극단 배치 대비. */
const MIN_GROUP_WIDTH = 120
/** 상단 가운데 틀 표식(AIChip·TopCenterSlot 의 data-ai-chip — 비서가 없으면 검색 트리거 틀, WP-1324·WP-1353). */
const CHIP_SELECTOR = TOP_CENTER_FRAME_SELECTOR
/** 헤더 우측 액션 표식(Page.Header 의 data-ai-actions) — 액션 자리(액션 왼쪽 끝 ~ 본문 오른쪽 끝)가 칩 left 를 결정한다(3 번째 min 항, WP-1415). */
const ACTIONS_SELECTOR = '[data-ai-actions]'

/**
 * group 의 style.maxWidth = 칩 좌측 − 그룹 좌측 − 16px(최소 minWidth, 기본 120px). 칩이 없거나 released(헤더 넣기 단계, WP-1611)면 제한을 푼다.
 * 재측정 시점: 헤더 크기 변화(레일 토글·패널 열림/폭 조절·창 크기 — ResizeObserver),
 * 칩의 크기 변화(동그라미↔알약 — 위치를 전환 없이 옮겨 transitionend 가 없고 헤더 크기도 그대로일 수 있다, WP-3483),
 * 칩의 left 전환 종료(transitionend),
 * 칩의 style 변화(useAiActionsWidth 가 전환을 끄고 옮기면 transitionend 가 없다 — 미리 보기를 닫을 때, WP-3518),
 * 셸 직속(WP-2925, 헤더가 옮겨지면 새 셸 — WP-2934)·body 직계 자식 중 칩이 붙거나 떨어질 때(MutationObserver).
 * 창 resize 는 헤더(콘텐츠 영역) 크기를 바꾸므로 ResizeObserver 가 함께 잡는다.
 * 관찰자 콜백은 한 프레임에 모아(requestAnimationFrame) rect 두 번 읽고 style 한 번 쓴다 — 첫 측정만 페인트 전에 바로 한다.
 */
export function useAiChipClamp(groupRef: RefObject<HTMLElement | null>, released = false, minWidth = MIN_GROUP_WIDTH) {
  useLayoutEffect(() => {
    const group = groupRef.current
    if (!group) return
    // 상단 가운데 단추가 헤더 안으로 들어오면(WP-1611) 숨긴 틀은 좌측 그룹을 가리지 않는다 — 제한을 풀고 flex(min-w-0)가 줄이게 둔다.
    // 숨긴 틀 기준으로 계속 자르면 최소 120px 에서 멈춰 넘친 글자가 헤더 단추 밑으로 들어간다(이 이슈의 원인).
    if (released) {
      group.style.maxWidth = ''
      return
    }
    let chip: HTMLElement | null = null
    let frame = 0

    // 칩 자신의 left 전환이 끝났을 때만 — 색·테두리 전환이나 자식에서 버블된 transitionend 는 위치와 무관.
    const onTransitionEnd = (e: TransitionEvent) => {
      if (e.target === chip && e.propertyName === 'left') schedule()
    }

    // 위치 변수·전환 끄기는 칩의 인라인 style 로 온다 — 다음 프레임에 새 자리를 잰다. 전환을 타는 이동이면 끝난 뒤 transitionend 가 한 번 더 잰다.
    const styleObserver = new MutationObserver(schedule)

    // 칩은 셸 직속이라 헤더(그룹)가 속한 셸의 직속 자식 변화를 본다. 셸이 바뀌면 measure 가 관찰 대상을 옮긴다(WP-2934) —
    // 헤더가 옮겨진 뒤 그 크기 변화(ResizeObserver → schedule → measure → track)가 옮기는 경로다.
    const shellObserver = createShellRootObserver((records) => {
      if (touchesFrame(records)) schedule()
    })

    const measure = () => {
      // 그룹이 지금 속한 셸을 따라간다 — closest 만 쓰고 레이아웃은 읽지 않는다.
      shellObserver.track(group)
      // 칩 portal 은 모드 전환·재마운트로 교체될 수 있어 매번 연결 상태를 확인하고 다시 찾는다.
      const found = document.querySelector<HTMLElement>(CHIP_SELECTOR)
      if (found !== chip) {
        chip?.removeEventListener('transitionend', onTransitionEnd)
        found?.addEventListener('transitionend', onTransitionEnd)
        // 칩의 크기·style 도 본다 — 교체되면 관찰을 새 칩으로 옮긴다.
        if (chip) resizeObserver.unobserve(chip)
        styleObserver.disconnect()
        if (found) {
          resizeObserver.observe(found)
          styleObserver.observe(found, { attributeFilter: ['style'] })
        }
        chip = found
      }
      if (!chip) {
        group.style.maxWidth = ''
        return
      }
      const room = chip.getBoundingClientRect().left - group.getBoundingClientRect().left - CHIP_GAP
      group.style.maxWidth = `${Math.max(minWidth, room)}px`
    }

    function schedule() {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }

    let settlingTimer: ReturnType<typeof setTimeout> | undefined
    const resizeObserver = new ResizeObserver(() => {
      schedule()
      // 칩 left 전환(200ms)이 액션 폭 변화로 끊기면 transitionend 가 안 와서 settling 후 재측정한다(WP-1415).
      clearTimeout(settlingTimer)
      settlingTimer = setTimeout(schedule, 250)
    })
    measure()
    // 그룹의 위치·가용 폭은 헤더(=콘텐츠 영역 폭)를 따라 움직인다.
    resizeObserver.observe(group.parentElement ?? group)
    // 액션 폭이 칩 left 를 결정한다(3 번째 min 항) — 액션이 크면 칩이 왼쪽으로 밀리고, 그러면 그룹 클램프도 바뀐다(WP-1415).
    // 칩의 left 전환이 끊기면(액션 폭이 여러 번 바뀌면) transitionend 가 안 와서 여기에서 재측정한다.
    // 액션은 칩보다 늦게 마운트될 수 있어 등장 시점에 관찰을 건다.
    let observedActions: HTMLElement | null = null
    const observeActions = () => {
      const actions = document.querySelector<HTMLElement>(ACTIONS_SELECTOR)
      if (actions === observedActions) return
      observedActions = actions
      if (actions) resizeObserver.observe(actions)
    }
    observeActions()
    const mutationObserver = new MutationObserver((records) => {
      if (touchesFrame(records)) schedule()
    })
    mutationObserver.observe(document.body, { childList: true })
    // 창 resize 는 셸 교체 커밋보다 먼저 올 수 있어 여기서는 보통 옛 셸을 본다 — 관찰을 새 셸로 옮기는 것은 헤더가 옮겨진 뒤의
    // ResizeObserver 경로(measure → track)다(WP-2934 리뷰 후속). 여기서는 이미 옮겨진 뒤 온 resize 만 잡아, 셸이 바뀐 때만 다시 잰다.
    // 셸이 그대로인 크기 변화는 위 ResizeObserver 가 잰다 — 여기서 또 재면 크기 변화마다 rect 읽기가 겹친다.
    const onResize = () => { if (shellObserver.track(group)) schedule() }
    window.addEventListener('resize', onResize)
    // 액션은 헤더(그룹의 부모) 자식이라 헤더의 childList 로 등장/교체를 감지한다.
    const header = group.parentElement
    let actionsMutationObserver: MutationObserver | null = null
    if (header) {
      actionsMutationObserver = new MutationObserver(observeActions)
      actionsMutationObserver.observe(header, { childList: true })
    }
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(settlingTimer)
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      styleObserver.disconnect()
      shellObserver.disconnect()
      window.removeEventListener('resize', onResize)
      actionsMutationObserver?.disconnect()
      chip?.removeEventListener('transitionend', onTransitionEnd)
      group.style.maxWidth = ''
    }
  }, [groupRef, released, minWidth])
}
