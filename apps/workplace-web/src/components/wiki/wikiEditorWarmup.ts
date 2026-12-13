import { Editor, Extension } from '@tiptap/core'
import * as Y from 'yjs'

import { NOTE_BODY_CLASS } from '../../lib/bodyFontSize'
import { wikiEditorExtensions } from './wikiEditorExtensions'
import { isEditorWarm, markEditorWarm } from './wikiEditorWarmState'

/**
 * 덥히기 에디터에서 뺄 확장 — 접속자 상태(awareness)·문서 리스너·스크롤 고정·링크 칩 조회처럼 화면·전역 상태에 닿는 것들(WP-2790 리뷰).
 * 코드는 이미 모듈로 불러와 있어(첫 실행 비용은 TipTap·ProseMirror·스키마가 대부분) 뺀다고 덥히는 효과가 크게 줄지 않는다.
 */
const WARM_SKIP_EXTENSIONS = new Set(['wikiPresenceCursors', 'wikiAiMarkers', 'wikiAppLinkChips', 'wikiRemoteScrollAnchor', 'wikiCatchUpHighlight', 'imeCommitFlush'])

/**
 * 노트 에디터 코드 미리 덥히기(WP-2790) — 노트를 처음 열 때 TipTap·ProseMirror·노트 확장 코드가 처음 실행되며(지연 컴파일·인라인 캐시 비어 있음)
 * 같은 일을 2번째 열기보다 몇 배 오래 한다. 노트 화면에 들어온 뒤 한가할 때 화면 밖에서 에디터를 한 번 만들었다 버려 그 비용을 클릭 밖으로 옮긴다.
 * 동기화 문서는 빈 Y.Doc(서버 연결 없음), 화면 상태를 쥔 확장(멘션·슬래시·표 단축키)은 빈 확장으로 대신한다.
 */
export function warmWikiEditor(): void {
  if (isEditorWarm()) return
  markEditorWarm()
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.inert = true
  // 실제 본문과 같은 클래스 — 노트 본문 CSS(wiki-editor.css)·글꼴의 첫 스타일 계산·배치도 여기서 한 번 치른다.
  host.className = NOTE_BODY_CLASS
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:720px;visibility:hidden;pointer-events:none'
  document.body.appendChild(host)
  const doc = new Y.Doc()
  const stub = (name: string) => Extension.create({ name })
  let editor: Editor | null = null
  try {
    editor = new Editor({
      element: host,
      extensions: wikiEditorExtensions({ doc, awareness: null, mention: stub('warmMention'), slash: stub('warmSlash'), tableShortcuts: stub('warmTable') })
        .filter((e) => !WARM_SKIP_EXTENSIONS.has(e.name)),
    })
    // 페이지 스타일 노드까지 넣어 덥힌다(WP-2790 리뷰) — WikiHtmlScope 가 head 에 범위 <style> 을 넣었다 빼는 경로,
    // 페이지 스타일 칩 NodeView 도 화면 없이 한 번 그려진다. 노트에 페이지 스타일이 있을 때 첫 열기 비용이 클릭 밖으로 옮겨진다.
    editor.commands.setContent(
      '<style data-wp-style>.warm-note{color:#123456}</style><h1>a</h1><h2>b</h2><p>c <strong>d</strong> <em>e</em></p><ul><li><p>f</p></li></ul><ol><li><p>g</p></li></ol>',
    )
    // 배치를 한 번 강제해 첫 스타일 계산·글자 배치를 클릭 밖에서 치른다.
    void host.offsetHeight
  } catch {
    // 덥히기는 최적화일 뿐 — 실패해도 노트 열기에는 영향이 없다.
  } finally {
    // 중간에 실패해도 만든 에디터(뷰·리스너)는 반드시 버린다.
    editor?.destroy()
    doc.destroy()
    host.remove()
  }
}
