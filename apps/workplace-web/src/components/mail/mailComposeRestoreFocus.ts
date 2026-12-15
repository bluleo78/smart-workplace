// 작성창 닫힘 뒤 초점 복귀 보조(WP-2871 리뷰 후속 2) — 오버레이(메뉴·팝오버·토스트)에서 연 작성창의 대체 복귀 후보를 기록한다.
// 메뉴 항목·인물 카드 팝오버 단추·토스트 「다시 열기」처럼 클릭 직후 DOM 에서 사라지는 요소를 openCompose 가 트리거로 저장해 두었다가
// 닫힐 때는 이미 연결이 끊겨 있어, 복귀가 사이드바·본문 영역으로 바로 내려간다. 그래서 오버레이 바깥에 마지막으로 초점이 간 요소를
// 모듈에 하나만 기록해 두고, 저장한 트리거가 오버레이 안 요소면 그 요소를 대체 후보로 함께 쓰게 한다(기록은 여기 한 곳뿐).

/** 오버레이 판정 셀렉터 — Radix 메뉴·리스트박스·대화상자·툴팁·팝오버 래퍼와 Sonner 토스트. 이 안에 있는 요소가 트리거면 대체 후보를 함께 저장한다. */
const OVERLAY_SELECTOR =
  '[role="menu"],[role="listbox"],[role="dialog"],[role="tooltip"],[data-radix-popper-content-wrapper],[data-sonner-toaster]';

// 오버레이 바깥 마지막 초점 — 사라지는 트리거의 대체 복귀 후보로 쓴다(모듈 단 한 곳의 기록).
// vitest 는 기본이 파일 단위 격리라 테스트 파일마다 이 모듈이 새로 만들어져 기록이 공유되지는 않지만,
// 공유·비공유 어느 쪽이든 후보를 읽는 쪽의 isConnected 가드가 끊긴 요소를 건너뛰므로 안전하다.
let lastFocusOutsideOverlay: HTMLElement | null = null;

/**
 * 초점이 오버레이 바깥 요소로 갈 때마다 기록을 갱신한다 — 메뉴를 연 단추로 초점이 돌아오면 단추가,
 * 인물 행으로 가면 인물 행이 남아, 오버레이가 사라진 뒤에도 진짜 출발점으로 돌아갈 수 있다.
 * 오버레이 안 초점(메뉴 항목 등)은 기록하지 않는다 — 그것 자체는 곧 사라지기 때문이다.
 */
function handleFocusIn(e: FocusEvent) {
  if (!(e.target instanceof HTMLElement)) return;
  if (e.target.closest(OVERLAY_SELECTOR) != null) return;
  lastFocusOutsideOverlay = e.target;
}

// 앱에 리스너는 한 번만 — SSR 에서 document 가 없으니 문서가 있을 때만 건다.
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', handleFocusIn);
}

/**
 * 닫힘 복귀 대체 후보를 돌려준다 — primary(= openCompose 시점에 캡처한 트리거)가 오버레이 안 요소면
 * 마지막으로 기록된 오버레이 바깥 초점을, 아니면 null(오버레이와 무관한 트리거는 1차 동작을 그대로 쓴다).
 * 기록값이 이미 DOM 에서 사라졌는지는 후보를 읽는 쪽이 isConnected 검사로 본다 — 여기서는 값을 그대로 준다.
 * 단, 기록값이 document.body 면 null 을 돌려준다 — body 는 닫힘 복귀 루프에서 isConnected 와 focus() 를 모두
 * 통과해 ①′ 자리에서 멈추고 ② 사이드바 · ③ 본문 영역에 도달하지 못한다(초점이 본문에 정체되는 원 증상 재발).
 * 1차 캡처(openCompose)가 body 를 null 로 걸러 둔 것과 같은 판정이며, body 차단은 여기 한 곳에서만 한다.
 * primary 가 없으면(null → body 에서 열기) 대체 후보도 쓰지 않는다 — 1차와 같은 경로(사이드바 → 본문 영역)를 지킨다.
 */
export function captureRestoreFallback(primary: HTMLElement | null): HTMLElement | null {
  if (primary == null || primary.closest(OVERLAY_SELECTOR) == null) return null;
  // 기록값이 body 면 대체 후보로 주지 않는다(위 — 본문 정체 재발 방지, 1차 캡처와 같은 판정).
  if (lastFocusOutsideOverlay === document.body) return null;
  return lastFocusOutsideOverlay;
}
