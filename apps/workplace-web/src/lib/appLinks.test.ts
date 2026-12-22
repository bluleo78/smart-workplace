// 앱 링크 읽기(WP-896) — 같은 호스트의 이슈·노트·파일 경로만 카드 대상으로, 서버와 같은 3개 상한·마크다운 규칙.
import { readFileSync } from 'node:fs'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { shareCardDrivePath } from '@/api/appLinks'
import { driveFolderPath } from '@/lib/appUrl'

import { appLinksOf, appLinkTarget, cardUrls, currentAppHosts, parseAppLink, setPublicAppHost, visibleAppLinks, withoutMarkdownCode } from './appLinks'

// 서버 LinkPreviewDispatcherTest 와 함께 읽는 앱 카드 주소 사례 표(WP-1165) — 두 쪽 경로 문법·자릿수 상한이 어긋나면 한쪽이 실패한다.
const SHARED_TABLE = JSON.parse(
  readFileSync(new URL('../../../workplace-api/src/test/resources/app-links/app-card-urls.json', import.meta.url), 'utf8'),
) as { host: string; cases: { url: string; card: boolean }[] }

const HOST = ['works.example.com']

describe('parseAppLink', () => {
  it('이슈·노트·파일 경로를 종류·id·이동 경로로 읽는다', () => {
    expect(parseAppLink('https://works.example.com/projects/wp/issues/1090', HOST)).toEqual({
      kind: 'ISSUE', to: '/projects/WP/issues/1090', key: 'WP', number: 1090,
    })
    expect(parseAppLink('https://works.example.com/wiki/spaces/3/pages/41', HOST)).toMatchObject({ kind: 'PAGE', pageId: 41, to: '/wiki/spaces/3/pages/41' })
    expect(parseAppLink('https://works.example.com/wiki/open/41', HOST)).toMatchObject({ kind: 'PAGE', pageId: 41, to: '/wiki/open/41' })
    expect(parseAppLink('https://works.example.com/drive/spaces/5?file=77&x=1', HOST)).toMatchObject({ kind: 'FILE', fileId: 77, to: '/drive/spaces/5?file=77' })
  })

  it('🔗 가 복사하는 드라이브 미리보기 주소(?preview)도 파일 카드다 — 이동 경로에 폴더를 남겨 그 파일이 열리게(WP-1235)', () => {
    expect(parseAppLink('https://works.example.com/drive/spaces/5?folderId=3&preview=77', HOST)).toEqual({
      kind: 'FILE', fileId: 77, to: '/drive/spaces/5?folderId=3&preview=77',
    })
    expect(parseAppLink('https://works.example.com/drive/spaces/5?preview=77', HOST)).toMatchObject({ to: '/drive/spaces/5?preview=77' })
    // 첨부 보기(/drive/attachments)의 file:<id> 모양은 드라이브 파일 id 가 아니다.
    expect(parseAppLink('https://works.example.com/drive/spaces/5?preview=file:9', HOST)).toBeNull()
  })

  it('드라이브 폴더 주소(?folderId)는 폴더 카드, 쿼리 없는 공간 주소는 공간 카드다 — 이동 경로는 driveFolderPath(WP-1536)', () => {
    expect(parseAppLink('https://works.example.com/drive/spaces/47?folderId=53', HOST)).toEqual({
      kind: 'FOLDER', spaceId: 47, folderId: 53, to: '/drive/spaces/47?folderId=53',
    })
    // 화면이 읽지 않는 쿼리는 버린다.
    expect(parseAppLink('https://works.example.com/drive/spaces/47?x=1&folderId=53', HOST)).toMatchObject({ to: '/drive/spaces/47?folderId=53' })
    expect(parseAppLink('https://works.example.com/drive/spaces/47', HOST)).toEqual({ kind: 'DRIVE_SPACE', spaceId: 47, to: '/drive/spaces/47' })
    expect(parseAppLink('https://works.example.com/drive/spaces/47/', HOST)).toEqual({ kind: 'DRIVE_SPACE', spaceId: 47, to: '/drive/spaces/47' })
    // 공간 카드는 쿼리가 아예 없을 때만 — 다른 쿼리가 붙으면 원래 링크로 둔다.
    expect(parseAppLink('https://works.example.com/drive/spaces/47?x=1', HOST)).toBeNull()
    expect(parseAppLink('https://works.example.com/drive/spaces/47?folderId=', HOST)).toBeNull()
    // 쿼리는 디코딩해 읽는다(서버도 같게 디코딩한다).
    expect(parseAppLink('https://works.example.com/drive/spaces/47?fol%64erId=%35%33', HOST)).toMatchObject({ kind: 'FOLDER', folderId: 53, to: '/drive/spaces/47?folderId=53' })
  })

  it('파일·미리보기 id 가 있으면 폴더보다 파일 카드가 먼저다(WP-1536)', () => {
    expect(parseAppLink('https://works.example.com/drive/spaces/5?folderId=3&file=77', HOST)).toEqual({
      kind: 'FILE', fileId: 77, to: '/drive/spaces/5?file=77',
    })
    expect(parseAppLink('https://works.example.com/drive/spaces/5?folderId=3&preview=77', HOST)).toMatchObject({ kind: 'FILE', fileId: 77 })
    // 파일·미리보기 값이 id 가 아니면 깨진 파일 링크 — 폴더가 있어도 카드가 아니다. 빈 값은 없는 것과 같다.
    expect(parseAppLink('https://works.example.com/drive/spaces/5?folderId=3&preview=abc', HOST)).toBeNull()
    expect(parseAppLink('https://works.example.com/drive/spaces/5?file=abc&folderId=3', HOST)).toBeNull()
    expect(parseAppLink('https://works.example.com/drive/spaces/5?file=&folderId=3', HOST)).toMatchObject({ kind: 'FOLDER', folderId: 3 })
  })

  it('같은 폴더는 쿼리가 달라도 카드 하나, 폴더와 그 공간은 서로 다른 카드다(WP-1536)', () => {
    const body =
      'https://works.example.com/drive/spaces/5?folderId=3 https://works.example.com/drive/spaces/5?x=1&folderId=3 https://works.example.com/drive/spaces/5'
    expect(appLinksOf(body, HOST).map((l) => l.kind)).toEqual(['FOLDER', 'DRIVE_SPACE'])
  })

  it('메시지·일정·메일 주소는 그 대상 카드다 — 이동 경로에는 화면이 읽는 쿼리만 남긴다(WP-1236)', () => {
    expect(parseAppLink('https://works.example.com/chat/channels/5?message=77&x=1', HOST)).toEqual({
      kind: 'MESSAGE', messageId: 77, to: '/chat/channels/5?message=77',
    })
    // 스레드 답글은 루트(?thread)를 남겨 스레드 칸이 함께 열린다.
    expect(parseAppLink('https://works.example.com/chat/dms/5?message=77&thread=70', HOST)).toEqual({
      kind: 'MESSAGE', messageId: 77, to: '/chat/dms/5?thread=70&message=77',
    })
    expect(parseAppLink('https://works.example.com/calendar?view=week&eventId=42', HOST)).toEqual({
      kind: 'EVENT', eventId: 42, to: '/calendar?eventId=42',
    })
    expect(parseAppLink('https://works.example.com/mail/3?folder=INBOX&messageId=99', HOST)).toEqual({
      kind: 'MAIL', mailId: 99, to: '/mail/3?messageId=99',
    })
  })

  it('코멘트 링크는 이슈 카드이되 누르면 그 코멘트로 간다 — 같은 이슈의 코멘트 둘은 카드 하나(WP-1236)', () => {
    expect(parseAppLink('https://works.example.com/projects/WP/issues/7#comment-12', HOST)).toEqual({
      kind: 'ISSUE', to: '/projects/WP/issues/7', key: 'WP', number: 7, fragment: '#comment-12',
    })
    // 코멘트 조각이 아닌 조각은 버린다.
    expect(parseAppLink('https://works.example.com/projects/WP/issues/7#top', HOST)).toEqual({
      kind: 'ISSUE', to: '/projects/WP/issues/7', key: 'WP', number: 7,
    })
    const body = 'https://works.example.com/projects/WP/issues/7#comment-1 https://works.example.com/projects/WP/issues/7#comment-2'
    expect(appLinksOf(body, HOST)).toHaveLength(1)
  })

  it('드라이브 공유 링크(/s/sl_…)는 공유 카드다 — 이동 경로는 공유 링크 화면, 쿼리·조각은 버린다(WP-1474)', () => {
    expect(parseAppLink('https://works.example.com/s/sl_Ab3?x=1#y', HOST)).toEqual({ kind: 'SHARE', to: '/s/sl_Ab3', token: 'sl_Ab3' })
    // 토큰 글자 수 경계 — sl_ 뒤 64자까지(서버 CapabilityTokens.SHARE_LINK_TOKEN 과 같다).
    const max = `sl_${'a'.repeat(64)}`
    expect(parseAppLink(`https://works.example.com/s/${max}`, HOST)).toMatchObject({ kind: 'SHARE', token: max })
    expect(parseAppLink(`https://works.example.com/s/sl_${'a'.repeat(65)}`, HOST)).toBeNull()
    // 다른 접두(공개 노트 공유 등)·하위 경로는 아니다.
    expect(parseAppLink('https://works.example.com/s/ws_abc', HOST)).toBeNull()
    expect(parseAppLink('https://works.example.com/s/sl_abc/download', HOST)).toBeNull()
  })

  it('같은 공유 링크가 두 번 나와도(쿼리만 다름) 카드 하나다(WP-1474)', () => {
    const body = 'https://works.example.com/s/sl_abc https://works.example.com/s/sl_abc?from=mail https://works.example.com/s/sl_xyz'
    expect(appLinksOf(body, HOST).map((l) => l.to)).toEqual(['/s/sl_abc', '/s/sl_xyz'])
  })

  it('호스트는 대소문자·포트와 무관하게 같으면 앱 링크다', () => {
    expect(parseAppLink('http://WORKS.example.com:8443/wiki/open/1', HOST)).toMatchObject({ kind: 'PAGE', pageId: 1 })
  })

  it.each([
    ['다른 호스트', 'https://evil.example.com/projects/WP/issues/1'],
    ['하위 도메인', 'https://a.works.example.com/projects/WP/issues/1'],
    ['앱 화면이 아닌 경로', 'https://works.example.com/settings/profile'],
    ['이슈 번호가 숫자가 아님', 'https://works.example.com/projects/WP/issues/abc'],
    ['이슈 하위 경로', 'https://works.example.com/projects/WP/issues/1/edit'],
    ['id 가 아닌 파일 쿼리', 'https://works.example.com/drive/spaces/5?file=x'],
    ['id 가 아닌 폴더 쿼리', 'https://works.example.com/drive/spaces/5?folderId=abc'],
    ['쿼리가 붙은 드라이브 공간', 'https://works.example.com/drive/spaces/5?view=grid'],
    ['노트 스페이스만', 'https://works.example.com/wiki/spaces/3'],
    ['URL 이 아님', 'works.example.com/projects/WP/issues/1'],
  ])('%s 은(는) 앱 링크가 아니다', (_name, href) => {
    expect(parseAppLink(href, HOST)).toBeNull()
  })
})

