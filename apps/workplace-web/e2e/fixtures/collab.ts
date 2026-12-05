// 노트 동시 편집 동기화 서버(workplace-collab, 테스트 모드) 조작 — 문서 시드·결과 읽기·역할 변경.
// 서버는 playwright.config.ts 의 webServer 가 E2E_COLLAB_PORT 로 띄운다. 문서 이름에 테스트별 네임스페이스(collabNs)를
// 붙여 병렬 worker 가 한 서버를 같이 써도 서로의 문서가 섞이지 않게 한다(문서 이름 규약은 웹과 같은 collab-protocol).
import path from 'node:path'

import { HocuspocusProvider } from '@hocuspocus/provider'
import type { BrowserContext, Locator, Page, WebSocketRoute } from '@playwright/test'
import { test } from '@playwright/test'
import {
  COLLAB_AI_APPLY_ACK_TYPE,
  COLLAB_AI_MARKERS_FIELD,
  COLLAB_CURSOR_FIELD,
  COLLAB_FRAGMENT,
  COLLAB_NS_STORAGE_KEY,
  COLLAB_SCHEMA_PARAM,
  COLLAB_USER_FIELD,
  type CollabAiApplyMessage,
  collabDocName,
  parseCollabAiMessage,
  parseCollabUser,
  REVALIDATE_REASON_DELETED,
  WIKI_SCHEMA_VERSION,
} from '@smart-workplace/wiki-editor-schema/collab-protocol'
import * as Y from 'yjs'

import type { WikiRole } from '../../src/types/wiki'

/** playwright.config.ts 가 동기화 서버에 주입하고 env 로 worker 에 물려주는 테스트 모드 내부 토큰. */
const internalToken = () => process.env.E2E_COLLAB_INTERNAL_TOKEN

/** 웹이 붙는 문서를 시드·조회할 때 쓰는 역할 — 'NONE' 은 접근 없음(테스트 모드 인증 스텁이 forbidden 으로 거부). */
export type CollabRole = WikiRole | 'NONE'

const base = () => `http://localhost:${process.env.E2E_COLLAB_PORT}`

