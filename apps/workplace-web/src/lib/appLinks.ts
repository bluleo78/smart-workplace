// 채팅 본문의 우리 앱 링크 읽기(WP-896) — 같은 호스트의 이슈·노트·드라이브 파일·폴더·공간(WP-1536)·드라이브 공유 링크(/s/sl_…, WP-1474)·게시판 글(WP-3168) 주소를 종류·id 로 바꾼다. DOM 비의존 순수 함수.
// 카드는 서버가 보는 사람 권한으로 채우고(/api/v1/app-links), 여기서는 어느 링크가 앱 링크인지와 앱 안 이동 경로만 정한다.
import { calendarEventPath, chatMessagePath, driveFolderPath, issuePath, mailMessagePath } from '@/lib/appUrl'
import { boardPostPath } from '@/lib/boardPaths'
import { commentIdFromHash } from '@/lib/issueCommentLink'
import { CHAT_LINK_RULES, splitLinks } from '@/lib/textLinks'
import { PROJECT_KEY_RE } from '@/lib/validations/project'

/** 본문 앞에서 카드를 만드는 최대 링크 수 — 서버 LinkUrlExtractor.MAX_PREVIEWS 와 같다(OG 카드와 합쳐 3장 이하). */
export const MAX_LINK_CARDS = 3

export type AppLink =
  // fragment — 코멘트 링크의 조각(#comment-<id>). 채팅 카드를 누르면 to 뒤에 붙여 그 코멘트로 간다.
  | { kind: 'ISSUE'; to: string; key: string; number: number; fragment?: string }
  | { kind: 'PAGE'; to: string; pageId: number }
  | { kind: 'FILE'; to: string; fileId: number }
  // 드라이브 폴더(?folderId=)와 공간 첫 화면(/drive/spaces/{id}, WP-1536) — 카드는 서버가 보는 사람 권한으로 이름을 채운다.
  | { kind: 'FOLDER'; to: string; spaceId: number; folderId: number }
  | { kind: 'DRIVE_SPACE'; to: string; spaceId: number }
  | { kind: 'MESSAGE'; to: string; messageId: number }
  | { kind: 'EVENT'; to: string; eventId: number }
  | { kind: 'MAIL'; to: string; mailId: number }
  // 드라이브 공유 링크(WP-1474) — to 는 공유 링크 화면(/s/<token>). 카드를 받은 뒤 구성원이면 드라이브의 그 파일로 간다(AppLinkCard).
  | { kind: 'SHARE'; to: string; token: string }
  // 게시판 글(WP-3168) — /board/posts/{id}.
  | { kind: 'BOARD_POST'; to: string; postId: number }

/** 앱 링크 종류의 화면 이름 — 채팅 카드와 노트 칩이 같은 말을 쓴다. */
export const APP_LINK_KIND_LABEL: Record<AppLink['kind'], string> = {
  ISSUE: '이슈',
  PAGE: '노트',
  FILE: '파일',
  // 볼 수 없으면 「볼 수 없는 폴더입니다」·「볼 수 없는 드라이브입니다」(WP-1536).
  FOLDER: '폴더',
  DRIVE_SPACE: '드라이브',
  MESSAGE: '메시지',
  EVENT: '일정',
  MAIL: '메일',
  // 다른 워크스페이스 사람이 내부 공유 링크를 보면 「볼 수 없는 파일입니다」(설계 문서 3장).
  SHARE: '파일',
  // 볼 수 없으면 「볼 수 없는 글입니다」(WP-3168).
  BOARD_POST: '글',
}

// 마크다운 링크 [글](url) — 서버 LinkUrlExtractor.MD_LINK 와 같은 모양. 주소만 남겨 글 쪽 URL 과 한 토큰으로 붙지 않게 한다.
const MD_LINK = /\[[^\]\n]*\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g