describe('게시판 글 링크(WP-3168)', () => {
  it('글 주소는 글 id 를 읽고 이동 경로에는 쿼리·조각을 남기지 않는다', () => {
    expect(parseAppLink('https://works.example.com/board/posts/12?from=chat#top', HOST)).toEqual({
      kind: 'BOARD_POST', to: '/board/posts/12', postId: 12,
    })
  })

  it('수정 화면 주소는 카드가 아니고, 같은 글은 카드 하나다', () => {
    expect(parseAppLink('https://works.example.com/board/posts/12/edit', HOST)).toBeNull()
    const body = 'https://works.example.com/board/posts/12 https://works.example.com/board/posts/12?a=1'
    expect(appLinksOf(body, HOST).map((l) => appLinkTarget(l))).toEqual(['BOARD_POST:12'])
  })
})

describe('서버와 같은 사례 표', () => {
  it.each(SHARED_TABLE.cases)('$url → 앱 카드 $card', ({ url, card }) => {
    expect(parseAppLink(url, [SHARED_TABLE.host]) !== null).toBe(card)
  })

  it('읽은 id 는 주소의 숫자와 같다 — 상한(노트·파일 15자리)까지 Number 로 바꿔도 값이 바뀌지 않는다', () => {
    expect(parseAppLink('http://localhost/wiki/open/999999999999999', ['localhost'])).toMatchObject({ pageId: 999999999999999 })
    expect(parseAppLink('http://localhost/drive/spaces/1?file=999999999999999', ['localhost'])).toMatchObject({ fileId: 999999999999999 })
    expect(parseAppLink('http://localhost/projects/WP/issues/999999999', ['localhost'])).toMatchObject({ number: 999999999 })
  })
})

