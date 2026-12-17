import { type ComponentProps, useMemo, useState } from 'react'

import { buildSandboxDoc, newScriptNonce } from '../lib/sandboxedHtml'

/**
 * 신뢰할 수 없는 HTML(메일 원문·업로드 파일·LLM 생성물)을 렌더하는 공용 격리 iframe(WP-275).
 *
 * - sandbox 고정: 스크립트·폼·same-origin 을 차단한다(#486 XSS 패턴). 호출부가 바꿀 수 없다.
 *   팝업(allow-popups)과 다운로드(allow-downloads, WP-2605 — 본문의 파일 링크가 받아지게)만 허용하고
 *   새 창은 sandbox 를 벗어나게 한다(allow-popups-to-escape-sandbox) —
 *   srcDoc 의 `<base target="_blank">` 와 함께 링크를 새 탭에서 연다(WP-427). 빈 sandbox 는 iframe 자체 이동을
 *   막지 못해, 링크가 iframe 안에서 열리고 SharePoint 등 프레임 표시를 거부하는 사이트는 '연결할 수 없음'이 됐다.
 *   새 탭은 opener 없이 열린다(target=_blank 는 표준상 noopener 를 함축 — 링크를 연 사이트가 본문 프레임을 조작하지 못한다).
 * - srcDoc 에 링크 대상 `<base>` 와 슬림 스크롤바 스타일을 주입한다 — srcDoc 문서는 앱 CSS 를 상속하지 않아
 *   그대로 두면 OS 기본 두꺼운 스크롤바가 보인다(WP-274 에서 드라이브만 고쳤던 것을 한 곳으로 모음).
 * - 문서 안 이동 링크(`href="#…"` — 목차)는 새 탭이 아니라 이 프레임 안에서 그 위치로 간다(WP-1271) —
 *   스크립트 꺼짐이면 링크를 `about:srcdoc#…` 로 바꾸고, 켜짐이면 클릭 처리기를 주입한다(buildSandboxDoc).
 * 주입은 html 이 바뀔 때만 한다 — 수 MB 문서를 렌더마다(폴링·호버 등) 다시 잇지 않게.
 * - 내용이 바뀌면 iframe 을 새로 만든다(key) — 같은 iframe 의 srcDoc 을 바꾸면 iframe 안 이동이 되어 상위 창
 *   뒤로가기 기록에 칸이 쌓인다. 그러면 ‹(history.go)·스와이프가 그 칸만 되돌려 화면이 그대로 남는다.
 *   iOS PWA 는 앱 전환 때 테마를 잠깐 뒤집어 다크 변환 메일 본문이 두 번 다시 그려지고, 인라인 이미지 치환도
 *   본문을 한 번 더 바꾼다. 새 iframe 의 첫 로드는 기록에 남지 않는다.
 */
