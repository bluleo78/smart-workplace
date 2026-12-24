// 위키 에디터 @ 통합 멘션용 TipTap 확장. RichInput 의 mention suggestion 을 미러하되,
// 후보가 비동기(TanStack Query)라 @tiptap/suggestion 을 raw Extension 으로 감싸고
// 결과/게이트/쿼리브리지를 전부 ref 로 주입한다(스테일 클로저 회피, slash 확장과 동일 패턴).
//
// 비동기 브리지: suggestion 의 char/query 변화는 ctx.onQueryChange(query) 로 컴포넌트에 알리고,
// 컴포넌트가 검색 상태가 바뀔 때마다 WikiMentionResult 한 묶음을 ctx.resultRef 에 채운 뒤 ctx.refresh() 로 열린
// 팝업을 강제 갱신한다. 팝업은 그릴 때마다 그 순간의 resultRef 를 읽고, 묶음의 검색어가 지금 검색어와 다르면
// 「검색 중」으로 그린다 — 갱신 알림과 onStart/onUpdate 의 순서가 어떻든 앞 후보가 지금 결과로 보이지 않는다(WP-3314).
//
// 역할 게이트: suggestion.allow 가 ctx.canEditRef 를 읽어 VIEWER 면 팝업 자체를 막는다.

import { Extension } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'
import { ReactRenderer } from '@tiptap/react'
import Suggestion, {
  type SuggestionKeyDownProps,
  type SuggestionProps,
} from '@tiptap/suggestion'

// 슬래시('/') suggestion 과 동일 char 가 아니어도 둘 다 @tiptap/suggestion 의 기본 키(suggestion$)를
// 쓰면 "Adding different instances of a keyed plugin" 충돌이 난다. @ 멘션 전용 키를 부여한다.
const wikiMentionPluginKey = new PluginKey('wikiMentionAt')

import type { WikiEntityCandidate } from '../../hooks/queries/useWikiEntitySearch'
import { isCodeText } from './wikiBlockExit'
import { rememberMentionLabel } from './wikiMentionLabels'
import { WikiMentionList, type WikiMentionListHandle } from './WikiMentionList'
import { createSuggestionPopup } from './wikiSuggestionPopup'

/** 목록에 넘기는 검색 결과. query 는 이 후보를 찾은 검색어(onQueryChange 로 받은 그대로). */
export interface WikiMentionResult {
  /** null 이면 아직 어느 검색어의 결과도 아니다 — 목록은 「검색 중」으로 그린다(WP-3412). */
  query: string | null
  items: WikiEntityCandidate[]
  /** 이 검색어를 찾지 못했다 — 후보가 없는 것과 다르다(WP-3412). */
  failed?: boolean
}

/**
 * 검색 훅의 상태를 목록에 넘길 결과 묶음으로 바꾼다. 받은 결과가 없거나 실패한 뒤 불러오는 중이면 앞 후보만 남겨 「검색 중」으로 그린다(WP-3314).
 * 0건으로 찾은 검색어의 재조회는 「결과 없음」을 둔다 — 「검색 중」이면 목록이 Enter·화살표를 삼킨다(WP-3412).
 * 앞 검색어·실패는 버린다 — 같은 검색어를 다시 가져오는 동안(지웠다 되돌림·연결 복구) 앞 실패 안내가 남지 않게(WP-3412).
 * 받은 후보가 1건 이상이면 재조회가 실패해도 그 후보를 쓰고, 후보 없이(앞서 0건 포함) 실패·멈춤(오프라인)이면 failed 다(WP-3412).
 */
export function toMentionResult(
  query: string,
  search: { data?: WikiEntityCandidate[]; isFetching: boolean; isError: boolean; isPaused: boolean },
  previous: WikiMentionResult,
): WikiMentionResult {
  if (search.data?.length) return { query, items: search.data }
  if (search.isFetching && (!search.data || search.isError)) return { query: null, items: previous.items }
  if (search.isError || search.isPaused) return { query, items: [], failed: true }
  return { query, items: [] }
}

// 확장이 외부 React 상태를 스테일 없이 참조하기 위한 컨텍스트(전부 ref/콜백).
export interface WikiMentionContext {
  // OWNER|EDITOR 일 때만 true. allow 게이트가 매 트리거마다 읽는다.
  canEditRef: { current: boolean }
  // 마지막 검색 결과(실패 포함). query 가 지금 검색어와 다르거나 null 이면 아직 검색 중이다(WP-3314·WP-3412). 처음 값은 { query: '', items: [] }.
  resultRef: { current: WikiMentionResult }
  // 현재 suggestion query 변경을 컴포넌트로 통지(컴포넌트가 검색 쿼리 state 에 반영).
  onQueryChange: (query: string) => void
  // 후보 도착 시 컴포넌트가 호출 — 열린 팝업을 강제 갱신(아래 render 가 등록).
  refresh: { current: () => void }
}

