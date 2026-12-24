import { watchFrameMessages } from '@/lib/frameMessages'

/**
 * 노트 HTML 블록(WP-1242) iframe 높이 맞추기 — 화면 없이 판정되는 순수 부분(문서 만들기·메시지 해석·높이 범위).
 *
 * 왜 iframe 이 높이를 알려 주는가: 격리 iframe 은 불투명 출처(sandbox 에 allow-same-origin 없음)라 부모가 contentDocument 를
 * 읽을 수 없다. 그래서 문서 끝에 작은 스크립트를 붙여, 안 문서가 자기 높이를 재 postMessage 로 부모에 보낸다.
 * 부모는 출처(origin 은 "null")가 아니라 보낸 창(event.source)이 그 iframe 의 contentWindow 인지로 가린다 — 다른 블록·다른 창이
 * 보낸 같은 꼴의 메시지는 받지 않는다. 받은 값은 범위로 자른다(안 스크립트가 아주 큰 값을 보내도 화면이 늘어나지 않게).
 */

/** 높이 메시지 종류 — 안 문서 스크립트와 부모가 같은 이름을 쓴다. */
export const HTML_EMBED_HEIGHT_MESSAGE = 'wp-html-embed-height'

/** 높이 보고가 오기 전 기본 높이(px). */
export const HTML_EMBED_DEFAULT_HEIGHT = 400
/** 높이 하한(px) — 빈 블록·한 줄짜리도 블록으로 보이게. */
export const HTML_EMBED_MIN_HEIGHT = 80
/**
 * 높이 안전 상한(px, WP-2626) — 긴 문서는 이 안에서 끝까지 펼친다(예전엔 1200px 에서 잘려 안쪽 스크롤이 남았다).
 * 문서 높이가 iframe 높이를 따라 커지는 되먹임(100vh 등)은 이 상한이 아니라 안 문서 스크립트(HTML_EMBED_HEIGHT_SCRIPT)가 멈춘다 — 이 값은 어떤 보고가 와도
 * 화면이 터무니없이 늘지 않게 하는 마지막 안전장치다.
 */
export const HTML_EMBED_MAX_HEIGHT = 20000
/** 부모 → iframe 높이 다시 보내기 요청 — 늦게 등록한 부모가 앞서 놓친 보고를 다시 받는다. */
export const HTML_EMBED_HEIGHT_REQUEST = 'wp-html-embed-height-request'

