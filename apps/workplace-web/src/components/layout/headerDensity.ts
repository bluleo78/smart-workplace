// 헤더의 접기와 AI 축소를 순서대로 결정해 서로 다른 측정이 상태를 되돌리지 않게 한다.
// 순서: ① 보조 액션 접기(folded) → ② AI 칩 동그라미(circle) → ③ 상단 가운데 단추를 헤더 안으로 넣기(docked, WP-1611).
/**
 * 페이지 헤더(Page.tsx DesktopPageHeader)가 열어 두는 상단 가운데 단추 자리 표식(WP-1611).
 * 헤더 넣기 단계에서 TopCenterSlot 이 단추를 이 안으로 옮기고, 밀도 측정(HeaderDensityContext)은 이 자리가 있는 화면만 그 단계를 쓴다.
 * 순수 모듈에 두어 TopCenterSlot ↔ HeaderDensityContext 사이에 import 고리가 생기지 않게 한다.
 */
export const HEADER_DOCK_ATTR = 'data-ai-header-dock'
/** HEADER_DOCK_ATTR 를 찾는 선택자 — 문자열을 곳곳에 따로 적지 않는다. */
export const HEADER_DOCK_SELECTOR = `[${HEADER_DOCK_ATTR}]`

/** 페이지를 덮은 화면(첨부 미리 보기)의 제목 칸 표식(WP-3483) — 덮였는지와, 페이지 헤더가 없거나 가려진(modal, WP-3490) 화면의 제목 자리를 이것으로 안다. */
export const COVER_TITLE_ATTR = 'data-ai-cover-title'
/** COVER_TITLE_ATTR 를 찾는 선택자 — 문자열을 곳곳에 따로 적지 않는다. */
export const COVER_TITLE_SELECTOR = `[${COVER_TITLE_ATTR}]`
/** COVER_TITLE_ATTR 속성의 값(WP-3490) — 옆 패널이 닫힌 채 화면 전체를 덮은 미리 보기. 빈 값("")은 패널을 연 배치다. */
export const COVER_TITLE_MODAL = 'modal'
/** 제목 표식이 화면 전체를 덮은 미리 보기의 것인지 — 밀도 판정과 액션 자리 계산이 같은 배치를 보게 한곳에서 정한다(WP-3490). */
export const isModalCover = (coverTitle: Element | null) => coverTitle?.getAttribute(COVER_TITLE_ATTR) === COVER_TITLE_MODAL

/**
 * 덮음 표식의 값 변화를 듣는다 — 도움말 옆으로 비켜서는 미리 보기는 노드를 그대로 두고 값만 바꾼다(WP-3507).
 * 같은 대상을 다시 observe 하면 옵션이 바뀌어 childList 를 잃으므로, body 의 childList 를 보는 관찰자와 따로 둔다.
 */
export function observeCoverValue(onChange: () => void): MutationObserver {
  const observer = new MutationObserver(onChange)
  observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: [COVER_TITLE_ATTR] })
  return observer
}

/**
 * 페이지 헤더의 보이는 제목(h1) 표식(WP-3539) — 밀도 측정이 그룹 왼쪽 끝 ~ 제목 사이의 앞 요소(캘린더 「오늘 ‹ ›」 등) 폭을 안다.
 * leading(뒤로 가기·경로)이 없는 헤더의 제목에만 단다.
 */
export const HEADER_TITLE_ATTR = 'data-ai-title'
/** HEADER_TITLE_ATTR 를 찾는 선택자 — 문자열을 곳곳에 따로 적지 않는다. */
export const HEADER_TITLE_SELECTOR = `[${HEADER_TITLE_ATTR}]`

/** 페이지 좌우 여백(pageGutterClass px-4) — 칩 오프셋의 「여백 16」이 이미 세는 몫이라 액션 자리에서 뺀다. */
const PAGE_GUTTER = 16

/**
 * 액션 왼쪽 끝에서 본문 오른쪽 끝(여백 제외)까지의 거리 — 보통은 액션이 본문 오른쪽 끝에 붙어 액션 폭과 같다.
 * 홈은 제목 줄을 가운데 1440px 로 모아 액션 오른쪽이 비므로 그 빈 폭까지 더해야 칩이 액션 앞에서 멈춘다(WP-3327).
 */
export function readActionsRoom(header: HTMLElement | null, actions: HTMLElement | null) {
  if (!header || !actions) return 0
  const box = actions.getBoundingClientRect()
  return Math.max(box.width, header.getBoundingClientRect().right - PAGE_GUTTER - box.left)
}

