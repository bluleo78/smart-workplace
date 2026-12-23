import { type ReactNode, useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import { Link, useInRouterContext, useLocation } from 'react-router-dom'

import { AppLinkAnchor } from '@/components/links/AppLinkAnchor'
import { createAppLinkChipGate } from '@/components/links/appLinkChipCap'
import { mentionSeg, parseMessageSegments, type RenderMention } from '@/components/mentions/parseMessageSegments'
import type { MentionUser } from '@/components/mentions/types'
import { useAppHostsWhen } from '@/hooks/queries/useAppLinks'
import { chatLinkSessionId, isInternalHref, withChatParam } from '@/lib/aiChatLink'
import { type AppHosts, parseAppLink } from '@/lib/appLinks'
import { cutBareUrl, hasSuffixMark, isBareLink, nextAppLinkStart } from '@/lib/bareLink'
import { BODY_CODE_SIZE_CLASS, BODY_TEXT_CLASS } from '@/lib/bodyFontSize'
import { mayContainIssueKey, type RenderIssueRef, splitIssueKeys } from '@/lib/issueKeyRefs'
import { markdownBasePlugins } from '@/lib/markdownBasePlugins'
import { markdownListClass } from '@/lib/markdownListClass'
import { cn } from '@/lib/utils'

import { helpAnswerUrlTransform, parseHelpAnswer } from './helpAnswer/helpAnswer'
import { markFirstFigure, withHelpAnswerComponents } from './helpAnswer/helpAnswerComponents'
import { type HelpAnswerActions,HelpAnswerContext } from './helpAnswer/helpAnswerContext'
import { HelpAnswerFooter } from './helpAnswer/HelpAnswerFooter'

// 블록 요소 — 이 앞뒤에 낀 공백 전용 텍스트는 원문의 줄바꿈이 아니라 mdast→hast 변환이 끼워 넣는 포맷용 공백이다(section 은 GFM 각주).
const BLOCK_TAGS = new Set([
  'p', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'div', 'section', 'details', 'summary', 'dl', 'dt', 'dd',
])
type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] }
const isBlock = (n: HastNode | undefined) => n?.type === 'element' && BLOCK_TAGS.has(n.tagName ?? '')

/**
 * pre-wrap(p·li) 아래에서 원문에 없던 빈 칸·빈 줄로 그려지는 포맷용 공백을 지운다(트리는 렌더마다 새로 만들어지므로 제자리에서 고친다).
 * - 블록 옆에 낀 공백 전용 텍스트: 남기면 목록 항목·문단 사이가 한 줄씩 벌어지거나 빈 칸이 생긴다.
 * - 체크박스(input) 바로 뒤 공백: 체크박스가 absolute 라 글자만 한 칸 밀린다.
 * - 하드 브레이크(br) 바로 뒤 개행: br 과 개행이 둘 다 줄바꿈으로 그려져 빈 줄이 생긴다.
 * 인라인 요소 사이의 soft break("**a**\n*b*")는 원문 줄바꿈이므로 남긴다.
 */
function stripLayoutWhitespace(node: HastNode) {
  const kids = node.children
  if (!kids) return
  node.children = kids.filter((c, i) => {
    if (c.type !== 'text') return true
    const prev = kids[i - 1]
    if (/^\s+$/.test(c.value ?? '') && (isBlock(prev) || isBlock(kids[i + 1]))) return false
    if (prev?.tagName === 'input') c.value = c.value?.replace(/^\s+/, '')
    else if (prev?.tagName === 'br') c.value = c.value?.replace(/^\n/, '')
    return c.value !== ''
  })
  node.children.forEach(stripLayoutWhitespace)
}
const REHYPE_PLUGINS = [() => stripLayoutWhitespace]

/**
 * 멘션 토큰 <@id> 를 칩 자리(전용 요소 mention[data-mention-id])로 나눈다(WP-1009) — AI 글도 사람 글처럼 멘션을 칩으로 보이게. 칩은 호출자가
 * 그린다(renderMention). 코드(code·pre) 안의 토큰은 글자 그대로 둔다. `<@id>` 는 CommonMark 의 HTML·자동 링크가 아니라 글자 노드로 남는다.
 */
