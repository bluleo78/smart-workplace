// 상단 오른쪽 액션 폭과 칩 반폭 보정을 칩 포털에 CSS 변수로 넘기는 훅(WP-1415).
// 왜: 칩은 body 에 portal 된 fixed 요소라 헤더 우측 액션의 폭·칩 자신의 폭을 CSS 로 알 수 없다.
// 액션이 칩을 침범할 만큼 넓으면 TopCenterSlot 의 3 번째 min() 항이 칩을 왼쪽으로 밀어 겹침을 막는다.
// 3 항의 오프셋은 칩 반폭에 맞게 바뀐다 — 동그라미(32px)면 128px, 일반 칩(140px)이면 182px.
// (오프셋 = 128 + (칩폭-32)/2: 128px 는 동그라미 반폭 16 + 간격 8 + 검색 32 + 간격 8 + 「?」 32 + 간격 16 + 여백 16 — WP-1505 에서 「?」 자리 40px 를 더했다.)
// WP-3483·WP-3490: 첨부 미리 보기를 열면(AI 옆 패널이 열렸든 닫혔든) 그 머리 줄이 페이지 헤더 위를 덮는다.
// 옆 패널을 연 배치의 액션 자리는 페이지 헤더와 미리 보기 머리 줄 중 큰 쪽이고, 화면 전체를 덮은 배치(modal)는 미리 보기 머리 줄만 센다.
import { useLayoutEffect, useRef, useState } from 'react'

import { TOP_CENTER_FRAME_SELECTOR } from '@/components/ai/aiPanelSurface'

import { COVER_TITLE_SELECTOR, isModalCover } from './headerDensity'
import { useActiveDensityHeader, useHeaderDensity } from './HeaderDensityContext'
import { createShellRootObserver, touchesFrame } from './shellRootObserver'

/** 헤더 우측 액션 표식(Page.Header 의 data-ai-actions). */
const ACTIONS_SELECTOR = '[data-ai-actions]'
/** 페이지를 덮은 화면(첨부 미리 보기)의 머리 줄 액션 표식(WP-3483) — data-ai-actions 는 다른 훅이 문서 첫 요소로 찾아 다시 쓰지 않는다. */
const COVER_ACTIONS_SELECTOR = '[data-ai-cover-actions]'
/** 상단 가운데 틀 표식(TopCenterSlot 의 data-ai-chip — 폭이 칩 폭과 같다, 검색은 absolute). */
const CHIP_SELECTOR = TOP_CENTER_FRAME_SELECTOR

/** 페이지 좌우 여백(pageGutterClass px-4) — 칩 오프셋의 「여백 16」이 이미 세는 몫이라 액션 자리에서 뺀다. */
const PAGE_GUTTER = 16

/**
 * 액션 왼쪽 끝에서 본문 오른쪽 끝(여백 제외)까지의 거리 — 보통은 액션이 본문 오른쪽 끝에 붙어 액션 폭과 같다.
 * 홈은 제목 줄을 가운데 1440px 로 모아 액션 오른쪽이 비므로 그 빈 폭까지 더해야 칩이 액션 앞에서 멈춘다(WP-3327).
 */
function readActionsRoom(header: HTMLElement | null, actions: HTMLElement | null) {
  if (!header || !actions) return 0
  const box = actions.getBoundingClientRect()
  return Math.max(box.width, header.getBoundingClientRect().right - PAGE_GUTTER - box.left)
}

/** 페이지를 덮은 화면(첨부 미리 보기) — 머리 줄 액션(없으면 null)과, 옆 패널이 닫힌 채 화면 전체를 덮었는지(modal). */
interface Cover {
  actions: HTMLElement | null
  modal: boolean
}

/** 지금 페이지를 덮은 화면을 찾는다 — 표식만 보고 레이아웃은 읽지 않는다. */
function findCover(): Cover {
  const actions = document.querySelector<HTMLElement>(COVER_ACTIONS_SELECTOR)
  // 닫혀 있는 동안(대부분)에는 제목 표식까지 찾지 않는다.
  return { actions, modal: actions !== null && isModalCover(document.querySelector(COVER_TITLE_SELECTOR)) }
}