/**
 * 칩 오른쪽 끝이 액션 왼쪽 끝에서 떨어져 멈추는 거리(px).
 * 검색 32px + 칩과 검색 간격 8px + 「?」 32px + 검색과 「?」 간격 8px + 액션 앞 간격 16px = 96px(WP-1505 에서 「?」 자리를 더했다).
 */
export const ACTIONS_GAP = 96

/** 칩 오른쪽 끝이 액션(없으면 본문 오른쪽 끝) 앞에서 멈추는 x 좌표 — 틀 위치에 넘기는 액션 자리(readActionsRoom)와 같은 값으로 셈한다. */
export const readChipRightStop = (header: HTMLElement, actions: HTMLElement | null) =>
  header.getBoundingClientRect().right - PAGE_GUTTER - readActionsRoom(header, actions) - ACTIONS_GAP

export interface HeaderDensityState {
  folded: boolean
  circle: boolean
  /**
   * 떠 있는 상단 가운데 틀(검색·「?」, 비서가 있으면 AI 동그라미)을 숨기고 같은 단추를 헤더 오른쪽 액션 앞에 그린다(WP-1611).
   * 앞 단계를 다 써도 제목 자리가 160px 보다 좁을 때만 켠다 — 틀이 min() 항에 밀려 좌측 그룹(이슈 키·제목)을 덮지 않게.
   */
  docked: boolean
}

/** 제목 최소 공간(px) — 이보다 좁으면 다음 단계로 줄인다(WP-1415). */
const MIN_TITLE_SPACE = 160

/**
 * 헤더에서 다시 가운데로 돌아가는 이력 여유(px, WP-1611).
 * 숨긴 틀은 돌아갔을 때의 자리에 그대로 있어(헤더 단추는 [data-ai-actions] 밖이라 --ai-actions-width 에 들지 않는다)
 * 측정한 제목 자리가 곧 「돌아가면 남을 자리」다 — 기하 변위가 없어 여유는 순수한 깜빡임 방지용이다.
 * 40px = 상단 단추 하나(32px) + 단추 간격(8px): 스크롤바 등장(약 15px)·소수점 반올림·패널 손잡이 한 걸음(20px) 정도의 흔들림으로는
 * 헤더 ↔ 가운데를 오가지 않고, 단추 한 개 자리가 더 생겨야 돌아간다.
 * 제목 앞 요소가 있으면 여유가 그 몫만큼 줄고, 40px 이상이면 없다(WP-3539) — 푼 자리가 그대로 재지므로 되풀이하지는 않는다.
 */
const UNDOCK_MARGIN = 40

/**
 * 제목 앞 요소 때문에 제목 자리에서 빼야 하는 폭(px, WP-3539). lead 는 그룹 왼쪽 끝 ~ 제목 왼쪽 끝, titleWidth 는 글자의 원래 폭.
 * 앞 요소와 짧은 제목이 160px 안에 함께 들어가면 0 이라 문턱은 그대로고, 넘으면 넘는 만큼만 문턱을 올린다.
 * 긴 제목은 제목 자리 160px 까지만 보장한다.
 */
export function titleLeadDeficit({ lead, titleWidth }: { lead: number; titleWidth: number }): number {
  return Math.max(0, lead + Math.min(titleWidth, MIN_TITLE_SPACE) - MIN_TITLE_SPACE)
}

/** 칩(140px)과 동그라미(32px)의 폭 차이(px) — 동그라미를 풀 때 틀의 왼쪽 끝이 가장 많이 옮겨 가는 폭이다. */
const CHIP_WIDTH_DIFF = 108

/**
 * 동그라미를 칩으로 풀면 틀의 왼쪽 끝이 실제로 옮겨 가는 폭(px, WP-3539). circleRight 는 지금 동그라미의 오른쪽 끝,
 * rightStop 은 틀의 오른쪽 끝이 액션 앞에서 멈추는 자리다. 틀은 가운데를 기준으로 양쪽으로 넓어지므로 절반(54px)만 옮기고,
 * 오른쪽이 정지선에 걸리면 걸린 만큼 더 밀린다(최대 폭 차이 전부).
 */
export function chipExpandDisplacement({ circleRight, rightStop }: { circleRight: number; rightStop: number }): number {
  return Math.min(CHIP_WIDTH_DIFF, Math.max(CHIP_WIDTH_DIFF / 2, circleRight + CHIP_WIDTH_DIFF - rightStop))
}