/** @ 통합 멘션 확장 생성. ctx 의 ref 로 결과/게이트/쿼리브리지를 동적 주입. */
export function createWikiMentionExtension(ctx: WikiMentionContext): Extension {
  return Extension.create({
    name: 'wikiMentionAt',
    addProseMirrorPlugins() {
      return [
        Suggestion({
          editor: this.editor,
          pluginKey: wikiMentionPluginKey,
          char: '@',
          // 역할 게이트 — VIEWER 면 false 를 반환해 팝업 자체를 막는다. 코드 블록·HTML 블록 소스 안(코드 글자)도 막는다(WP-1300).
          allow: ({ state, range }) => ctx.canEditRef.current && !isCodeText(state.doc.resolve(range.from).parent),
          // 선택 후보로 wikiMention 노드 삽입 + 트리거 텍스트 제거 + 트레일링 공백.
          // (extension-mention 과 동일하게 노드 뒤 공백을 둬 캐럿이 깔끔히 이어지게 한다.)
          // 노드엔 라벨이 없으므로(WP-294) 고른 라벨을 먼저 기억해 둬야 칩 첫 렌더에 라벨이 보인다.
          command: ({ editor, range, props }) => {
            const item = props as WikiEntityCandidate
            rememberMentionLabel(item.mtype, item.id, item.label)
            editor
              .chain()
              .focus()
              .insertContentAt(range, [
                {
                  type: 'wikiMention',
                  attrs: { mtype: item.mtype, id: item.id },
                },
                { type: 'text', text: ' ' },
              ])
              .run()
          },
          render: () => {
            let component: ReactRenderer<WikiMentionListHandle> | null = null
            // 가장 최근 props 보관 — 후보 도착 시(refresh) 동일 clientRect 로 갱신.
            let latest: SuggestionProps<WikiEntityCandidate> | null = null
            // 팝업의 열림·aria·읽기 전용 전환은 슬래시 메뉴와 함께 쓰는 도우미가 맡는다(WP-3294).
            const popup = createSuggestionPopup()
            const { onPopupChange } = popup
            // 목록에 넘길 props — 그리는 순간의 결과를 붙이고, 지금 검색어의 결과가 아니면 검색 중이다(WP-3314).
            // failed 는 「결과 없음」 대신 실패를 알리게 한다(WP-3412).
            const view = (props: SuggestionProps<WikiEntityCandidate>) => ({
              ...props,
              items: ctx.resultRef.current.items,
              searching: ctx.resultRef.current.query !== props.query,
              failed: ctx.resultRef.current.failed ?? false,
              onPopupChange,
            })
            return {
              onStart: (props: SuggestionProps<WikiEntityCandidate>) => {
                latest = props
                // 검색어는 items 가 아니라 onStart·onUpdate 에서 알린다 — 다른 멘션으로 커서를 바로 옮기면 onExit 가 items 뒤에
                // 불려, items 에서 알린 새 검색어를 지우고 「검색 중」에 갇힌다(WP-3314).
                ctx.onQueryChange(props.query)
                // 후보 도착 시 컴포넌트가 호출할 refresh 등록 — 최신 resultRef 로 updateProps.
                ctx.refresh.current = () => {
                  if (!component || !latest) return
                  component.updateProps(view(latest))
                }
                // 목록의 첫 알림을 놓치지 않게 만들기 전에 켠다.
                popup.start(props.editor)
                component = new ReactRenderer(WikiMentionList, {
                  props: view(props),
                  editor: props.editor,
                })
                popup.show(component.element, props.clientRect)
              },
              onUpdate: (props: SuggestionProps<WikiEntityCandidate>) => {
                latest = props
                ctx.onQueryChange(props.query)
                component?.updateProps(view(props))
                popup.move(props.clientRect)
              },
              onKeyDown: (props: SuggestionKeyDownProps) => {
                // 숨은 후보 목록은 Enter·화살표를 가로채거나 멘션을 넣지 않는다(WP-3294). Escape 는 지금처럼 삼킨다.
                if (!popup.isOpen()) return props.event.key === 'Escape'
                if (props.event.key === 'Escape') {
                  popup.hide()
                  return true
                }
                return component?.ref?.onKeyDown(props) ?? false
              },
              onExit: () => {
                // 팝업이 닫히면 query 를 비워 다음 트리거 전 검색을 비활성화.
                ctx.onQueryChange('')
                ctx.refresh.current = () => {}
                popup.destroy()
                component?.destroy()
                component = null
                latest = null
              },
            }
          },
        }),
      ]
    },
  })
}