/**
 * 안 문서에 붙이는 높이 보고 스크립트.
 * - 잴 값: <html> 상자 높이(body 여백 포함, iframe 높이와 무관해 줄어들 수도 있다)와 body 의 스크롤 높이(넘친 자식) 중 큰 값.
 *   documentElement.scrollHeight 는 iframe 높이보다 작아지지 않아 한 번 커진 뒤 줄지 않으므로 쓰지 않는다.
 * - 언제: 처음, load(이미지·CDN 스크립트가 다 온 뒤), 그리고 ResizeObserver 가 html·body 크기 변화를 볼 때마다 — 프레임당 한 번으로 묶고
 *   값이 바뀔 때만 보낸다.
 * - 다시 보내기: 부모가 HTML_EMBED_HEIGHT_REQUEST 를 보내면 이미 보고한 마지막 값(last)을 그대로 다시 보낸다(부모가 늦게 등록해 첫 보고를 놓친 경우).
 *   아직 보고한 적이 없으면 재서 보낸다. 새로 재지도, 판정 상태(pr·sk·tried)·last 를 지우지도 않는다 — 요청마다 시험 기회를 또 주거나,
 *   멈춘 뒤 건너뛴 높이를 「뷰포트 변화 없는 성장」으로 한 칸 더 내보내면(새로 잼) 느린 곳에서 되먹임이 요청 때마다 한 번씩 더 자란다.
 *   iframe 이 새로 로드되면 스크립트가 새로 시작해 상태도 처음이다.
 * - resize: 부모가 iframe 을 키워도 뷰포트와 무관한 문서는 크기가 안 바뀌어 ResizeObserver 가 안 울린다 — 그러면 lastVh 가 갱신되지 않아 이어지는 정상 단계 성장
 *   (이미지·details)이 뷰포트 변화와 겹친 것으로 읽힌다. 그래서 window resize 마다 다음 프레임에 다시 잰다(schedule — 뷰포트를 따르는 문서는 응답 단계로 판정하고, 정적 문서는 h===last 로 lastVh 만 갱신).
 * - 되먹임 판정 — 비례 응답 판정(WP-2653): 문서 높이가 iframe 높이(뷰포트, window.innerHeight)를 따라 커지는 문서
 *   (100vh·min-height:100vh + 여백, 200vh 등)는 보고 → 부모가 iframe 을 키움 → 뷰포트가 바뀜 → 더 큰 높이로 다시 잼… 으로 끝없이 커진다.
 *   되먹임 문서의 높이는 h = g·vh + c 꼴이라, 직전 측정 뒤 뷰포트가 바뀌었는데 문서가 커진 측정(응답 단계, vhChanged&&grew)마다 성장 폭 dh=h-last 와
 *   뷰포트 변화 폭 dv=vh-lastVh 의 비 dh/dv 가 g 로 같다. 직전 응답 단계의 비 pr 로 예상한 성장 pr·dv 와 실제 dh 의 차가 허용(max(3px, dh 의 2%)) 안이면 되먹임으로 보고
 *   그 보고를 건너뛴다(last 는 그대로라 iframe 은 마지막 보고 높이에 머문다). 이미지가 차례로 로드되는 서명·늦게 자라는 차트 같은 진짜 성장은 대부분 부모의 리사이즈와
 *   겹쳐도 그 비가 매번 달라(성장 폭이 뷰포트 변화 폭을 따르지 않는다) 전부 보고된다. 일정한 속도로 자라는 성장(선형 전환·프레임마다 한 줄 추가)은 비가 늘 같아 건너뜀에 걸릴 수 있지만,
 *   뷰포트 변화 없는 성장이 시험 기회를 되살려(아래) 마지막 칸은 시험 보고로 나간다.
 *   건너뛰기는 비가 0.98 이상(g 가 1 이상 — 뷰포트와 같거나 더 빠르게 커지는 발산 쪽)일 때만 한다. g 가 1 미만인 문서(min-height:60vh 히어로 + 1000px 내용: h=0.6·vh+1000)는 막지 않아도
 *   c/(1-g) 로 스스로 수렴해 끝없이 커지지 않는다 — 그것까지 같은 비로 건너뛰면 몇 칸에서 멈춰 아래가 잘린다. 비 pr 은 건너뛸 때도 계속 갱신한다(허용오차 안에서 서서히 변하는 비를 따라간다).
 *   처음 응답 단계는 비교할 pr 가 없어(null) 무조건 보고하고 비만 기록한다. 뷰포트가 바뀌지 않은 성장(이미지·차트가 늦게 그려짐)은 되먹임이 아니므로 그대로 보고하고
 *   pr 를 지우며 시험 기회도 되살린다(연쇄가 끊겼다). 문서 자신이 원인을 아는 쪽이라 시간(Date·타이머)은 쓰지 않는다 — 느린 기기에서도 같은 결과.
 *   dv 는 응답 단계에서 0 이 아니고(vhChanged), 문서가 커졌는데 뷰포트가 줄었으면 음수라 비도 음수가 되는데(0.98 미만이라 건너뛰지 않는다) 그대로 pr 에 기록한다.
 * - 건너뛴 높이의 시험 보고: 건너뛸 때는 그 높이(sk)를 기억하고 스스로 한 번 다시 잰다(schedule). 건너뛴 뒤에는 브라우저가 아무 이벤트도 안 보낸다 —
 *   iframe 이 안 바뀌어 window resize 도 없고, 전환이 끝나면 ResizeObserver 도 멈춘다 — 그래서 스스로 예약하지 않으면 시험 보고가 나갈 수 없다.
 *   다시 잰 값이 sk 와 같으면 시험 삼아 보고하고(tried), 다르면(전환 중) 정상 경로로 간다. 건너뛰기에서 예약은 한 번뿐이라(h===sk 분기는 예약하지 않는다) 끝없이 돌지 않는다.
 *   왜 시험하나: 건너뛴 높이가 그 문서의 진짜 최종 높이일 수 있다 — CSS height 전환처럼 매 프레임 같은 폭으로 자라는 문서는 비가 같아 건너뜀에 걸리고,
 *   정확히 같은 비의 우연한 겹침도 마찬가지다. 그 높이가 영영 안 나가면 블록이 한 칸 모자라(잘리거나 안쪽 스크롤) 멈춘다. 시험으로 최종 높이를 내면 되먹임 문서는 한 칸을 더 자라고 멈춘다
 *   (시험 뒤 또 커지면 다시 건너뛰고 더는 시험하지 않는다).
 *   시험 기회는 문서가 줄어든 뒤(h<last)와 뷰포트 변화 없는 성장 뒤에 되살아난다(pr·sk 도 함께 지운다) — 첫 시험을 쓴 뒤의 같은 속도 성장(두 번째 펼침·늦게 자라는 차트)의 마지막 칸이 잘리지 않게 한다.
 *   이미지 등 리소스 load(capture 단계 document load, 안 문서에서 버블링하지 않는다)가 있었던 측정이 건너뜀에 걸리면 시험 기회를 한 번 더 준다(cl) — 뷰포트와 무관한 내용 변화가 있었다는 증거라,
 *   같은 높이 이미지가 차례로 로드되며 매번 부모 리사이즈와 겹쳐 같은 비가 이어져도(140 → 240 → 340 → 440) 마지막 칸이 잘리지 않는다. 되먹임 문서는 load 가 없어 이 기회를 못 받는다(한 칸 뒤 멈춤 그대로).
 *   대가로 min-height:100vh + 늘어나는 내용에서는 내용이 늘 때마다 시험 보고가 한 건씩 더 나간다(쌓이지는 않는다 — 마지막 보고가 내용보다 앞서는 폭은 일정하다).
 * - 알려진 한계: 비가 1 이상이고 커지는 되먹임 — 뷰포트(vh)보다 빠르게 늘어나는 문서(vh 단위 글꼴로 줄바꿈되는 긴 글, 높이가 vh 인 항목이 줄바꿈되는 목록, h = vh²/300 꼴)는
 *   응답 단계마다 비가 달라 비례 판정이 걸러내지 못해 부모의 안전 상한(HTML_EMBED_MAX_HEIGHT, 20000px)까지 갈 수 있다(드묾). 상한에서는 뷰포트가 더 안 바뀌어 멈춘다.
 *   그 밖의 한계: 건너뛰기는 pr ≥ 0.98 인 동안만 하므로, 허용오차 하한(3px)은 그 비가 이어지는 동안(뷰포트를 따라 커지는 문서) 3px 이하의 작은 성장을 되먹임으로 흡수하는 폭이다(최대 3px 모자라고 시험 보고로 대부분 구제된다).
 *   프레임 건너 한 번씩 변화하는 선형 전환처럼 정확히 같은 비가 이어지는 진짜 성장은 한 번의 성장 안에서 건너뜀에 걸리면 시험 보고 한 번으로만 구제되어, 그 안의 마지막 칸 앞이 잘릴 수 있다.
 *   (이 변경과 무관한 기존 한계: min-height:100vh 에 height/all 전환이 걸린 문서는 전환 중 프레임이 뷰포트 변화 없는 성장으로 보고되어 상한까지 자랄 수 있다.)
 * - 대상 출처 '*': 부모 출처를 안 문서가 알 수 없고(불투명 출처), 보내는 것은 높이 숫자뿐이라 숨길 것이 없다.
 * - 문서 끝에 붙인다 — 원문 앞(DOCTYPE 앞)에 두면 quirks 모드가 되고, </html> 뒤 스크립트도 파서가 body 끝으로 옮겨 실행한다.
 */