// id 자릿수 상한(WP-1165) — 서버 AppLinkUrl 의 ISSUE_NUMBER·ID 와 같다. 넘는 주소는 앱 링크가 아니다(서버도 OG 미리보기를 만든다).
//   - 이슈 번호는 서버가 int 로 받으므로 9자리까지(2^31 아래)
//   - 노트·파일 id 는 Number() 로 바꿔도 값이 그대로인 15자리까지(2^53 아래)
const ISSUE_NUMBER = /^[1-9][0-9]{0,8}$/
const ID = /^[1-9][0-9]{0,14}$/
// 드라이브 공유 링크 토큰(WP-1474) — CapabilityTokens.generate("sl_") 의 sl_ + base62. 서버 CapabilityTokens.SHARE_LINK_TOKEN 과 같다.
const SHARE_TOKEN = /^sl_[0-9A-Za-z]{1,64}$/

/** 본문에서 카드 대상 URL(href)을 나온 순서대로, 중복 없이 최대 3개 — 서버가 미리보기를 고르는 규칙과 같다. */
export function cardUrls(body: string): string[] {
  const text = body.replace(MD_LINK, (_m, url: string) => ` ${url} `)
  const out: string[] = []
  for (const seg of splitLinks(text, CHAT_LINK_RULES)) {
    if (seg.type !== 'link' || out.includes(seg.href)) continue
    out.push(seg.href)
    if (out.length === MAX_LINK_CARDS) break
  }
  return out
}

/**
 * 마크다운의 코드(닫힌 펜스 블록 ```·~~~, 인라인 `코드`)를 공백으로 지운다 — 코드 안 주소가 카드가 되지 않게(이슈 댓글, WP-1235).
 * 댓글은 GFM(MarkdownMessage)으로 그려 ~~~ 펜스도 코드다. 닫히지 않은 펜스는 GFM 처럼 끝까지 코드로 본다.
 * 들여쓴(4칸) 코드 블록은 보지 않는다 — 목록 안 들여쓰기와 구별하려면 파서가 필요해, 드문 경우는 카드가 생겨도 둔다.
 */
export function withoutMarkdownCode(body: string): string {
  const lines = body.split('\n')
  const out: string[] = []
  let fence: { char: string; len: number } | null = null
  for (const line of lines) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      // 닫는 펜스 — 같은 글자로 여는 펜스 이상 길이, 뒤에는 공백만.
      if (m && m[1][0] === fence.char && m[1].length >= fence.len && line.slice(m[0].length).trim() === '') fence = null
      out.push('')
      continue
    }
    // 여는 ``` 펜스의 정보 문자열에는 ` 가 올 수 없다(GFM) — 그런 줄은 인라인 코드로 본다.
    if (m && !(m[1][0] === '`' && line.slice(m[0].length).includes('`'))) {
      fence = { char: m[1][0], len: m[1].length }
      out.push('')
      continue
    }
    out.push(line)
  }
  // 인라인 코드 — 같은 길이의 백틱 줄로 닫힌 구간(줄을 넘을 수 있다).
  return out.join('\n').replace(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, ' ')
}

/** 우리 앱 호스트들(소문자) — 지금 접속한 호스트 + 서버가 알려 준 공개 웹 주소 호스트(WP-1165). */
export type AppHosts = readonly string[]

// 빈 호스트(file: 주소 등)는 어떤 앱 호스트와도 같지 않다.
function isAppHost(hostname: string, appHosts: AppHosts): boolean {
  const h = hostname.toLowerCase()
  return h !== '' && appHosts.includes(h)
}

/**
 * URL 하나를 앱 링크로 읽는다. 경로 문법은 서버 AppLinkUrl.parse 와 같아야 한다 — 두 쪽 테스트가 같은 사례 표
 * (workplace-api 의 test/resources/app-links/app-card-urls.json)를 읽어 어긋나면 실패한다. 호스트가 appHosts 와 같고(포트 무관 — 서버의 OG 제외와 같은 기준) 경로가 이슈·노트·파일 화면일 때만.
 *   - /projects/{KEY}/issues/{n}
 *   - /wiki/spaces/{spaceId}/pages/{id} · /wiki/open/{id}
 *   - /drive/spaces/{spaceId}?file={id} · /drive/spaces/{spaceId}?preview={id}(드라이브 미리보기, WP-1235)
 *   - /drive/spaces/{spaceId}?folderId={id}(폴더) · /drive/spaces/{spaceId}(공간 첫 화면 — 쿼리가 아예 없을 때만, WP-1536).
 *     우선순위는 파일(file → preview) → 폴더 → 공간. 빈 값(?file·?file=)은 없는 것과 같고, file·preview 가 id 가 아닌 값이면
 *     폴더가 있어도 카드가 아니다(깨진 파일 링크를 폴더 카드로 바꾸지 않게). 쿼리는 URLSearchParams 로 디코딩해 읽는다 — 서버도 같게 디코딩한다
 *   - /chat/channels/{id}?message={id} · /chat/dms/{id}?message={id}(스레드 답글은 &thread={rootId} 도) · /calendar?eventId={id}
 *     · /mail/{accountId}?messageId={id}(WP-1236) — 쿼리가 없으면 대화·캘린더·메일함 화면이라 카드가 아니다
 *   - /s/{sl_토큰}(드라이브 공유 링크, WP-1474) — 정확히 세그먼트 2개, 쿼리·조각은 무시
 *   - /board/posts/{id}(게시판 글, WP-3168) — 정확히 세그먼트 3개, 쿼리·조각은 무시. 수정 화면(/edit)은 카드가 아니다
 */
