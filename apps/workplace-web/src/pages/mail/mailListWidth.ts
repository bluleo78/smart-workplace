// 메일 목록(목록↔상세 경계) 폭 — 범위·기본값과 저장값 읽기/쓰기(WP-2268).
// 받은편지함·임시보관함·예약함 세 화면이 한 키를 공유한다. 순수 로직만 둔다(sidebarWidth.ts 와 같은 구성).
import { readStored, writeStored } from '@/lib/storageWithFallback'

/**
 * 기본 폭 — 기존 목록 칸의 최대 폭(lg:max-w-md = 448px)이자 끌기·더블클릭 되돌리기의 기준 값.
 * 예전 배치는 `flex-1 lg:max-w-md`(= min(448px, 메일 영역의 50%))였다. 저장값이 없는 동안은 그 클래스를 그대로 써
 * 좁은 창에서도 예전과 같게 두고, 폭을 조절해 저장한 뒤에만 고정 폭을 쓴다(MailListFrame).
 */
export const MAIL_LIST_DEFAULT_WIDTH = 448
/**
 * 명목 최소 폭 — 기존 CSS 하한(lg:min-w-80 = 320px)과 같다.
 * 좁은 메일 영역에서는 60% 상한이 이겨 실제 하한이 더 작아진다(CSS `min(20rem,60%)`, JS `min(320, limit)`).
 */
export const MAIL_LIST_MIN_WIDTH = 320
/** 목록 틀의 부모(메일 영역) 폭 중 목록이 차지할 수 있는 비율 — 상세 자리를 남긴다(CSS lg:max-w-[60%] 와 같은 값). */
export const MAIL_LIST_MAX_RATIO = 0.6
/** 세 메일 화면이 함께 쓰는 저장 키. */
export const MAIL_LIST_WIDTH_KEY = 'mail-list-width'

/**
 * 부모 폭(container)에서 목록이 쓸 수 있는 상한 — 비율 상한 그대로다(최소 폭으로 끌어올리지 않는다).
 * 좁은 메일 영역에서는 60% 가 최소 폭(320)보다 작을 수 있고, 그때는 상한이 하한보다 먼저 걸려 상세 자리를 지킨다(CSS 도 같다).
 */
export function mailListMaxFor(container: number): number {
  return Math.floor(container * MAIL_LIST_MAX_RATIO)
}

/**
 * 저장된 폭이 있으면 그 값(반올림), 없거나 숫자가 아니거나 읽을 수 없으면 null — 「조절한 적 없음」 판정용.
 * 저장소 접근 실패·메모리 대체는 readStored 가 처리한다. 파서는 이것 하나만 둔다.
 */
export function readSavedMailListWidth(): number | null {
  const raw = readStored(MAIL_LIST_WIDTH_KEY)
  if (raw === null) return null
  // 빈 문자열·공백은 Number() 가 0 이므로 0 이하와 함께 「저장값 없음」으로 본다.
  // 상·하한은 두지 않는다 — 좁은 영역에서 고른 320 미만 값도 그대로 읽어 쓰기와 어긋나지 않게 한다.
  // 화면에 보이는 하한·상한은 틀의 CSS(min(20rem,60%) / 60%)가 적용한다.
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

/** 폭을 저장한다(기본 폭과 같아도 저장 — 「조절했다」는 표시). 저장소가 막히면 readStored/writeStored 가 이 탭에서만 기억한다. */
export function writeMailListWidth(width: number): void {
  writeStored(MAIL_LIST_WIDTH_KEY, String(width))
}

/** 저장 폭을 지워 「손대지 않음」(예전 flex 배치) 상태로 돌린다 — 더블클릭 되돌리기에서만 쓴다. */
export function clearMailListWidth(): void {
  writeStored(MAIL_LIST_WIDTH_KEY, null)
}