async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const res = await fetch(`${base()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`collab ${path} failed ${res.status}: ${await res.text()}`)
  return res
}

/**
 * 문서를 마크다운 본문으로 시드한다. 같은 이름이 열려 있으면 서버가 먼저 닫는다(접속자는 끊긴다) —
 * 그래서 페이지를 열기 전(goto 전)에 한 번만 부른다. 페이지 상세 GET 라우트 안에서 부르면 재조회마다 편집이 날아간다.
 * roles 는 userId → 역할(같은 문서에 편집자·뷰어를 함께 둘 때) — 토큰이 uid 를 실어야 적용된다(collabTestToken).
 */
export async function seedCollabDoc(
  ns: string,
  pageId: number,
  body: string,
  role: CollabRole = 'OWNER',
  roles?: Record<string, CollabRole>,
  shares?: Record<string, CollabShareRole>,
): Promise<void> {
  await post('/__test/seed', {
    docName: collabDocName(ns, pageId),
    body,
    role,
    ...(roles ? { roles } : {}),
    ...(shares ? { shares } : {}),
  })
}

/** 공유 링크가 주는 역할(WP-579) — 시드 shares 의 값. 공유는 보기·편집 둘뿐이다. */
export type CollabShareRole = 'VIEWER' | 'EDITOR'

/**
 * 공유 링크를 해제한다(WP-579) — 테스트 모드 서버에서 그 토큰의 공유를 지운 뒤 API 가 해제 직후 부르는 재검증을 그대로 부른다.
 * 그 토큰으로 붙은 연결은 4403 으로 닫히고 다시 붙어도 거부된다. 같은 문서의 멤버 연결은 그대로다.
 * 토큰은 서버의 모양 검사(`^[A-Za-z0-9_-]{1,128}$`)에 맞아야 한다.
 */
export async function revokeCollabShare(ns: string, pageId: number, token: string): Promise<void> {
  await post('/__test/revoke-share', { docName: collabDocName(ns, pageId), token })
  await post('/internal/docs/revalidate', { tenantId: 1, pageIds: [pageId] }, { Authorization: `Internal ${internalToken()}` })
}

/** 서버 문서의 현재 마크다운 — 열려 있으면 실시간 문서, 아니면 저장된 상태. */
export async function readCollabMarkdown(ns: string, pageId: number): Promise<string> {
  const res = await fetch(`${base()}/__test/markdown?docName=${encodeURIComponent(collabDocName(ns, pageId))}`)
  if (!res.ok) throw new Error(`collab markdown failed ${res.status}`)
  return ((await res.json()) as { markdown: string }).markdown
}

/**
 * 세션 도중 역할을 바꾼다 — 문서를 닫지 않고 역할만 바꾼 뒤 내부 revalidate 를 불러, 서버가 접속자를 다시 인증하게 한다.
 * 편집→VIEWER 는 collab:role 알림(에디터 잠금), NONE 은 4403 종료(삭제·권한 없음 안내)가 실제 경로 그대로 간다.
 * reason 에 REVALIDATE_REASON_DELETED 를 주면 API 가 노트 삭제 뒤 부르는 재검증과 같다(WP-296) — role 'NONE' 과 함께 쓰면
 * 접근을 잃은 접속자가 4404(삭제)로 닫힌다. 같은 페이지 번호의 다른 네임스페이스 문서는 재판정이 접근 가능이라 끊기지 않는다.
 */
export async function changeCollabRole(
  ns: string,
  pageId: number,
  role: CollabRole,
  reason?: typeof REVALIDATE_REASON_DELETED,
): Promise<void> {
  await post('/__test/role', { docName: collabDocName(ns, pageId), role })
  // reason 이 없으면 JSON.stringify 가 키를 생략한다(사유 없는 재검증).
  await post('/internal/docs/revalidate', { tenantId: 1, pageIds: [pageId], reason }, { Authorization: `Internal ${internalToken()}` })
}

/**
 * 동기화 서버가 이 문서에 기대하는 스키마 판을 바꾼다(WP-313) — '동기화 서버만 새 스키마로 배포됨'(웹 탭은 옛 판)을 재현한다.
 * 열린 연결은 그대로고 다음 인증부터 적용된다(세션 도중 배포는 controlCollabSocket 으로 끊었다 붙여 재현). 판을 생략하면 웹과 같은 판으로 되돌린다.
 */
export async function setCollabSchemaVersion(ns: string, pageId: number, version = WIKI_SCHEMA_VERSION): Promise<void> {
  await post('/__test/schema-version', { docName: collabDocName(ns, pageId), version })
}

/**
 * 본문 적용을 테스트 모드 동기화 서버에 직접 부른다 — MCP·채팅 비서(ai)나 구버전 웹(ai:false)의 본문 PUT 이 API 를 거쳐 도착한 것과 같다
 * (웹 E2E 는 API 가 모킹이라 내부 경로를 직접 친다). baseBody 가 있으면 3-way 병합, 없으면 replace.
 */
export async function applyCollabMarkdown(
  ns: string,
  pageId: number,
  opts: { body: string; baseBody?: string; ai?: boolean; actor?: { userId: number; name: string } },
): Promise<{ version: number; body: string }> {
  const res = await post(
    `/internal/docs/${pageId}/apply-markdown`,
    {
      tenantId: 1,
      docName: collabDocName(ns, pageId),
      mode: opts.baseBody == null ? 'replace' : 'merge',
      ...(opts.baseBody == null ? {} : { baseBody: opts.baseBody }),
      body: opts.body,
      actor: opts.actor ?? { userId: 9, name: '김에이아이' },
      ai: opts.ai ?? true,
    },
    { Authorization: `Internal ${internalToken()}` },
  )
  return (await res.json()) as { version: number; body: string }
}

// 컨텍스트 → 네임스페이스. auth.fixture 가 테스트 컨텍스트(와 newAuthedPage 컨텍스트)에 등록한다 —
// 헬퍼(mockWikiPageEditor·spec 별 모킹)가 collabNs 를 일일이 넘겨받지 않고 page 만으로 시드할 수 있게.
const nsByContext = new WeakMap<BrowserContext, string>()

/** 컨텍스트의 모든 페이지가 같은 네임스페이스 문서에 붙도록 localStorage 에 심는다(웹 collabSession 이 문서 이름에 붙인다). */
export async function injectCollabNamespace(context: BrowserContext, ns: string): Promise<void> {
  nsByContext.set(context, ns)
  await context.addInitScript(([key, value]) => window.localStorage.setItem(key, value), [COLLAB_NS_STORAGE_KEY, ns] as const)
}

/**
 * 이어 쓰는 page(WP-1002)의 네임스페이스 — 컨텍스트를 테스트끼리 같이 쓰므로 시작 스크립트 대신
 * 앱을 다시 띄울 때 localStorage 로 넣는다(setStorage). 이 테스트 동안 collabNsOf 가 이 값을 돌려준다.
 */
export function useCollabNamespaceForReusedPage(page: Page, ns: string, setStorage: (key: string, value: string) => void): void {
  nsByContext.set(page.context(), ns)
  setStorage(COLLAB_NS_STORAGE_KEY, ns)
}

/** 이 page 가 쓰는 네임스페이스. auth.fixture 를 거치지 않은 컨텍스트면 빈 문자열(네임스페이스 없음). */
export function collabNsOf(page: Page): string {
  return nsByContext.get(page.context()) ?? ''
}

/** page 의 네임스페이스로 문서를 시드한다 — spec 별 노트 모킹이 페이지 상세 본문과 같은 내용을 서버에 심을 때 쓴다. */
export function seedCollabFor(
  page: Page,
  pageId: number,
  body: string,
  role: CollabRole = 'OWNER',
  roles?: Record<string, CollabRole>,
): Promise<void> {
  return seedCollabDoc(collabNsOf(page), pageId, body, role, roles)
}

/**
 * 동기화 웹소켓을 테스트가 끊었다 붙였다 한다(goto 전에 호출). Chromium 의 context.setOffline 은 이미 열린 웹소켓을
 * 끊지 않으므로 오프라인은 이렇게 흉내 낸다 — drop() 은 열린 소켓을 닫고 재접속도 바로 닫아 거부하며,
 * restore() 뒤 provider 의 다음 재접속부터 다시 서버로 잇는다.
 * hold()/release() 는 연결은 둔 채 브라우저 → 서버 방향 메시지만 붙잡았다 순서대로 보낸다 — "내가 친 글자가 아직 서버로 가는 중"
 * (서버 → 브라우저는 그대로 흐른다)을 결정적으로 만들 때 쓴다.
 * hooks — onSend 는 브라우저 → 서버 메시지를 엿본다(전달은 그대로). onReceive 를 주면 서버 → 브라우저 전달을 맡긴다:
 * deliver() 를 부르면(나중에 불러도 됨) 넘기고, 부르지 않으면 버린다. 주지 않으면 서버 → 브라우저는 Playwright 가 자동 전달한다
 * (server.onMessage 를 걸면 자동 전달이 꺼지므로 그때만 건다).
 */
export async function controlCollabSocket(
  page: Page,
  hooks: {
    onSend?: (m: string | Buffer) => void
    onReceive?: (m: string | Buffer, deliver: () => void) => void
  } = {},
): Promise<{ drop: () => Promise<void>; restore: () => void; hold: () => void; release: () => void }> {
  let blocked = false
  let holding = false
  const held: Array<() => void> = []
  const open = new Set<{ page: WebSocketRoute; server: WebSocketRoute }>()
  await page.routeWebSocket(/\/collab/, (ws) => {
    if (blocked) {
      void ws.close()
      return
    }
    const server = ws.connectToServer()
    // 브라우저 → 서버를 직접 넘긴다(onMessage 를 걸면 자동 전달이 꺼진다) — 붙잡는 동안은 쌓아 둔다.
    ws.onMessage((m) => {
      hooks.onSend?.(m)
      const send = () => server.send(m)
      if (holding) held.push(send)
      else send()
    })
    const { onReceive } = hooks
    if (onReceive) server.onMessage((m) => onReceive(m, () => ws.send(m)))
    const pair = { page: ws, server }
    open.add(pair)
    ws.onClose(() => open.delete(pair))
  })
  return {
    hold: () => {
      holding = true
    },
    release: () => {
      holding = false
      for (const send of held.splice(0)) send()
    },
    drop: async () => {
      blocked = true
      for (const { page: p, server } of [...open]) {
        await server.close()
        await p.close()
      }
      open.clear()
    },
    restore: () => {
      blocked = false
    },
  }
}

/**
 * Hocuspocus 프레임 안의 AI 적용 stateless 메시지 — stateless 프레임은 [문서 이름][종류][페이로드] 순이라 페이로드(JSON)가 프레임 끝까지다.
 * 'collab:ai-' 가 없는 프레임(문서 동기화·awareness 등 대부분)은 풀어 보지 않고 거른다. 판정은 서버·웹과 같은 공용 파서로.
 */
function aiApplyMessageIn(frame: string | Buffer): CollabAiApplyMessage | null {
  const buf = typeof frame === 'string' ? Buffer.from(frame) : frame
  if (!buf.includes('collab:ai-')) return null
  const text = buf.toString('utf8')
  // 길이 접두 바이트가 '{'(123)일 수 있어 '{"' 로 찾는다.
  const start = text.indexOf('{"')
  return start < 0 ? null : parseCollabAiMessage(text.slice(start))
}

/**
 * 에디터 안 AI 적용 알림(WP-323)을 지켜본다(goto 전에 호출) — 웹이 보낸 ai-apply·ai-cancel 과 서버가 보낸 ack 를 모은다.
 * ack: 'pass' 는 그대로 전달, 'hold' 는 releaseAck() 까지 붙잡고(ack 를 기다리는지 확인), 'drop' 은 버린다(서버가 답하지 않는 옛 collab·끊김 흉내).
 * controlCollabSocket 의 훅으로 엿보고 전달한다.
 */
export async function watchCollabAiApply(
  page: Page,
  { ack = 'pass' }: { ack?: 'pass' | 'hold' | 'drop' } = {},
): Promise<{
  sent: () => CollabAiApplyMessage[]
  acks: () => CollabAiApplyMessage[]
  /** 브라우저로 넘긴 ack 수 — 늦은 ack 가 실제로 브라우저에 닿은 뒤를 기다릴 때 쓴다. */
  deliveredAcks: () => number
  releaseAck: () => void
}> {
  const sent: CollabAiApplyMessage[] = []
  const acks: CollabAiApplyMessage[] = []
  let delivered = 0
  const held: Array<() => void> = []
  let holding = ack === 'hold'
  await controlCollabSocket(page, {
    onSend: (m) => {
      const msg = aiApplyMessageIn(m)
      if (!msg) return
      sent.push(msg)
    },
    onReceive: (m, deliver) => {
      const msg = aiApplyMessageIn(m)
      if (msg?.type !== COLLAB_AI_APPLY_ACK_TYPE) {
        deliver()
        return
      }
      acks.push(msg)
      if (ack === 'drop') return
      const send = () => {
        deliver()
        delivered += 1
      }
      if (holding) held.push(send)
      else send()
    },
  })
  return {
    sent: () => [...sent],
    acks: () => [...acks],
    deliveredAcks: () => delivered,
    releaseAck: () => {
      holding = false
      for (const send of held.splice(0)) send()
    },
  }
}

/**
 * 노트 본문에서 paragraph 를 담은 문단의 at 자리(글자 offset, 'end' 는 문단 끝)에 캐럿을 둔다 — 에디터 상태에 바로 박는다(WP-250).
 * 예전엔 그 자리를 마우스로 눌렀는데, 동시 편집 중 부하에서 누름이 통째로 사라졌다(상대 글자가 문서 맨 앞에 들어감): Chromium 은
 * 누른 뒤의 DOM 선택을 비동기 selectionchange 로 알리고 ProseMirror 는 그때서야 상태에 읽는데, 그 사이에 상대 입력·awareness 가
 * 도착해 뷰가 갱신되면 ProseMirror 가 아직 옛 상태 선택(첫 접속이면 문서 맨 앞)을 DOM 에 다시 쓴다(prosemirror-view 는 끌기 선택만
 * 보호한다). 상태 선택은 y-prosemirror 가 원격 변경 너머로 상대 위치로 옮겨 주므로, 상태에 먼저 박으면 뒤이은 동기화와 무관하게 남는다.
 * 자리 계산·포커스·선택이 한 번의 evaluate(페이지 JS 한 턴) 안이라 그 사이에 원격 변경이 끼지 못한다.
 */
async function placeCaret(page: Page, paragraph: string, at: number | 'end'): Promise<void> {
  const para = page.locator('.ProseMirror p', { hasText: paragraph }).first()
  await para.scrollIntoViewIfNeeded()
  await para.evaluate((el, at) => {
    // Tiptap 이 에디터 DOM(.ProseMirror)에 인스턴스를 붙여 둔다 — 캐럿 배치에 쓰는 부분만 본다.
    type EditorDom = HTMLElement & {
      editor?: {
        view: { posAtDOM(node: Node, offset: number): number; focus(): void }
        commands: { setTextSelection(pos: number): boolean }
      }
    }
    const editor = (el.closest('.ProseMirror') as EditorDom | null)?.editor
    if (!editor) throw new Error('문단이 에디터 안에 없다')
    // at 자리의 글자 노드·노드 안 위치 — 'end' 는 마지막(빈 것 제외) 글자 노드의 끝.
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node: Text | null = null
    let offset = 0
    let left = at === 'end' ? Infinity : at
    while (walker.nextNode()) {
      const text = walker.currentNode as Text
      if (text.length === 0) continue
      if (at === 'end') {
        node = text
        offset = text.length
      } else if (left < text.length) {
        node = text
        offset = left
        break
      } else left -= text.length
    }
    if (!node) throw new Error(at === 'end' ? '문단에 글자가 없다' : `문단에 ${at} 번째 글자가 없다`)
    // 먼저 포커스(지금 상태 선택을 DOM 에 씀) 뒤 선택을 바꾼다 — 포커스가 있는 채로 바뀌어야 원격 커서(awareness)도 새 자리로 간다.
    editor.view.focus()
    editor.commands.setTextSelection(editor.view.posAtDOM(node, offset))
  }, at)
}

/** 노트 본문에서 paragraph 를 담은 문단 끝에 캐럿을 두고 이어 친다(캐럿 배치는 placeCaret). */
export async function typeAtEnd(page: Page, paragraph: string, text: string): Promise<void> {
  await placeCaret(page, paragraph, 'end')
  await page.keyboard.type(text)
}

/** 노트 본문에서 paragraph 를 담은 문단 끝에 캐럿만 둔다 — 입력 없이 커서 기반 UI(표 툴바 등)를 띄울 때. */
export function caretAtEnd(page: Page, paragraph: string): Promise<void> {
  return placeCaret(page, paragraph, 'end')
}

/**
 * 노트 본문에서 paragraph 를 담은 문단의 offset 번째 글자 앞에 캐럿을 둔다(회귀 안정화, WP-55·WP-250).
 * 끝에 둔 뒤 방향키로 옮기면 부하에서 한 번이 사라졌다 — 방향키도 누름과 같이 DOM 선택을 selectionchange 로만 알려, 그 사이 원격
 * 갱신에 덮인다. placeCaret 으로 상태에 바로 박는다. 자리가 맞았는지는 호출부가 상대 화면의 커서 위치 등으로 확인한다.
 */
export function caretBeforeChar(page: Page, paragraph: string, offset: number): Promise<void> {
  return placeCaret(page, paragraph, offset)
}

/** 원격 커서 위젯 앞까지의 문단 글자 — 상대 화면에서 그 사람 캐럿이 어느 글자 뒤에 있는지 본다(위젯은 글자 노드가 없다). */
export function textBeforeWidget(widget: Locator): Promise<string> {
  return widget.evaluate((el) => {
    const p = el.closest('p')
    if (!p) return ''
    const range = document.createRange()
    range.setStart(p, 0)
    range.setEndBefore(el)
    return range.toString()
  })
}

/**
 * 테스트 모드 동기화 서버의 인증 토큰(`uid=2&name=김철수`) — 서버 인증 스텁이 이 값으로 접속자를 구분하고 시드 roles 를 적용한다.
 * 웹 API 는 모킹이라 이 문자열을 Bearer 로 보내도 상관없다(토큰 모양을 보지 않는다).
 */
export function collabTestToken(user: { id: number; name: string }): string {
  return new URLSearchParams({ uid: String(user.id), name: user.name }).toString()
}

/** Node 쪽 접속자(가벼운 다수 접속 시나리오용) — 웹과 같은 awareness 필드(user·cursor·aiMarkers)를 올린다. */
export interface CollabPeer {
  doc: Y.Doc
  /** 이 접속자가 보는 다른 접속자들의 userId(자기 제외). */
  userIds(): number[]
  /** block 번째 최상위 블록(문단·제목 — 첫 자식이 글 상자인 블록만) offset 글자 앞에 커서를 둔다(편집 중인 사람 흉내). */
  setCursor(block: number, offset: number): void
  /** 같은 자리에 "✦ 내 이름" AI 표식을 올린다(/ai 생성 중 흉내). */
  setAiMarker(block: number, offset: number): void
  clearAiMarker(): void
  leave(): void
}

const peers = new Set<CollabPeer>()

/** Node 접속자의 첫 동기화 대기 한도 — expect 기본 제한(10초)과 맞춘다. */
const PEER_CONNECT_TIMEOUT_MS = 10_000

/** 블록 안 글자 위치의 상대 위치 JSON — 웹 커서와 같은 방식(XmlText 안 위치)이라 y-prosemirror 가 그대로 푼다. */
function relativeAt(doc: Y.Doc, block: number, offset: number): object {
  const el = doc.getXmlFragment(COLLAB_FRAGMENT).get(block) as Y.XmlElement
  const text = el.get(0) as Y.XmlText
  return Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, offset)) as object
}

/**
 * 동기화 서버에 Node Hocuspocus 클라이언트로 붙는다(Node 24 전역 WebSocket) — 브라우저 컨텍스트 없이 접속자를 여럿 만든다.
 * 첫 동기화까지 기다리고, 재동기화마다 user 를 다시 올린다(웹과 같은 규칙). 테스트 끝에 leaveAllCollabPeers 로 정리한다.
 */
export async function connectCollabPeer(ns: string, pageId: number, user: { id: number; name: string }): Promise<CollabPeer> {
  const doc = new Y.Doc()
  const provider = new HocuspocusProvider({
    url: `ws://localhost:${process.env.E2E_COLLAB_PORT}/collab?${COLLAB_SCHEMA_PARAM}=${WIKI_SCHEMA_VERSION}`,
    name: collabDocName(ns, pageId),
    document: doc,
    token: collabTestToken(user),
  })
  const awareness = provider.awareness!
  const merge = (patch: Record<string, unknown>) => awareness.setLocalState({ ...(awareness.getLocalState() ?? {}), ...patch })
  merge({ [COLLAB_USER_FIELD]: user })
  // 첫 동기화를 기다린다 — 인증 실패·시간 초과면 provider·문서를 파기하고 거부한다(재접속 루프·소켓이 테스트 뒤에 남지 않게).
  await new Promise<void>((resolve, reject) => {
    const fail = (err: Error) => {
      clearTimeout(timer)
      provider.destroy()
      doc.destroy()
      reject(err)
    }
    const timer = setTimeout(() => fail(new Error(`peer connect timeout: ${user.name}`)), PEER_CONNECT_TIMEOUT_MS)
    provider.on('synced', () => {
      clearTimeout(timer)
      merge({ [COLLAB_USER_FIELD]: user })
      resolve()
    })
    provider.on('authenticationFailed', ({ reason }: { reason: string }) => fail(new Error(`peer auth failed: ${reason}`)))
  })
  const peer: CollabPeer = {
    doc,
    userIds: () =>
      [...awareness.getStates()]
        .filter(([id]) => id !== awareness.clientID)
        .map(([, s]) => parseCollabUser((s as Record<string, unknown>)[COLLAB_USER_FIELD])?.id)
        .filter((id): id is number => id != null),
    setCursor: (block, offset) => {
      const at = relativeAt(doc, block, offset)
      merge({ [COLLAB_CURSOR_FIELD]: { anchor: at, head: at } })
    },
    setAiMarker: (block, offset) =>
      merge({ [COLLAB_AI_MARKERS_FIELD]: [{ id: `peer-${user.id}`, userId: user.id, name: user.name, anchor: relativeAt(doc, block, offset) }] }),
    clearAiMarker: () => merge({ [COLLAB_AI_MARKERS_FIELD]: null }),
    leave: () => {
      peers.delete(peer)
      provider.destroy()
      doc.destroy()
    },
  }
  peers.add(peer)
  return peer
}