export function parseAppLink(href: string, appHosts: AppHosts): AppLink | null {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  if (!isAppHost(url.hostname, appHosts)) return null
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts.length === 4 && parts[0] === 'projects' && parts[2] === 'issues' && ISSUE_NUMBER.test(parts[3])) {
    const key = parts[1].toUpperCase()
    if (!PROJECT_KEY_RE.test(key)) return null
    // ISSUE_NUMBER 가 0 으로 시작하는 번호를 막으므로 Number 로 바꿔도 주소 글자는 같다.
    const number = Number(parts[3])
    // 코멘트 링크(#comment-<id>, WP-1175)는 카드를 눌렀을 때 그 코멘트로 가도록 조각을 따로 든다(WP-1236).
    // to 는 대상 경로 그대로 둔다 — 노트 칩이 to 를 카드 캐시 키로 쓰고 조각은 스스로 덧붙인다(wikiAppLinkChips).
    const comment = commentIdFromHash(url.hash)
    return comment == null
      ? { kind: 'ISSUE', to: issuePath(key, number), key, number }
      : { kind: 'ISSUE', to: issuePath(key, number), key, number, fragment: `#comment-${comment}` }
  }
  if (parts[0] === 'wiki') {
    const spacePage = parts.length === 5 && parts[1] === 'spaces' && ID.test(parts[2]) && parts[3] === 'pages' && ID.test(parts[4])
    const open = parts.length === 3 && parts[1] === 'open' && ID.test(parts[2])
    if (spacePage || open) {
      const pageId = Number(parts[parts.length - 1])
      return { kind: 'PAGE', to: url.pathname, pageId }
    }
    return null
  }
  if (parts.length === 3 && parts[0] === 'drive' && parts[1] === 'spaces' && ID.test(parts[2])) {
    const file = url.searchParams.get('file')
    if (file && ID.test(file)) return { kind: 'FILE', to: `/drive/spaces/${parts[2]}?file=${file}`, fileId: Number(file) }
    // 드라이브 미리보기 주소(WP-1235) — 🔗·⇧⌘, 가 복사하는 파일 링크(driveFilePath)다. 드라이브 화면은 지금 폴더 목록에서
    // 미리볼 파일을 찾으므로, 이동 경로에 폴더(folderId)를 그대로 남겨야 눌렀을 때 그 파일이 열린다.
    const preview = url.searchParams.get('preview')
    if (preview && ID.test(preview)) {
      const folder = url.searchParams.get('folderId')
      const folderQs = folder && ID.test(folder) ? `folderId=${folder}&` : ''
      return { kind: 'FILE', to: `/drive/spaces/${parts[2]}?${folderQs}preview=${preview}`, fileId: Number(preview) }
    }
    // 파일·미리보기 값이 있는데 id 가 아니면 깨진 파일 링크다 — 폴더·공간 카드로 바꾸지 않는다. 빈 값('')은 없는 것과 같다
    // (URLSearchParams 는 「?file」·「?file=」을 모두 '' 로 읽어, 서버 AppLinkUrl.driveSpaceKind 도 값이 비었는지로 본다).
    if (file || preview) return null
    // 폴더 링크(WP-1536) — 이동 경로는 드라이브가 읽는 폴더 쿼리만 남긴다(driveFolderPath).
    const spaceId = Number(parts[2])
    const folder = url.searchParams.get('folderId')
    if (folder) return ID.test(folder) ? { kind: 'FOLDER', to: driveFolderPath(spaceId, Number(folder)), spaceId, folderId: Number(folder) } : null
    // 공간 첫 화면(WP-1536) — 쿼리가 아예 없을 때만. 다른 쿼리가 붙은 주소는 무엇을 가리키는지 몰라 원래 링크로 둔다.
    return url.search === '' ? { kind: 'DRIVE_SPACE', to: driveFolderPath(spaceId, null), spaceId } : null
  }
  // 메시지·일정·메일(WP-1236) — 이동 경로는 화면이 읽는 쿼리만 남긴다(다른 쿼리는 버린다).
  const q = (name: string) => {
    const v = url.searchParams.get(name)
    return v && ID.test(v) ? v : null
  }
  if (parts.length === 3 && parts[0] === 'chat' && (parts[1] === 'channels' || parts[1] === 'dms') && ID.test(parts[2])) {
    const message = q('message')
    if (!message) return null
    const thread = q('thread')
    const to = chatMessagePath({ channelId: Number(parts[2]), dm: parts[1] === 'dms', messageId: Number(message), threadRootId: thread ? Number(thread) : null })
    return { kind: 'MESSAGE', to, messageId: Number(message) }
  }
  if (parts.length === 1 && parts[0] === 'calendar') {
    const event = q('eventId')
    return event ? { kind: 'EVENT', to: calendarEventPath(Number(event)), eventId: Number(event) } : null
  }
  if (parts.length === 2 && parts[0] === 'mail' && ID.test(parts[1])) {
    const mail = q('messageId')
    return mail ? { kind: 'MAIL', to: mailMessagePath(Number(parts[1]), Number(mail)), mailId: Number(mail) } : null
  }
  // 드라이브 공유 링크(WP-1474) — 이동 경로는 공유 링크 화면 그대로(쿼리·조각은 버린다).
  if (parts.length === 2 && parts[0] === 's' && SHARE_TOKEN.test(parts[1])) {
    return { kind: 'SHARE', to: `/s/${parts[1]}`, token: parts[1] }
  }
  // 게시판 글(WP-3168) — 이동 경로는 글 화면 그대로(쿼리·조각은 버린다).
  if (parts.length === 3 && parts[0] === 'board' && parts[1] === 'posts' && ID.test(parts[2])) {
    const postId = Number(parts[2])
    return { kind: 'BOARD_POST', to: boardPostPath(postId), postId }
  }
  return null
}