/** 액션 자리와 칩 폭(읽기만 — 쓰기와 섞으면 쓰기 뒤 읽기가 강제 레이아웃을 또 부른다, WP-2078). */
function readGeometry(chip: HTMLElement, header: HTMLElement | null, actions: HTMLElement | null, cover: Cover) {
  // 덮은 화면의 액션은 머리 줄 오른쪽 끝(여백 16)에 붙어 있어 폭이 곧 자리다. 95% 에서 커지며 열리는 동안에도 맞게 확대의 영향을 받지 않는 offsetWidth 로 읽는다.
  const coverRoom = cover.actions?.offsetWidth ?? 0
  return {
    // 화면 전체를 덮었으면(modal) 페이지 액션은 가려져 있다 — 그 폭까지 세면 단추가 많은 페이지에서 묶음이 왼쪽으로 밀려 파일 이름이 사라진다(WP-3490).
    // 옆 패널을 연 배치는 바꿔치기하지 않고 max — 덮은 쪽 단추가 더 적어도 묶음이 오른쪽으로 움직이거나 접힌 단계가 풀리지 않는다(WP-3483).
    actionsRoom: cover.modal ? coverRoom : Math.max(readActionsRoom(header, actions), coverRoom),
    chipWidth: chip.getBoundingClientRect().width,
  }
}

/** 읽어 둔 폭을 위치 CSS 변수로 쓴다(쓰기만) — 같은 배치에서 정지선을 계산한다. */
function writeGeometry(chip: HTMLElement, { actionsRoom, chipWidth }: { actionsRoom: number; chipWidth: number }) {
  chip.style.setProperty('--ai-actions-width', `${actionsRoom}px`)
  chip.style.setProperty('--ai-chip-offset', `${128 + Math.max(0, (chipWidth - 32) / 2)}px`)
}

/**
 * [data-ai-actions]·[data-ai-cover-actions] 가 차지하는 오른쪽 자리(둘 중 큰 값, 화면 전체를 덮은 미리 보기면 뒤의 것만)를 --ai-actions-width 로, [data-ai-chip] 의 폭을 --ai-chip-offset 로 복사한다.
 * 액션이 없으면(모바일·헤더 없는 화면) 0px — 3 번째 항이 100%-오프셋 가 돼 기본 중앙보다 항상 크므로 영향 없음.
 * 액션은 칩보다 늦게 마운트될 수 있어(페이지 헤더가 포털 이후 렌더) MutationObserver 로 등장까지 기다린다.
 * 재측정: 헤더 크기(가운데로 모은 제목 줄은 패널을 열면 액션 자리가 바뀐다)·액션 크기·칩 크기(동그라미↔일반 전환)·창 resize·액션 등장/사라짐.
 *
 * 타이밍(WP-2078): 앱 셸 첫 커밋 안에서는 레이아웃을 읽지 않는다(첫 커밋의 13~20% 가 강제 레이아웃이었다).
 *  - 첫 값은 ResizeObserver 의 첫 알림이 넣는다 — 브라우저 자기 레이아웃 뒤·페인트 전이라 첫 프레임에 이미 맞는다.
 *    새로 observe 한 요소는 그 요소에 대한 첫 알림이 오므로 늦게 나타난 칩·액션도 같은 경로로 맞춘다.
 *  - 그 칩에 대한 첫 적용(화면 전체를 덮은 미리 보기가 닫힌 직후의 적용 포함)만 위치 전환을 끄고 다음 rAF 에 되돌린다(강제 읽기로 확정하지 않는다).
 *  - 마운트 뒤 밀도(folded·circle)·헤더가 바뀐 커밋은 레이아웃 효과에서 동기로 갱신한다 — 동그라미→알약 첫 프레임에
 *    옛 오프셋이 쓰여 검색이 액션에 겹치던 회귀(WP-1415)를 막는다.
 *  - 단 칩이 아직 첫 적용 전일 때의 헤더 등록(null -> 요소) 커밋만 건너뛴다 — 이 커밋은 부팅 중 연쇄 커밋이라 읽으면
 *    강제 레이아웃이 옮겨 올 뿐이고, 관찰자의 첫 알림이 곧 값을 넣는다. 칩을 이미 맞춘 뒤(콜드 로드에서 페이지 청크가
 *    늦게 와 헤더가 나중에 등록) 오는 헤더는 동기 경로로 맞춘다 — 건너뛰면 전환이 켜진 채 칩이 200ms 미끄러진다.
 */