function splitMentionTokens(node: HastNode) {
  if (node.tagName === 'code' || node.tagName === 'pre' || !node.children) return
  node.children = node.children.flatMap((c) => {
    if (c.type !== 'text' || !c.value?.includes('<@')) {
      splitMentionTokens(c)
      return [c]
    }
    // 토큰 나누기는 사람 글과 같은 parseMessageSegments — 이름은 칩을 그릴 때 mentions 로 찾는다.
    return parseMessageSegments(c.value, []).map((seg): HastNode =>
      seg.type === 'text'
        ? { type: 'text', value: seg.value }
        : { type: 'element', tagName: 'mention', properties: { dataMentionId: seg.id }, children: [] },
    )
  })
}

// 이슈 키를 찾지 않는 요소 — 코드(code·pre)·링크(a, remark-gfm 이 맨 URL 도 a 로 만든다) 안의 글자는 그대로 둔다.
// 멘션 칩 자리(mention)는 글자 자식이 없어 따로 막지 않는다.
const ISSUE_KEY_SKIP_TAGS = new Set(['code', 'pre', 'a'])

/**
 * 평문 이슈 키(「WP-12」)를 이슈 키 자리(전용 요소 issueref)로 나눈다(WP-1237). 링크·미리보기는 호출자가 그린다(renderIssueRef).
 * 보이는 프로젝트인지는 그리는 쪽이 정한다 — 여기서는 모양만 본다.
 */
function splitIssueKeyTokens(node: HastNode) {
  if (ISSUE_KEY_SKIP_TAGS.has(node.tagName ?? '') || !node.children) return
  node.children = node.children.flatMap((c) => {
    if (c.type !== 'text' || !c.value) {
      splitIssueKeyTokens(c)
      return [c]
    }
    // 글자 조각마다 정확히 나눈다 — 키가 없으면(null) 원래 노드를 그대로 둔다.
    const segs = splitIssueKeys(c.value)
    if (!segs) return [c]
    return segs.map((seg): HastNode =>
      seg.type === 'text'
        ? { type: 'text', value: seg.text }
        : {
            type: 'element',
            tagName: 'issueref',
            properties: { dataProjectKey: seg.projectKey, dataNumber: seg.number, dataText: seg.text },
            children: [],
          },
    )
  })
}
const splitMentionPlugin = () => splitMentionTokens
const splitIssueKeyPlugin = () => splitIssueKeyTokens

/**
 * GFM 자동 링크는 뒤에 붙여 쓴 조사·괄호까지 주소로 삼는다(「…/issues/1에서」) — 앱 링크면 주소 부분(cutBareUrl)만 링크로 두고
 * 나머지는 글자로 돌려준다. 뒤에 이어 붙은 앱 주소도 같은 방법으로 나누고, 바깥 주소는 자르지 않고 다음 앱 주소 앞까지 둔다. 나눌 것이 없으면 null(외부 주소는 그대로).
 * 인코딩되지 않은 글자를 봐야 해서 href 가 아니라 링크 글자를 나눈다.
 */