/** 남은 Node 접속자를 모두 정리한다 — spec 의 test.afterEach 에서 부른다(실패한 테스트도 소켓을 남기지 않게). */
export function leaveAllCollabPeers(): void {
  for (const p of [...peers]) p.leave()
}

/**
 * 페이지 보이기 상태를 바꾼다(탭 전환·화면 잠금 흉내) — 헤드리스엔 실제 백그라운드가 없어 visibilityState 를 덮고 이벤트를 쏜다.
 * 웹 세션(collabSession)과 에디터가 document.visibilityState 를 읽는다.
 */
export async function setPageVisibility(page: Page, state: 'hidden' | 'visible'): Promise<void> {
  await page.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => s === 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
}

/**
 * 시각 검증 스크린샷 — 환경변수 envVar(절대 경로)가 있을 때만 그 아래 `<file>.png` 로 남긴다. 평소 회귀 실행에선 아무것도 하지 않는다.
 * 기능별 env(PRESENCE_SHOTS·REVISION_SHOTS)로 필요한 화면만 골라 찍는다.
 */
export async function envShot(page: Page, envVar: string, file: string): Promise<void> {
  const dir = process.env[envVar]
  if (!dir) return
  await page.screenshot({ path: path.join(dir, `${file}.png`) })
}