describe('cardUrls · appLinksOf', () => {
  it('서버처럼 본문 앞 3개 링크 안에서만 고르고, 같은 대상은 카드 하나', () => {
    const body = [
      'https://works.example.com/projects/WP/issues/1',
      'https://works.example.com/projects/WP/issues/1.',
      'https://other.example.com/a',
      'https://works.example.com/wiki/open/9',
      'https://works.example.com/wiki/open/8',
    ].join(' ')
    // 끝 마침표는 빼고 읽어 처음 둘이 같은 URL — 남은 앞 3개는 이슈·외부·노트9.
    expect(cardUrls(body)).toEqual([
      'https://works.example.com/projects/WP/issues/1',
      'https://other.example.com/a',
      'https://works.example.com/wiki/open/9',
    ])
    expect(appLinksOf(body, HOST).map((l) => l.to)).toEqual(['/projects/WP/issues/1', '/wiki/open/9'])
  })

  it('경로가 달라도 같은 노트면 카드 하나 — 앞에 나온 링크를 쓴다', () => {
    const body = 'https://works.example.com/wiki/open/5 https://works.example.com/wiki/spaces/1/pages/5'
    expect(appLinksOf(body, HOST)).toEqual([{ kind: 'PAGE', pageId: 5, to: '/wiki/open/5' }])
  })

  it('마크다운 링크는 주소만 본다', () => {
    expect(appLinksOf('[릴리스 이슈](https://works.example.com/projects/WP/issues/7) 확인', HOST)).toMatchObject([{ kind: 'ISSUE', number: 7 }])
  })
})