export const HTML_EMBED_HEIGHT_SCRIPT =
  '<script data-wp-html-embed-height>(function(){' +
  'var last=-1,queued=false,lastVh=null,pr=null,sk=-1,tried=false,cl=false;' +
  `function post(h){parent.postMessage({type:'${HTML_EMBED_HEIGHT_MESSAGE}',height:h},'*')}` +
  'function measure(){var d=document.documentElement,b=document.body;' +
  'return Math.ceil(Math.max(d.getBoundingClientRect().height,b?b.scrollHeight:0))}' +
  'function send(){queued=false;var h=measure(),vh=window.innerHeight,c=cl;cl=false;' +
  'if(h===last){sk=-1;lastVh=vh;return}' +
  'if(h===sk){lastVh=vh;if(!tried){tried=true;last=h;sk=-1;post(h)}return}' +
  'var grew=last>=0&&h>last,vhChanged=lastVh!==null&&vh!==lastVh;' +
  'if(vhChanged&&grew){var dh=h-last,dv=vh-lastVh,ok=pr!==null&&pr>=0.98&&Math.abs(dh-pr*dv)<=Math.max(3,0.02*dh);pr=dh/dv;if(ok){if(c)tried=false;sk=h;lastVh=vh;schedule();return}}' +
  'else if(h<last){tried=false;sk=-1;pr=null}' +
  'else if(grew){pr=null;tried=false;sk=-1}' +
  'lastVh=vh;last=h;sk=-1;post(h)}' +
  'function schedule(){if(queued)return;queued=true;(window.requestAnimationFrame||setTimeout)(send)}' +
  'if(window.ResizeObserver){var ro=new ResizeObserver(schedule);ro.observe(document.documentElement);if(document.body)ro.observe(document.body)}' +
  "window.addEventListener('load',schedule);" +
  "window.addEventListener('resize',schedule);" +
  "if(document.addEventListener)document.addEventListener('load',function(){cl=true;schedule()},true);" +
  `window.addEventListener('message',function(e){var d=e.data;if(e.source===parent&&d&&d.type==='${HTML_EMBED_HEIGHT_REQUEST}'){if(last>=0)post(last);else schedule()}});` +
  'schedule()' +
  '})()</script>'