// 최근 읽은 본문의 결과 — 메시지 행·작업 시트 판정이 렌더마다 같은 본문을 다시 읽지 않게. 넘치면 통째로 비운다.
const cache = new Map<string, AppLink[]>()
const CACHE_LIMIT = 500

/** 본문의 앱 링크(카드 대상 3개 안에서) — 같은 대상이 두 번 나와도 카드는 하나. 같은 (호스트, 본문)은 같은 배열을 돌려준다. */
export function appLinksOf(body: string, appHosts: AppHosts): AppLink[] {
  const key = `${appHosts.join(' ')}\n${body}`
  const hit = cache.get(key)
  if (hit) return hit
  const out = readAppLinks(body, appHosts)
  if (cache.size >= CACHE_LIMIT) cache.clear()
  cache.set(key, out)
  return out
}

/** 링크가 가리키는 대상 — 경로가 달라도(/wiki/open/{id} 와 /wiki/spaces/{s}/pages/{id}) 같은 대상이면 같은 값(WP-1165). */
export function appLinkTarget(link: AppLink): string {
  if (link.kind === 'ISSUE') return `ISSUE:${link.key}-${link.number}`
  switch (link.kind) {
    case 'PAGE':
      return `PAGE:${link.pageId}`
    case 'FILE':
      return `FILE:${link.fileId}`
    case 'FOLDER':
      return `FOLDER:${link.folderId}`
    case 'DRIVE_SPACE':
      return `DRIVE_SPACE:${link.spaceId}`
    case 'MESSAGE':
      return `MESSAGE:${link.messageId}`
    case 'EVENT':
      return `EVENT:${link.eventId}`
    case 'MAIL':
      return `MAIL:${link.mailId}`
    case 'SHARE':
      return `SHARE:${link.token}`
    case 'BOARD_POST':
      return `BOARD_POST:${link.postId}`
  }
}

