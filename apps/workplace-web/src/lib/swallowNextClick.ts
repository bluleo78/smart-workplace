/** 터치·펜 누름 뒤 click 을 기다리는 시간(ms) — 탭의 click 은 pointerup 보다 한 작업 이상 늦게 온다. */
const TOUCH_CLICK_WAIT_MS = 500;

/** 누름과 함께 쥐는 수정 키 — 이 keydown 으로는 풀지 않는다. */
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta']);

/** 아직 풀리지 않은 앞 호출의 해제 함수 — 겹쳐 부르면 앞 것을 먼저 풀어 리스너가 한 벌만 남게 한다. */
let releasePending: (() => void) | null = null;

/**
 * 다음 click(또는 contextmenu·auxclick) 한 번을 문서 캡처 단계에서 삼킨다(WP-2072).
 *
 * 왜: 정렬 메뉴처럼 성능 때문에 modal={false} 로 둔 Radix 메뉴는 바깥을 눌러 닫을 때 그 클릭이 아래 요소(이슈 행·체크박스)까지 간다.
 * modal 메뉴였을 때처럼 「바깥 클릭은 닫기만」 하도록, 바깥 pointerdown 에서 이 함수를 불러 이어지는 click 을 막는다.
 * 끌기처럼 click 이 오지 않으면 이 누름의 pointerup 직후(같은 작업의 click 이 지나간 뒤 setTimeout 0, 주 단추가 아니거나 터치·펜이면 500ms 뒤)나
 * pointercancel(스크롤 등으로 브라우저가 누름을 취소 — click 이 오지 않는다)·다음 pointerdown·keydown(수정 키·반복 제외)에서
 * 스스로 풀려, 나중의 클릭(키보드 Enter·Space 가 만드는 click 포함)을 잘못 삼키지 않는다.
 * 우클릭(contextmenu — 행의 우클릭 메뉴)·가운데 클릭(auxclick — 링크 새 탭 열기)도 같은 누름이 만드는 것이라 함께 삼킨다(리뷰 지적 2회차).
 * 지금 처리 중인 pointerdown 의 캡처 단계는 이미 지났으므로 새로 단 pointerdown 리스너는 다음 누름에서만 불린다.
 */
export function swallowNextClick(): void {
  releasePending?.();
  // 리스너를 한 신호로 묶어 단다 — 풀 때 abort 한 번으로 모두 떼어, 더한 리스너를 빠뜨려 남기지 않게.
  const ac = new AbortController();
  const opts = { capture: true, signal: ac.signal };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    ac.abort();
    clearTimeout(timer);
    if (releasePending === release) releasePending = null;
  };
  const block = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  // 주 단추의 click 은 그 누름의 마지막 이벤트라 삼키고 바로 푼다.
  // 누름이 만들지 않은 click(detail 0 — element.click()·키보드 Enter·Space)은 삼키지 않고 지나가게 한 뒤 푼다(WP-2072 리뷰 후속):
  // 스크롤바를 누르면 pointerup·click·pointercancel 이 오지 않아 삼키기가 남는데, 그 뒤의 프로그램 click 을 삼키지 않게.
  // 시간 상한으로 풀면 1초 넘게 쥐었다 뗀 클릭이 아래 행까지 가므로 시간이 아니라 click 의 출처로 가른다.
  document.addEventListener(
    'click',
    (e) => {
      if (e.detail !== 0) block(e);
      release();
    },
    opts,
  );
  // 우클릭·가운데 클릭은 한 누름이 auxclick·contextmenu 를 함께 만들고 순서도 운영체제마다 달라(리눅스·맥의 contextmenu 는 누를 때,
  // 윈도는 뗀 뒤 auxclick 다음에 온다) 먼저 온 것에서 풀면 뒤의 것이 샌다 — 삼키기만 하고 풀기는 pointerup 뒤 기다림·다음 누름에 맡긴다.
  document.addEventListener('contextmenu', block, opts);
  document.addEventListener('auxclick', block, opts);
  // 마우스의 click 은 pointerup 과 같은 작업 안에서 이어 오므로, 다음 작업으로 미뤄 풀면 그 click 은 삼키고 그 뒤 것은 지나간다.
  // 터치·펜은 브라우저가 탭 제스처로 click 을 따로 보내(Chrome 은 touchend 뒤, iOS 는 더 늦게) setTimeout 0 보다 늦을 수 있어 넉넉히 기다린다.
  // 주 단추가 아닌 마우스 누름도 같다 — 윈도는 우클릭의 contextmenu 를 mouseup 뒤 따로 보낸다.
  document.addEventListener(
    'pointerup',
    (e) => {
      timer = setTimeout(release, e.pointerType === 'mouse' && e.button === 0 ? 0 : TOUCH_CLICK_WAIT_MS);
    },
    opts,
  );
  document.addEventListener('pointercancel', release, opts);
  document.addEventListener('pointerdown', release, opts);
  // 수정 키(Ctrl·Shift 등)와 자동 반복은 누름과 함께 쥐고 있는 것이라 풀지 않는다 — 윈도는 쥔 Ctrl 의 keydown 을 반복해 보내
  // 누른 채 들어온 그 반복에 풀리면 Ctrl·Shift+클릭이 아래 행까지 간다(자체 리뷰).
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.repeat || MODIFIER_KEYS.has(e.key)) return;
      release();
    },
    opts,
  );
  // 누른 채 창이 포커스를 잃으면 pointerup 이 오지 않을 수 있다 — 막는 리스너가 남아 나중 click 을 삼키지 않게 푼다.
  window.addEventListener('blur', release, { signal: ac.signal });
  releasePending = release;
}