/** iframe 에 넣을 문서 — 블록 소스 뒤에 높이 보고 스크립트를 붙인다. 소스는 손대지 않는다. */
export function htmlEmbedDocument(source: string): string {
  return source + HTML_EMBED_HEIGHT_SCRIPT
}

/**
 * 높이를 범위 안으로 — 숫자가 아니거나 유한하지 않으면 null(무시).
 * min 은 하한을 바꿀 때 — 메일 작성창 서명 블록(WP-1517)은 두세 줄짜리라 노트 블록 하한(80px)이면 아래가 빈다.
 */
export function clampEmbedHeight(height: unknown, min: number = HTML_EMBED_MIN_HEIGHT): number | null {
  if (typeof height !== 'number' || !Number.isFinite(height)) return null
  return Math.min(HTML_EMBED_MAX_HEIGHT, Math.max(min, Math.ceil(height)))
}

/**
 * 받은 message 이벤트가 이 iframe 의 높이 보고면 잘라낸 높이를, 아니면 null.
 * 보낸 창이 이 iframe 의 contentWindow 일 때만 받는다 — origin 은 불투명 출처라 늘 "null" 이어서 가릴 수 없다.
 */
export function embedHeightFromMessage(
  event: Pick<MessageEvent, 'source' | 'data'>,
  frameWindow: Window | null | undefined,
  min?: number,
): number | null {
  if (!frameWindow || event.source !== frameWindow) return null
  const data = event.data as { type?: unknown; height?: unknown } | null
  if (!data || typeof data !== 'object' || data.type !== HTML_EMBED_HEIGHT_MESSAGE) return null
  return clampEmbedHeight(data.height, min)
}