describe('공개 웹 주소 호스트(WP-1165)', () => {
  // 내부 주소(사설 IP)로 접속한 화면 — 서버의 공개 웹 주소 호스트와 다르다.
  beforeEach(() => vi.stubGlobal('window', { location: { hostname: '10.0.0.5' } }))
  afterEach(() => {
    setPublicAppHost(undefined)
    vi.unstubAllGlobals()
  })

  it('내부 호스트로 접속해도 서버가 알려 준 공개 호스트의 링크는 앱 카드다', () => {
    const body = 'https://works.example.com/projects/WP/issues/1'
    // 공개 호스트를 받기 전에는 남의 주소로 본다(그런데 서버는 OG 미리보기를 빼 아무것도 나오지 않던 경우).
    expect(visibleAppLinks({ body })).toEqual([])
    setPublicAppHost('Works.Example.com')
    expect(currentAppHosts()).toEqual(['10.0.0.5', 'works.example.com'])
    expect(visibleAppLinks({ body })).toMatchObject([{ kind: 'ISSUE', key: 'WP', number: 1 }])
    // 지금 호스트의 링크도 그대로 카드다.
    expect(visibleAppLinks({ body: 'http://10.0.0.5:6173/wiki/open/3' })).toMatchObject([{ kind: 'PAGE', pageId: 3 }])
  })

  it('서버 설정이 비었으면(null) 지금 호스트만 본다', () => {
    setPublicAppHost(null)
    expect(currentAppHosts()).toEqual(['10.0.0.5'])
  })

  it('공개 호스트가 지금 호스트와 같으면 하나만 둔다', () => {
    setPublicAppHost('10.0.0.5')
    expect(currentAppHosts()).toEqual(['10.0.0.5'])
  })
})

describe('withoutMarkdownCode(WP-1235)', () => {
  const u = (n: number) => `https://app.example/projects/WP/issues/${n}`

  it('닫힌 ``` · ~~~ 펜스와 인라인 코드 안 주소는 지우고, 밖의 주소는 남긴다', () => {
    const body = ['보세요 ' + u(1), '```ts', u(2), '```', '~~~', u(3), '~~~', `인라인 \`${u(4)}\` 과 \`\`${u(5)}\`\``, u(6)].join('\n')
    expect(cardUrls(withoutMarkdownCode(body))).toEqual([u(1), u(6)])
  })

  it('닫히지 않은 펜스는 끝까지 코드다', () => {
    expect(cardUrls(withoutMarkdownCode(`${u(1)}\n\`\`\`\n${u(2)}\n${u(3)}`))).toEqual([u(1)])
  })

  it('여는 펜스보다 짧은 줄이나 다른 글자는 닫지 않는다', () => {
    expect(cardUrls(withoutMarkdownCode(`\`\`\`\`\n\`\`\`\n${u(1)}\n~~~~\n\`\`\`\`\n${u(2)}`))).toEqual([u(2)])
  })

  it('코드를 거른 뒤 앞에서 3개까지 — 코드 안 주소가 자리를 차지하지 않는다', () => {
    const body = [`\`${u(1)}\``, u(2), u(3), u(4), u(5)].join(' ')
    expect(cardUrls(withoutMarkdownCode(body))).toEqual([u(2), u(3), u(4)])
  })
})

// 폴더 공유 링크 카드의 드라이브 이동 경로(WP-1538) — 공간 구성원이면 폴더로, 링크로 여는 카드는 드라이브 경로가 없다.
describe('shareCardDrivePath — 폴더 공유(WP-1538)', () => {
  it('폴더 MEMBER 카드는 드라이브 폴더 경로', () => {
    expect(shareCardDrivePath({ kind: 'SHARE', shareTarget: 'FOLDER', shareState: 'MEMBER', driveSpaceId: 3, driveFolderId: 20, title: '견적' })).toBe(
      driveFolderPath(3, 20),
    )
  })

  it('폴더 OPEN·PASSWORD 카드는 드라이브 경로가 없다', () => {
    expect(shareCardDrivePath({ kind: 'SHARE', shareTarget: 'FOLDER', shareState: 'OPEN', title: '견적' })).toBeNull()
    expect(shareCardDrivePath({ kind: 'SHARE', shareTarget: 'FOLDER', shareState: 'PASSWORD', title: 'x' })).toBeNull()
  })
})