export function SandboxedHtmlFrame({
  html,
  allowScripts = false,
  ownScript,
  pageScripts = true,
  scrollingDocument = false,
  baseFontPx,
  zoom,
  ...props
}: {
  html: string
  title: string
  /**
   * 스크립트 허용(WP-1242 노트 HTML 블록, WP-1260 미리보기에서 사용자가 「스크립트 실행」을 누른 뒤) — 기본 false 는 스크립트 차단(메일·업로드 미리보기). 호출부가 sandbox 문자열을
   * 직접 고르지 못하고 이 플래그 하나만 준다. 켜도 allow-same-origin 은 주지 않는다 — 문서가 불투명 출처(origin "null")라
   * 스크립트가 앱 쿠키·localStorage·부모 DOM 에 닿지 못한다(둘을 함께 주면 스크립트가 sandbox 속성을 지워 격리를 풀 수 있다).
   * 다운로드(차트 「이미지로 저장」)·팝업(링크 — 브라우저가 사용자 동작 없는 팝업은 막는다)은 허용한다. 대화상자(allow-modals)는 주지 않는다 —
   * alert·confirm·prompt 를 되풀이하는 스크립트가 앱 탭을 잠그지 못하게(WP-1242 결정). 막힌 alert 는 아무 일 없이 지나간다.
   */
  allowScripts?: boolean
  /** 문서 뒤에 붙일 우리 스크립트(높이 보고·고르기·글자 고치기 — 신뢰하는 문자열). 스크립트가 꺼져 있으면 붙이지 않는다. */
  ownScript?: string
  /**
   * false 면 「우리 스크립트만」(WP-1290 × WP-1309) — 노트 스크립트가 멈춘 채 편집 도구(ownScript)를 돌릴 때. allow-scripts 로 띄우되
   * CSP nonce 로 문서 자신의 스크립트·인라인 이벤트·javascript: 주소·하위 프레임을 막는다(buildSandboxDoc). allowScripts 일 때만 뜻이 있다.
   */
  pageScripts?: boolean
  /**
   * 고정 높이로 문서가 iframe 안에서 스스로 스크롤하는 표면이면 true(WP-1749) — body 가 스크롤을 맡게 해 스크롤바 칸이 iframe 요소의
   * 흰 배경이 아니라 문서 배경 위에 그려진다(SCROLLING_DOCUMENT_STYLE). 높이를 문서에 맞춰 재는 iframe(노트 HTML 블록·메일 서명)은
   * 켜지 않는다 — 잰 높이가 iframe 높이에 묶여 줄지 않는다. 메일 본문은 투명 iframe + 다크 변환이라 흰 띠가 없어 켜지 않는다.
   */
  scrollingDocument?: boolean
  /**
   * 문서 기본 글자 크기(px, WP-2269) — 메일 본문만 준다(개인 설정 「화면」 본문 글자 크기). iframe 은 앱 CSS 변수를 못 읽어 값을 문서에 넣는다.
   * 명시도 0 이라 문서가 정한 크기가 이긴다. 없으면(인용 원문·서명·노트 HTML 블록·미리보기) 넣지 않는다.
   */
  baseFontPx?: number
  /** 문서 확대 비율(%, WP-2276) — 메일 본문만 준다. 없거나 100 이면 넣지 않는다(srcDoc 불변). */
  zoom?: number
} & Omit<ComponentProps<'iframe'>, 'srcDoc' | 'sandbox' | 'src'>) {
  const ownOnly = allowScripts && !pageScripts
  // nonce 는 문서를 만들 때마다 새로 — 같은 문서를 다시 그릴 때(렌더)는 그대로다.
  const doc = useMemo(
    () =>
      buildSandboxDoc(html, allowScripts, { script: ownScript, nonce: ownOnly ? newScriptNonce() : undefined }, scrollingDocument, baseFontPx, zoom),
    [html, allowScripts, ownScript, ownOnly, scrollingDocument, baseFontPx, zoom],
  )
  // 문서가 바뀔 때마다 올리는 세대 번호 — iframe key. 수 MB 문서 자체를 key 로 쓰지 않으려고 렌더 중에 번호만 갱신한다.
  const [frame, setFrame] = useState({ doc, generation: 0 })
  if (frame.doc !== doc) setFrame({ doc, generation: frame.generation + 1 })
  // 공용 구현부 — srcDoc iframe 직접 사용 금지 규칙(eslint.config.js)의 유일한 예외.
  // key 에 스크립트 허용 여부도 넣는다(WP-1260) — 이미 그려진 iframe 의 sandbox 속성을 바꿔도 다음 이동 전까지 반영되지 않아,
  // 미리보기의 「스크립트 실행」이 새 iframe 으로 다시 그려야 스크립트가 돈다.
  // eslint-disable-next-line no-restricted-syntax
  return <iframe key={`${frame.generation}-${allowScripts}-${ownOnly}`} {...props} sandbox={allowScripts ? SCRIPT_SANDBOX : INERT_SANDBOX} srcDoc={doc} />
}

/** 기본 격리 — 스크립트·폼·same-origin 차단, 링크 팝업과 다운로드만(WP-427, WP-2605).
 * allow-downloads: Chrome 은 sandbox 프레임이 시작한 다운로드를 막는다 — 메일 본문의 대용량 첨부 링크(파일 공유 링크 등)가
 * 눌러도 받아지지 않았다. 다운로드만 열고 스크립트·폼·same-origin 은 계속 막는다.
 * 대가로 열리는 클릭 없는 자동 다운로드(본문 안 iframe·object·embed 의 src 가 첨부 파일)는 srcDoc 맨 앞 CSP
 * (buildSandboxDoc 의 NO_SUBFRAME_CSP — frame-src·object-src·child-src 'none')가 막는다. img·CSS·prefetch·meta refresh 는 자동 다운로드가 없다. */
const INERT_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox allow-downloads'

/** 스크립트 허용 격리(WP-1242) — allow-same-origin(있으면 스크립트가 앱 출처로 돈다)·allow-modals(대화상자로 탭 잠금)는 없다.
 * allow-popups-to-escape-sandbox 도 없다(WP-1290) — 스크립트가 연 새 창도 같은 격리를 물려받아, 블록 밖에서 격리 없이 도는 가짜 화면을 띄우지 못한다.
 * 대가로 블록 안 링크로 연 새 창도 격리된다(로그인이 필요한 사이트가 그 창에서 깨질 수 있음 — 이슈에서 알고 정함). */
const SCRIPT_SANDBOX = 'allow-scripts allow-popups allow-downloads'