/**
 * iframe 창의 높이 보고를 받기 시작한다 — 돌려준 함수로 그만 받는다. 창 message 듣기는 모듈에 하나만 둔다(watchFrameMessages).
 * 같은 창인지·모양·범위는 embedHeightFromMessage 로 가려 곧바로 onHeight 로 넘긴다.
 * 높이가 iframe 을 따라 커지는 되먹임(100vh 등)은 여기서 막지 않는다 — 원인을 아는 안 문서 스크립트가 막는다(HTML_EMBED_HEIGHT_SCRIPT).
 * 그래서 시계·타이머가 필요 없다.
 */
export function watchEmbedHeight(frameWindow: Window, onHeight: (height: number) => void, min?: number): () => void {
  return watchFrameMessages(frameWindow, (event) => {
    const height = embedHeightFromMessage(event, frameWindow, min)
    if (height != null) onHeight(height)
  })
}

/** iframe 안 스크립트에 높이를 다시 보내라고 한다 — 부모가 등록하기 전에 보낸 보고를 놓쳤어도 다시 받는다. */
function requestEmbedHeight(frameWindow: Window): void {
  frameWindow.postMessage({ type: HTML_EMBED_HEIGHT_REQUEST }, '*')
}

/** 창이 생길 때까지 프레임마다 보는 최대 횟수(약 1초) — 끝내 안 붙는 iframe 이 끝없이 돌지 않게 하고, 그 뒤 붙는 것은 load 로 잡는다. */
const POLL_FRAMES = 60

export interface WatchEmbedFrameOptions {
  /** 새 높이 — 범위로 자르고 되먹임을 거른 값. */
  onHeight: (height: number) => void
  /** 높이 하한 — 노트 블록 하한과 다르게 쓸 때(메일 서명). */
  min?: number
  /** iframe 창이 생기거나 바뀔 때 함께 등록할 것(고르기·글자 고치기 등) — 돌려준 함수로 그 창을 놓을 때 해제한다. el 은 그 창의 iframe 요소(WP-3488). */
  onWindow?: (frameWindow: Window, el: HTMLIFrameElement) => () => void
}

/**
 * iframe 요소를 지켜보며 그 창의 높이 보고를 받는다(WP-2626) — 요소가 문서에 아직 붙기 전이어도 된다.
 *
 * 왜 요소를 받나: 콜백 ref 가 불리는 시점에 iframe 이 문서 밖이면 contentWindow 가 null 이다(tiptap NodeView 는 React 가 먼저 그리고
 * ProseMirror 가 나중에 문서에 붙이고, 노트를 새로 열 때 편집기 DOM 도 나중에 붙는다). 그때 창이 없다고 등록을 건너뛰면 다시 기회가 없어
 * 블록이 기본 높이(400px)에 머문다. 그래서 창이 생길 때까지 프레임마다 보고, iframe 의 load 때도 창이 바뀌었는지 본다(문서에서 떼었다
 * 다시 붙이면 새 창이 생긴다). 창을 얻으면 등록한 뒤 높이를 다시 보내 달라고 요청한다 — 등록 전에 간 보고를 놓친 경우.
 */
export function watchEmbedFrame(el: HTMLIFrameElement, { onHeight, min, onWindow }: WatchEmbedFrameOptions): () => void {
  let current: Window | null = null
  let release: (() => void) | null = null
  let raf = 0
  let stopped = false
  const sync = () => {
    const next = el.contentWindow
    if (next === current) return
    release?.()
    release = null
    current = next
    if (!next) return
    const unwatch = watchEmbedHeight(next, onHeight, min)
    const detach = onWindow?.(next, el)
    release = () => {
      unwatch()
      detach?.()
    }
    requestEmbedHeight(next)
  }
  // 창이 생길 때까지 프레임마다 본다(POLL_FRAMES 번까지) — 이미 붙은 iframe 이면 첫 sync 에서 끝나고, 그 뒤에 붙는 iframe 은 load 가 맡는다.
  let frames = 0
  const poll = () => {
    sync()
    if (!stopped && !current && ++frames < POLL_FRAMES) raf = requestAnimationFrame(poll)
  }
  el.addEventListener('load', sync)
  poll()
  return () => {
    stopped = true
    cancelAnimationFrame(raf)
    el.removeEventListener('load', sync)
    release?.()
    release = null
    current = null
  }
}