export function useAiActionsWidth() {
  const header = useActiveDensityHeader()
  const { folded, circle } = useHeaderDensity()
  // 직전 커밋의 헤더·밀도(null 이면 첫 마운트 커밋). 첫 마운트는 건너뛰고 — 강제 레이아웃 없이 ResizeObserver 첫 알림이
  // 값을 넣는다 — 헤더가 null -> 요소로만 바뀐 등록 커밋을 가려내는 데도 쓴다.
  // (StrictMode 의 개발 빌드는 효과를 두 번 돌려 refs 가 남은 두 번째 실행에서 강제 레이아웃이 나는 것이 정상이다 — 운영은 영향 없음.)
  const prev = useRef<{ header: HTMLElement | null; folded: boolean; circle: boolean } | null>(null)
  // 첫 적용(전환 끄기)을 이미 거친 칩. 칩이 바뀌면(포털 재생성) 다시 첫 적용으로 보고, 화면 전체를 덮은 미리 보기가 닫힐 때도 빼서 전환 없이 되돌린다. 한 번만 만든다.
  const [applied] = useState(() => new WeakSet<HTMLElement>())
  useLayoutEffect(() => {
    const before = prev.current
    prev.current = { header, folded, circle }
    if (!before) return
    const chip = document.querySelector<HTMLElement>(CHIP_SELECTOR)
    // 칩이 없으면 쓸 곳이 없다 — 칩이 생기면 관찰자 효과가 observe 하고 첫 알림이 값을 넣는다.
    if (!chip) return
    // 헤더 등록 커밋(null -> 요소, 밀도 그대로)은 칩이 아직 첫 적용 전일 때만 건너뛴다(이유는 위 독블록 참고).
    // 칩을 이미 맞춘 뒤의 늦은 헤더·밀도 변경·헤더 교체는 아래 동기 경로.
    if (before.header === null && header !== null && before.folded === folded && before.circle === circle
        && !applied.has(chip)) return
    const actions = header?.querySelector<HTMLElement>(ACTIONS_SELECTOR) ?? null
    // 밀도 단계의 폭 변경은 위치 보정과 한 페인트에 반영한다. ResizeObserver까지 기다리면
    // 동그라미→알약의 첫 프레임이 옛 오프셋을 써 검색이 액션에 54px 겹친다.
    // 읽기를 먼저 모은 뒤 전환을 끄고 쓴다 — 끄기를 먼저 쓰면 읽기에서 스타일·레이아웃이 한 번 더 강제된다.
    const geometry = readGeometry(chip, header, actions, findCover())
    const transition = chip.style.transitionProperty
    chip.style.transitionProperty = 'none'
    writeGeometry(chip, geometry)
    applied.add(chip)
    // 새 정지선을 전환 없이 확정한 뒤 일반 레일/패널 이동의 위치 전환을 복원한다.
    // 이 동기 경로의 강제 flush 는 1회 남는다(설계 — WP-1415, 첫 프레임 겹침 방지).
    chip.getBoundingClientRect()
    chip.style.transitionProperty = transition
  }, [header, folded, circle, applied])
  // 관찰자 등록도 레이아웃 효과로 — 첫 페인트 전에 observe 해야 첫 알림이 첫 프레임 안에 온다.
  useLayoutEffect(() => {
    let actions: HTMLElement | null = null
    let cover: Cover = { actions: null, modal: false }
    let chip: HTMLElement | null = null
    // 첫 적용이 끈 전환을 되돌리는 함수(대기 중일 때만 있음)와 그 rAF id.
    let restore: (() => void) | null = null
    let raf = 0
    const flushRestore = () => {
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      restore?.()
      restore = null
    }
    const update = () => {
      if (!chip) return
      const target = chip
      // RO 시점에는 레이아웃이 깨끗해 두 요소를 한 번에 읽어도 강제 레이아웃이 아니다 — entry.borderBoxSize 는 알림 온 요소만
      // 줘서 다른 쪽 폭을 따로 캐시해야 하므로 getBoundingClientRect 로 함께 읽는다.
      // 읽기를 먼저 — 아래 전환 끄기(쓰기) 뒤에 읽으면 스타일·레이아웃이 한 번 더 강제된다.
      const geometry = readGeometry(target, header, actions, cover)
      if (!applied.has(target)) {
        // 그 칩의 첫 적용: 새 값으로 위치가 전환을 타고 따라가지 않게 끄고, 다음 프레임에 되돌린다.
        applied.add(target)
        flushRestore()
        const transition = target.style.transitionProperty
        target.style.transitionProperty = 'none'
        restore = () => { target.style.transitionProperty = transition }
        raf = requestAnimationFrame(flushRestore)
      }
      writeGeometry(target, geometry)
    }
    // RO 알림마다 attach 로 헤더의 지금 셸을 먼저 따라간다(WP-2934 리뷰 후속). 헤더가 다시 마운트되지 않고 셸 사이로 옮겨지는 배치에서는
    // 창 resize 가 셸 교체 커밋보다 먼저 와 그때의 attach 는 옛 셸을 본다 — 헤더가 옮겨진 뒤 액션·틀의 크기 알림이 새 셸로 옮길 유일한 계기다.
    // attach 는 레이아웃을 읽지 않고, 틀이 바뀌었으면 새로 observe 한 요소의 첫 알림이 그 틀에 다시 값을 넣는다.
    const ro = new ResizeObserver(() => {
      attach()
      update()
    })
    // WP-2925: 틀은 셸 직속이라 셸 직속 자식 변화도 본다. 헤더가 다른 셸로 옮겨지면 attach 가 관찰 대상을 옮긴다(WP-2934).
    const shellObserver = createShellRootObserver((records) => { if (touchesFrame(records)) attach() })
    // 헤더와 포털이 각기 늦게 나타나도 두 요소를 함께 다시 연결한다.
    function attach() {
      shellObserver.track(header)
      const nextActions = header?.querySelector<HTMLElement>(ACTIONS_SELECTOR) ?? null
      const nextChip = document.querySelector<HTMLElement>(CHIP_SELECTOR)
      // 미리 보기는 body 포털이라 아래 body 관찰이 붙고 떨어지는 것을 알린다.
      // 옆 패널을 열고 닫을 때도 대화상자가 다시 붙어 같은 관찰이 알린다 — 그때 표식 값(modal)도 새로 읽는다(WP-3490).
      const nextCover = findCover()
      // 화면 전체를 덮은 미리 보기가 닫히면 자리를 전환 없이 되돌린다 — 넓은 페이지 단추 위를 묶음이 미끄러져 지나가면 그 사이 누른 것을 묶음이 가로챈다.
      if (cover.modal && !nextCover.actions && nextChip) applied.delete(nextChip)
      if (actions !== nextActions || chip !== nextChip || cover.actions !== nextCover.actions || cover.modal !== nextCover.modal) {
        ro.disconnect()
        actions = nextActions
        cover = nextCover
        chip = nextChip
        // 헤더는 액션이 있을 때만 — 액션 자리를 재는 기준(본문 오른쪽 끝)이다.
        if (header && actions) {
          ro.observe(header)
          ro.observe(actions)
        }
        // 덮은 화면의 액션은 페이지 헤더와 무관하게 본다 — 늦게 들어오는 HTML 스크립트 스위치도 이 크기 알림으로 다시 잰다.
        if (cover.actions) ro.observe(cover.actions)
        if (chip) ro.observe(chip)
        // 새로 observe 한 요소는 ResizeObserver 가 첫 알림을 준다 — 즉시 읽지 않는다(커밋 안 강제 레이아웃 방지).
      }
    }
    attach()
    const bodyObserver = new MutationObserver(attach)
    bodyObserver.observe(document.body, { childList: true })
    const headerObserver = new MutationObserver(attach)
    if (header) headerObserver.observe(header, { childList: true, subtree: true })
    // 창 크기 변화도 잴 때마다 attach 로 지금 틀을 다시 찾는다(WP-2934). 셸 교체보다 먼저 올 수 있어 셸을 옮기는 것은 위 RO 경로다.
    const onResize = () => {
      attach()
      update()
    }
    window.addEventListener('resize', onResize)
    return () => {
      ro.disconnect()
      bodyObserver.disconnect()
      shellObserver.disconnect()
      headerObserver.disconnect()
      window.removeEventListener('resize', onResize)
      // 대기 중인 rAF 를 취소하되 끈 전환은 되돌려 둔다.
      flushRestore()
    }
  }, [header, applied])
}