function readAppLinks(body: string, appHosts: AppHosts): AppLink[] {
  const out: AppLink[] = []
  const seen = new Set<string>()
  for (const href of cardUrls(body)) {
    const link = parseAppLink(href, appHosts)
    // 같은 대상은 카드 하나 — 경로가 아니라 대상으로 거른다.
    if (!link) continue
    const target = appLinkTarget(link)
    if (seen.has(target)) continue
    seen.add(target)
    out.push(link)
  }
  return out
}

// 서버가 알려 준 공개 웹 주소 호스트(GET /app-links/config) — 받기 전이면 undefined, 서버 설정이 비었으면 null.
let publicAppHost: string | null | undefined
// 메일 작성창의 호스트 목록(useSyncExternalStore 스냅샷) — undefined 면 받기 전이라 지금 호스트를 본다. setPublicAppHost 만 바꾼다.
let mailHostsSnapshot: readonly string[] | undefined
let hostsSnapshot: readonly string[] | null = null
let hostsSnapshotHere = ''
const hostListeners = new Set<() => void>()

/** 공개 웹 주소 호스트를 정한다 — 앱 시작 때 설정을 받은 뒤 한 번(useAppLinkConfig). 바뀌면 구독한 행이 다시 그린다. */
export function setPublicAppHost(host: string | null | undefined): void {
  const next = host === undefined ? undefined : host?.toLowerCase() || null
  if (next === publicAppHost) return
  publicAppHost = next
  mailHostsSnapshot = next === undefined ? undefined : next ? [next] : []
  hostsSnapshot = null
  hostListeners.forEach((l) => l())
}

/** 앱 호스트가 바뀌는 것을 구독한다(useSyncExternalStore 용). */
export function subscribeAppHosts(listener: () => void): () => void {
  hostListeners.add(listener)
  return () => hostListeners.delete(listener)
}

/** 지금 우리 앱 주소로 보는 호스트들 — 지금 화면의 호스트와 공개 웹 주소 호스트(둘이 같으면 하나). 바뀌지 않으면 같은 배열. */
export function currentAppHosts(): readonly string[] {
  const here = typeof window === 'undefined' ? '' : window.location.hostname.toLowerCase()
  // 같은 값이면 같은 배열 — useSyncExternalStore 스냅샷·appLinksOf 캐시가 렌더마다 바뀌지 않게. 지금 호스트가 바뀌면(테스트) 다시 만든다.
  if (!hostsSnapshot || hostsSnapshotHere !== here) {
    hostsSnapshotHere = here
    // 창이 없으면(노드 테스트 등) 지금 호스트는 없다 — 빈 값은 넣지 않는다.
    hostsSnapshot = [...new Set([here, publicAppHost ?? ''])].filter(Boolean)
  }
  return hostsSnapshot
}

/**
 * 메일 작성창이 앱 주소로 보는 호스트(WP-3173). 서버(MailAppLinkRenderer)는 공개 웹 주소 호스트의 링크만 바꾸므로 공개 호스트가 있으면 그것만 본다
 * — 내부 주소를 칩으로 보이면 받는 사람용으로 바뀌는 것처럼 보인다. 서버에 공개 웹 주소가 없으면 서버가 받는 사람용 「열기」 링크로 바꾸지 않으므로 빈 목록(칩 없음,
 * 표식 링크의 글자를 주소로 덮는 것은 그대로다),
 * 설정을 아직 모르면 currentAppHosts(지금 호스트)와 같다.
 */
export function mailAppHosts(): readonly string[] {
  return mailHostsSnapshot ?? currentAppHosts()
}

/** 화면에 그릴 앱 링크 — 지운 메시지·작성자가 미리보기를 지운 메시지는 없다. 메시지 행과 작업 시트가 같은 규칙을 쓴다. */
export function visibleAppLinks(
  m: { body: string; deleted?: boolean; linkPreviewsDismissed?: boolean },
  appHosts: AppHosts = currentAppHosts(),
): AppLink[] {
  return m.deleted || m.linkPreviewsDismissed ? [] : appLinksOf(m.body, appHosts)
}