function splitTrailingSuffix(node: HastNode, text: string, appHosts: AppHosts): HastNode[] | null {
  if (!hasSuffixMark(text)) return null
  const url = cutBareUrl(text)
  if (url.length === text.length || !parseAppLink(url, appHosts)) return null
  const out: HastNode[] = []
  let pos = 0
  for (const match of text.matchAll(/https?:\/\//gi)) {
    if (match.index < pos) continue
    const rest = text.slice(match.index)
    const cut = cutBareUrl(rest)
    const value = parseAppLink(cut, appHosts) ? cut : rest.slice(0, nextAppLinkStart(rest, appHosts))
    if (match.index > pos) out.push({ type: 'text', value: text.slice(pos, match.index) })
    out.push({ ...node, properties: { ...node.properties, href: value }, children: [{ type: 'text', value }] })
    pos = match.index + value.length
  }
  if (pos < text.length) out.push({ type: 'text', value: text.slice(pos) })
  return out.some((part) => part.tagName === 'a') ? out : null
}

/**
 * 칩이 될 링크에 표식을 단다(WP-3174) — 글자가 주소 그대로인 앱 링크만(라벨·서식·이미지를 붙인 링크는 쓴 사람의 말이라 그대로),
 * 문서 순서로 상한까지. 그리는 중에 세지 않고 트리에서 정해, 다시 그려도 결과가 같고 components 를 바꾸지 않아도 된다.
 * 주소 뒤에 붙은 조사는 먼저 떼어 내고(splitTrailingSuffix), 상한은 떼어 낸 주소로 센다.
 */
function markAppLinkChips(appHosts: AppHosts) {
  return () => (tree: HastNode) => {
    const allow = createAppLinkChipGate(appHosts)
    const mark = (node: HastNode) => {
      const href = node.properties?.href
      const text = node.children?.[0]?.value
      if (typeof href === 'string' && text && allow(href)) node.properties = { ...node.properties, dataAppLinkChip: true }
    }
    const walk = (node: HastNode) => {
      const kids = node.children
      if (!kids) return
      // 문서 순서로 돌며 조사를 떼어 내 나뉜 링크 자리만 제자리에서 바꾼다.
      for (let i = 0; i < kids.length; i++) {
        const child = kids[i]
        if (child.tagName !== 'a') {
          walk(child)
          continue
        }
        const href = child.properties?.href
        const only = child.children?.length === 1 ? child.children[0] : undefined
        if (typeof href !== 'string' || only?.type !== 'text' || !isBareLink(href, only.value ?? '')) {
          walk(child)
          continue
        }
        const parts = splitTrailingSuffix(child, only.value ?? '', appHosts)
        if (!parts) {
          mark(child)
          continue
        }
        parts.filter((part) => part.tagName === 'a').forEach(mark)
        kids.splice(i, 1, ...parts)
        i += parts.length - 1
      }
    }
    walk(tree)
  }
}

/** 쓸 rehype 단계 묶음 — 멘션·이슈 키 나누기는 본문에 그 글자가 있을 수 있을 때만 끼운다(useMemo 로 조합이 바뀔 때만 새 배열). */
function rehypePluginsFor(withMention: boolean, withIssue: boolean, figureId: string | null | undefined, chipHosts: AppHosts | null) {
  return [
    ...REHYPE_PLUGINS,
    ...(withMention ? [splitMentionPlugin] : []),
    ...(withIssue ? [splitIssueKeyPlugin] : []),
    // figureId 는 도움말 답(helpAnswer)일 때만 string|null 이다 — undefined 면 도움말 답이 아니라 끼우지 않는다.
    ...(figureId !== undefined ? [markFirstFigure(figureId)] : []),
    ...(chipHosts ? [markAppLinkChips(chipHosts)] : []),
  ]
}

/** 답·본문 링크 모양. */
const LINK_CLASS_NAME = 'text-primary underline'

/** 새 탭 링크 — 외부 링크와 라우터 밖(정적 렌더) 링크 공용. */
function ExternalLink({ href, children }: { href?: string; children?: ReactNode }) {
  // 주소가 비었으면(help:·figure:·dialog:·manual-gap: 표식을 helpAnswer 없이 그려 기본 변환이 주소를 지운 경우) 빈 링크 대신 글자만 남긴다.
  if (!href) return <>{children}</>
  return (
    <a href={href} target="_blank" rel="noreferrer" className={LINK_CLASS_NAME}>
      {children}
    </a>
  )
}

/**
 * AI 답 안 링크(WP-384) — 같은 출처 상대 경로는 라우터로 같은 탭에서 연다.
 * - 대화 딥링크("/?aiChat=<id>"): 지금 화면·쿼리·router state 에 머문 채 aiChat 만 더해 replace — AiChatDeepLink 가 그 대화를 열고 파라미터를 지운다
 *   (push 하면 곧 지워질 항목이 남아 뒤로 가기가 한 번 헛돈다).
 * - 다른 화면 링크: 이동 직전에 onPageLink(전체 화면 AI 를 내려 이동한 화면이 보이게 — AIChatPanel 이 준다).
 * 외부 링크·라우터 밖(정적 렌더)은 이전처럼 새 탭.
 */
function AiLink({ href, children, onPageLink }: { href?: string; children?: ReactNode; onPageLink?: () => void }) {
  const inRouter = useInRouterContext()
  if (!inRouter || !isInternalHref(href)) return <ExternalLink href={href}>{children}</ExternalLink>
  const chatId = chatLinkSessionId(href)
  return chatId ? <ChatLink id={chatId}>{children}</ChatLink> : (
    <Link to={href} onClick={onPageLink} data-testid="markdown-internal-link" className={LINK_CLASS_NAME}>
      {children}
    </Link>
  )
}

/** 대화 딥링크 — 라우터 안에서만 그린다(useLocation). */
function ChatLink({ id, children }: { id: string; children?: ReactNode }) {
  const location = useLocation()
  return (
    <Link
      to={{ pathname: location.pathname, search: withChatParam(location.search, id), hash: location.hash }}
      replace
      state={location.state}
      data-testid="markdown-internal-link"
      className={LINK_CLASS_NAME}
    >
      {children}
    </Link>
  )
}

/**
 * 앱 링크 칩을 켠 본문의 링크(WP-3174) — markAppLinkChips 가 표식을 단 링크만 칩이다.
 * 칩은 새 탭 링크를 감싸지 않고 대신 그려 밑줄·글자색이 섞이지 않는다. 모듈 범위에 두어 components 를 다시 만들어도 칩이 다시 마운트되지 않는다.
 */
const AppLinkOrExternal: NonNullable<Components['a']> = ({ node, href, children }) => {
  const link = <ExternalLink href={href}>{children}</ExternalLink>
  return href && node?.properties?.dataAppLinkChip ? (
    <AppLinkAnchor href={href} className={LINK_CLASS_NAME}>
      {children}
    </AppLinkAnchor>
  ) : (
    link
  )
}

/** 요소별 스타일 — 렌더마다 객체를 새로 만들지 않도록 모듈 범위에 둔다. */
const BASE_COMPONENTS: Components = {
  p: ({ children }) => <p className="whitespace-pre-wrap leading-relaxed">{children}</p>,
  h1: ({ children }) => <h1 className="text-base font-semibold">{children}</h1>,
  h2: ({ children }) => <h2 className="text-sm font-semibold">{children}</h2>,
  h3: ({ children }) => <h3 className="text-sm font-semibold">{children}</h3>,
  // GFM 체크리스트(`- [ ]`)는 remark-gfm 이 ul.contains-task-list > li.task-list-item > input 으로 낸다(WP-254).
  // 불릿과 체크박스가 겹쳐 보이지 않도록 체크리스트 목록만 불릿을 끄고 들여쓰기를 줄인다(일반 목록은 그대로).
  ul: ({ children, className }) => (
    <ul className={markdownListClass(className, 'list-disc')}>{children}</ul>
  ),
  // 끊긴 번호 목록(사이사이 들여쓰지 않은 글머리 줄)도 CommonMark 처럼 처음 쓴 번호에서 이어 그린다(WP-2027) —
  // react-markdown 은 start !== 1 일 때만 이 prop 을 주므로 1번 목록은 속성 없이 그대로다.
  ol: ({ children, className, start }) => (
    <ol start={start} className={markdownListClass(className, 'list-decimal')}>{children}</ol>
  ),
  // 항목 안 줄바꿈(「3. 항목\n이어지는 문장」)은 p 처럼 pre-wrap 으로 보존한다 — tight list 의 li 는 p 없이 글자를 바로 담는다.
  // 체크리스트 항목 — 체크박스를 왼쪽 여백에 절대배치해, 긴 항목이 줄바꿈돼도 둘째 줄이 체크박스 밑으로 파고들지 않고
  // 글머리 들여쓰기(hanging indent)를 유지한다. loose list 에선 체크박스가 li 직속이 아닌 p 안에 들어가도 li 기준으로 놓인다.
  li: ({ children, className }) => (
    <li className={cn('whitespace-pre-wrap', className?.includes('task-list-item') && 'relative pl-5')}>{children}</li>
  ),
  // remark-gfm 이 내는 input 은 체크리스트 체크박스뿐(원시 HTML 비허용) — 원문의 [x]/[ ] 상태만 읽기 전용으로 보여준다.
  input: ({ checked }) => (
    <input
      type="checkbox"
      checked={checked}
      disabled
      readOnly
      className="absolute left-0 top-[0.3em] size-3.5 accent-primary"
    />
  ),
  a: ({ children, href }) => <ExternalLink href={href}>{children}</ExternalLink>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  hr: () => <hr className="border-border" />,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-border pl-3 text-muted-foreground">
      {children}
    </blockquote>
  ),
  // 펜스 코드블록(language-*)은 pre 가 배경을 담당하므로 그대로, 인라인 코드만 배경 스타일.
  code: ({ className: codeClassName, children }) =>
    /language-/.test(codeClassName ?? '') ? (
      <code className={codeClassName}>{children}</code>
    ) : (
      <code className="rounded bg-muted px-1 py-0.5 text-xs">{children}</code>
    ),
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">{children}</pre>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-border px-2 py-1 text-left font-medium">{children}</th>
  ),
  td: ({ children }) => <td className="border border-border px-2 py-1">{children}</td>,
}