/** 노트 접속자 시각 검증(WP-173) — PRESENCE_SHOTS 아래 `<프로젝트>-<name>.png`. */
export function presenceShot(page: Page, name: string): Promise<void> {
  return envShot(page, 'PRESENCE_SHOTS', `${test.info().project.name}-${name}`)
}

/**
 * 첫 연결 실패 시나리오가 오프라인 기준(운영 5초)을 실시간으로 기다리지 않게 줄인다 — goto 전에 호출한다.
 * 웹의 offlineAfterMs() 가 __E2E__ 빌드에서만 이 localStorage 키를 읽는다(page.clock 은 웹소켓 타이머까지 건드려 쓰지 않는다).
 */
// collabStatus.ts 의 OFFLINE_AFTER_STORAGE_KEY 와 같은 값(collabStatus.test.ts 가 값을 지킨다) — e2e 타입 검사는 src 의 __E2E__ 선언을 보지 못해 값을 가져오지 않는다.
const OFFLINE_AFTER_STORAGE_KEY = 'e2e:offlineAfterMs'

export async function shortenOfflineThreshold(page: Page, ms: number): Promise<void> {
  await page.addInitScript(([key, value]) => window.localStorage.setItem(key, value), [OFFLINE_AFTER_STORAGE_KEY, String(ms)] as const)
}