/** 제목 최소 공간 160px, 칩 폭 차이 108px를 복귀 여유로 사용한다. 헤더 넣기는 160 + 40px 를 넘어야 푼다. */
export function nextHeaderDensityState({ titleSpace, leadDeficit = 0, hasAuxiliaryActions, hasAiChip = true, hasDockSlot = false, current, foldDisplacement, circleDisplacement = CHIP_WIDTH_DIFF }: {
  /** 앞 요소 몫(leadDeficit)을 뺀 제목 자리. */
  titleSpace: number
  /** titleSpace 에서 뺀 앞 요소 몫(titleLeadDeficit) — 동그라미(268px)·헤더 넣기(200px)를 푸는 문턱은 빼기 전 자리로 본다(WP-3539). */
  leadDeficit?: number
  hasAuxiliaryActions: boolean
  hasAiChip?: boolean
  /** 헤더에 단추를 넣을 자리([data-ai-header-dock])가 있는지 — 없으면(헤더 없는 화면) 마지막 단계를 쓰지 않는다. */
  hasDockSlot?: boolean
  current: HeaderDensityState
  foldDisplacement: number
  /** 동그라미를 풀면 틀이 옮겨 가는 폭(chipExpandDisplacement) — 모르면 가장 큰 값. */
  circleDisplacement?: number
}): HeaderDensityState {
  // ③ 헤더 안에 있는 동안은 앞 단계를 그대로 둔다 — 숨긴 틀의 폭(동그라미)이 바뀌면 측정 기준이 흔들린다.
  // 충분히 넓어지면 헤더 넣기만 풀고, 동그라미·접기는 다음 측정부터 기존 규칙으로 차례로 풀린다.
  if (current.docked) {
    // 200px 문턱도 앞 요소 몫을 빼기 전 자리로 본다 — 빼고 보면 패널을 닫아도 헤더에 남는다. 다만 푼 자리가 160px 아래면 곧 다시 들어가므로 기다린다(WP-3539).
    const canUndock = titleSpace + leadDeficit > MIN_TITLE_SPACE + UNDOCK_MARGIN && titleSpace >= MIN_TITLE_SPACE
    if (!hasDockSlot || canUndock) return { ...current, docked: false }
    // 넣은 뒤에 보조 액션이 새로 나타나면(펼친 채) 그것만은 접는다 — 그대로 두면 좌측 그룹이 0 폭까지 밀린다(WP-1611 리뷰).
    // 헤더 넣기·동그라미는 유지한다(접기는 숨긴 틀의 폭을 바꾸지 않아 측정 기준이 흔들리지 않는다).
    if (hasAuxiliaryActions && !current.folded && titleSpace < MIN_TITLE_SPACE) return { ...current, folded: true }
    return current
  }
  if (hasAuxiliaryActions && !current.folded && titleSpace < MIN_TITLE_SPACE) return { folded: true, circle: false, docked: false }
  // 앞 단계(있는 것만)를 이미 다 쓴 상태에서도 좁으면 헤더로 넣는다. 한 측정에 한 단계씩만 나아간다.
  const exhausted = (!hasAuxiliaryActions || current.folded) && (!hasAiChip || current.circle)
  if (hasDockSlot && exhausted && titleSpace < MIN_TITLE_SPACE) return { ...current, docked: true }
  // 동그라미부터 풀어 원래 칩 폭으로 측정한 뒤 보조 단추를 펼친다.
  // 푸는 문턱에 앞 요소 몫까지 얹으면 패널을 닫아도 동그라미로 남으므로 빼기 전 자리로 보되, 푼 뒤의 자리가 다시 160px 아래로
  // 내려가면 풀었다 줄이기를 되풀이하므로 그때는 그대로 둔다(WP-3539). 앞 요소가 없으면 뒤 조건은 앞 조건에 든다.
  const canExpand = titleSpace + leadDeficit > MIN_TITLE_SPACE + CHIP_WIDTH_DIFF && titleSpace - circleDisplacement > MIN_TITLE_SPACE
  const circle = hasAiChip && (titleSpace < MIN_TITLE_SPACE || (current.circle && !canExpand))
  const folded = hasAuxiliaryActions && current.folded
    && ((hasAiChip && current.circle) || titleSpace <= MIN_TITLE_SPACE + foldDisplacement)
  return { folded, circle, docked: false }
}