/**
 * 본문 글자 크기를 따르는 자리(bodyText, WP-2269)의 요소 스타일 — 고정 크기(text-base·text-sm·text-xs)를 루트 크기에 대한 비율(em)로 바꾼다.
 * 비율은 14px 루트 기준의 지금 크기 그대로(제목 16/14, 소제목 1, 코드·표 12/14)라 「보통」에서 px·줄 높이가 같다.
 */
/**
 * pre·표 안의 코드는 부모가 이미 BODY_CODE_SIZE_CLASS 크기라 또 곱하면 겹 곱(≈10.3px)이 된다.
 * 그래서 pre·table 안에서는 [pre_&]·[table_&] 변형으로 부모 크기 그대로(1em)로 되돌린다.
 */
const BODY_CODE_NESTED_RESET = '[pre_&]:text-[length:1em] [table_&]:text-[length:1em]'

const BODY_TEXT_COMPONENTS: Components = {
  ...BASE_COMPONENTS,
  h1: ({ children }) => <h1 className="text-[length:calc(16em/14)]/[1.5] font-semibold">{children}</h1>,
  h2: ({ children }) => <h2 className="font-semibold">{children}</h2>,
  h3: ({ children }) => <h3 className="font-semibold">{children}</h3>,
  code: ({ className: codeClassName, children }) =>
    /language-/.test(codeClassName ?? '') ? (
      <code className={codeClassName}>{children}</code>
    ) : (
      <code className={`rounded bg-muted px-1 py-0.5 ${BODY_CODE_SIZE_CLASS} ${BODY_CODE_NESTED_RESET}`}>{children}</code>
    ),
  pre: ({ children }) => (
    <pre className={`overflow-x-auto rounded bg-muted p-2 ${BODY_CODE_SIZE_CLASS}`}>{children}</pre>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className={`w-full border-collapse ${BODY_CODE_SIZE_CLASS}`}>{children}</table>
    </div>
  ),
}

/**
 * AI(에이전트) 메시지 본문을 마크다운으로 렌더한다 (#356).
 *
 * 배경: AI 응답은 ## ** --- | 표 등 마크다운을 포함하는데, 사람 메시지용 plain-text 렌더로는
 * 원시 기호가 그대로 노출됐다. 사람 메시지는 기존 plain text 를 유지하고, AI 버블에만 이 컴포넌트를 쓴다.
 *
 * renderImage 가 있을 때만 img 를 그 렌더러로 그린다(WP-199 이슈 본문 이미지) — 공용 컴포넌트가 특정 도메인
 * 컴포넌트를 import 하지 않도록 호출자가 주입한다. 없으면 react-markdown 기본 img 렌더를 그대로 쓴다.
 *
 * internalLinks 가 켜지면 상대 경로 링크를 라우터로 같은 탭에서 연다(WP-384). onPageLink 는 대화가 아닌 화면 링크로 이동하기 직전에 부른다.
 *
 * 디자인 시스템: hex/임의 색 금지 — 시맨틱 토큰(bg-muted/border-border/text-primary 등)만 사용.
 * tailwind typography 플러그인을 쓰지 않으므로 요소별 스타일을 components 로 직접 지정해 채팅 말풍선에 맞춘다.
 */
export function MarkdownMessage({
  children,
  className,
  renderImage,
  internalLinks,
  onPageLink,
  mentions,
  renderMention,
  renderIssueRef,
  helpAnswer,
  bodyText,
  appLinkChips,
}: {
  children: string
  className?: string
  /**
   * WP-2269: 본문 영역(대화 말풍선·이슈 본문·코멘트) — 루트 고정 text-sm 대신 개인 설정 본문 글자 크기(body-text)를 쓰고,
   * 제목·코드·표도 그 크기에 비례한다. 없으면(AI 패널·도움말·새 소식 등) 지금처럼 14px 고정.
   */
  bodyText?: boolean
  /** WP-3174: 주소 그대로인 앱 링크를 보는 사람 권한의 제목 칩으로 보인다(이슈 본문). 기본은 끔 — 주소 글자 그대로. internalLinks 를 켜면 그 링크 규칙이 앞선다. */
  appLinkChips?: boolean
  renderImage?: (props: { src?: string; alt?: string }) => ReactNode
  /** WP-1009: 채팅의 AI 글·이슈 코멘트(WP-1093) — 멘션 토큰 <@id> 를 사람 글과 같은 칩으로 그린다(이름·종류는 mentions). 없으면 토큰을 다루지 않는다. */
  mentions?: MentionUser[]
  renderMention?: RenderMention
  /** WP-1237: 채팅의 AI 글·이슈 코멘트 — 코드·링크·멘션 밖의 평문 이슈 키(「WP-12」)를 이 함수로 그린다. 없으면 글자 그대로. */
  renderIssueRef?: RenderIssueRef
  /** WP-384: AI 답 — 같은 출처 상대 경로를 같은 탭 라우터 링크로(AIChatPanel 이 켠다). 다른 호출자는 이전처럼 모두 새 탭. */
  internalLinks?: boolean
  /** WP-384: 답 안 다른 화면 링크로 이동하기 직전 — 전체 화면 AI 를 내린다(AIChatPanel). */
  onPageLink?: () => void
  /**
   * WP-1511: AI 도움말 답 — 켜면 답에 심긴 표식(굵은 화면 문구·help: 출처·figure: 그림·dialog: 창 열기·manual-gap: 칩·```evidence 근거)을 화면과 이어 그리고
   * 끝 문단의 출처·칩은 바닥줄로 뗀다. 눌렀을 때의 동작은 actions(안정된 참조로). 없으면(이슈 코멘트·사용자 말풍선 등) 표식 링크는 기본 변환이 지운다.
   */
  helpAnswer?: { actions: HelpAnswerActions }
}) {
  const actions = helpAnswer?.actions
  // 표식 해석은 본문 문자열이 바뀔 때만 다시 한다(스트리밍 중 매 토큰마다 새 본문이지만 렌더당 한 번으로 줄인다). 도움말 답이 아니면 건너뛴다.
  const parsed = useMemo(() => {
    if (!actions) return null
    return parseHelpAnswer(children)
  }, [actions, children])
  const body = parsed ? parsed.body : children
  const mentionById = useMemo(() => new Map((mentions ?? []).map((m) => [m.id, m])), [mentions])
  const components = useMemo<Components>(() => {
    const base = bodyText ? BODY_TEXT_COMPONENTS : BASE_COMPONENTS
    const withImage: Components = renderImage
      ? { ...base, img: ({ src, alt }) => renderImage({ src: typeof src === 'string' ? src : undefined, alt }) }
      : base
    // mention 은 splitMentionTokens 가 만든 전용 요소라 Components 의 HTML 태그 목록에 없다.
    const withMentions: Components = renderMention
      ? ({
          ...withImage,
          mention: ({ node }: { node?: { properties?: Record<string, unknown> } }) =>
            renderMention(mentionSeg(mentionById, Number(node?.properties?.dataMentionId)), 'm'),
        } as Components)
      : withImage
    // issueref 도 splitIssueKeyTokens 가 만든 전용 요소다.
    const withIssueRefs: Components = renderIssueRef
      ? ({
          ...withMentions,
          issueref: ({ node }: { node?: { properties?: Record<string, unknown> } }) => {
            const p = node?.properties ?? {}
            return renderIssueRef(
              { type: 'issue', text: String(p.dataText), projectKey: String(p.dataProjectKey), number: Number(p.dataNumber) },
              'i',
            )
          },
        } as Components)
      : withMentions
    const withAppLinks: Components = appLinkChips ? { ...withIssueRefs, a: AppLinkOrExternal } : withIssueRefs
    const withLinks: Components = internalLinks
      ? { ...withAppLinks, a: ({ href, children: c }) => <AiLink href={href} onPageLink={onPageLink}>{c}</AiLink> }
      : withAppLinks
    return actions ? withHelpAnswerComponents(withLinks) : withLinks
  }, [bodyText, appLinkChips, renderImage, internalLinks, onPageLink, mentionById, renderMention, renderIssueRef, actions])
  const withMention = !!renderMention && body.includes('<@')
  // 이슈 키가 있을 수도 없으면 나누기 단계를 끼우지 않는다(대부분의 글). 원문은 서식 기호(`_WP-12_`)가 섞여 있어
  // 경계를 보지 않는 느슨한 후보로만 거른다 — 정확한 판정은 글자 조각마다 splitIssueKeyTokens 가 한다.
  const withIssue = !!renderIssueRef && mayContainIssueKey(body)
  const figureId = parsed ? parsed.figureId : undefined
  // 공개 앱 호스트가 늦게 오면 표식을 다시 단다. 칩을 켜지 않은 본문은 단계를 끼우지 않는다.
  const chipHosts = useAppHostsWhen(!!appLinkChips)
  const rehypePlugins = useMemo(
    () => rehypePluginsFor(withMention, withIssue, figureId, chipHosts),
    [withMention, withIssue, figureId, chipHosts],
  )
  const helpValue = useMemo(() => (actions && parsed ? { actions, sourceId: parsed.sourceId } : null), [actions, parsed])
  const content = (
    <div
      data-testid="markdown-content"
      // whitespace-normal: 호출자 말풍선의 pre-wrap 을 끊는다. 줄바꿈 보존은 p·li 가 직접 맡고, 블록 사이 포맷용 개행은 stripLayoutWhitespace 가 지운다.
      className={cn('space-y-2 whitespace-normal break-words [overflow-wrap:anywhere]', bodyText ? BODY_TEXT_CLASS : 'text-sm', className)}
    >
      <ReactMarkdown
        remarkPlugins={markdownBasePlugins}
        rehypePlugins={rehypePlugins}
        components={components}
        urlTransform={actions ? helpAnswerUrlTransform : undefined}
      >
        {body}
      </ReactMarkdown>
      {parsed?.footer && <HelpAnswerFooter footer={parsed.footer} />}
    </div>
  )
  return helpValue ? <HelpAnswerContext.Provider value={helpValue}>{content}</HelpAnswerContext.Provider> : content
}
