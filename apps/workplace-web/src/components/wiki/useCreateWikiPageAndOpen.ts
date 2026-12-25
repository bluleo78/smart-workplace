import { useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'

import { wikiApi } from '../../api/wiki'
import { useCreateHtmlPage, useCreatePage } from '../../hooks/queries/useWikiMutations'
import { WIKI_TITLE_MAX } from '../../lib/wikiLimits'
import { htmlDocumentTitleForFile, rejectOversizedHtmlSource } from './html-document/wikiHtmlDocument'
import { convertHtmlToWiki, htmlFileBaseName } from './wikiHtmlImport'
import { htmlImportNotice, readHtmlFile } from './wikiHtmlImportInsert'
import { useWikiRoutes } from './WikiRoutesContext'


/**
 * 빈 페이지를 만들고 바로 연다 — 사이드바 ＋(루트·하위), 데스크톱 본문 빈 상태, 모바일 빈 목록(WP-179)이 공유.
 * withAiDraft=true 면 라우터 state 로 표식을 넘겨, WikiEditor 가 마운트 직후 AI 초안 토픽 입력을 띄운다
 * (#733 — 초안 작성이 가장 유효한 순간이 새 페이지다).
 *
 * createFromHtml(WP-1241) — HTML 파일을 노트로 바꿔 새 페이지로 만든다. 제목은 변환 제목(<title>·첫 h1), 없으면 파일 이름.
 * 본문은 만든 직후 그 응답 version 으로 심는다(wikiApi.seedPageBody — AI 쓰기와 같은 서버 경로라 동기화 문서에 바로 들어간다). 그래서
 * 페이지를 열면 본문이 이미 동기화돼 있다. 심기가 실패해도 페이지는 있으므로 알리고 그대로 연다(제목만 있는 노트).
 *
 * createHtmlDocument(WP-1307) — 「HTML 문서」 페이지(원본 HTML 을 블록으로 바꾸지 않고 그대로 보관)를 만들고 연다. 빈 문서는 html "".
 * createHtmlDocumentFromFile — 고른 파일 원본으로 만든다. 제목은 <title>, 없으면 파일 이름. 크기(5MB)는 파일 선택기(WikiHtmlFileInput)가 이미 걸렀다.
 */
export function useCreateWikiPageAndOpen(spaceId: number | null) {
  const createPage = useCreatePage(spaceId ?? 0)
  const navigate = useNavigate()
  const routes = useWikiRoutes()
  // 같은 틱 중복 호출 가드(WP-2893) — isPending 은 렌더 값이라 두 번째 클릭이 들어오는 시점엔 아직 false 다.
  // 레퍼런스로 잡아 두 번째 dispatch 가 mutateAsync 까지 못 가게 막는다(＋ 단추의 createPending 판정은 re-render 후에야 반영된다).
  const creatingRef = useRef(false)
  const create = async (parentId: number | null, withAiDraft = false) => {
    if (spaceId == null) return
    if (creatingRef.current) return // 진행 중 — 더블클릭 등 같은 틱 중복 요청은 받지 않는다.
    creatingRef.current = true
    try {
      // 실제 저장값은 빈 문자열 — "제목 없음"은 표시용 폴백일 뿐 초기 상태 값이 아니다.
      const created = await createPage.mutateAsync({ parentId, title: '' })
      navigate(routes.pagePath(spaceId, created.id), {
        state: withAiDraft ? { wikiAiDraft: true } : undefined,
      })
    } finally {
      // 성공·실패 모두 해제한다 — 실패(400 등) 뒤에도 다음 시도가 살아나게(finally).
      creatingRef.current = false
    }
  }
  const createFromHtml = async (parentId: number | null, file: File) => {
    if (spaceId == null) return
    const html = await readHtmlFile(file)
    if (html == null) return
    const result = convertHtmlToWiki(html, { stripTitleHeading: true })
    const title = (result.title ?? htmlFileBaseName(file.name)).slice(0, WIKI_TITLE_MAX) // <title> 이 더 길면 잘라 400 을 피한다
    // 만들기 실패는 useCreatePage 의 onError 가 알린다 — 여기서는 멈추기만 한다.
    const created = await createPage.mutateAsync({ parentId, title }).catch(() => null)
    if (!created) return
    if (result.markdown.trim()) {
      try {
        await wikiApi.seedPageBody(created.id, result.markdown, created.version)
        const notice = htmlImportNotice(result)
        if (notice) toast.warning(notice)
      } catch {
        toast.error('HTML 파일 내용을 넣지 못했습니다 — 제목만 있는 노트를 열었습니다.')
      }
    }
    navigate(routes.pagePath(spaceId, created.id))
  }
  const createHtmlPage = useCreateHtmlPage(spaceId ?? 0)
  const createHtmlDocument = async (parentId: number | null, doc: { title: string; html: string }): Promise<boolean> => {
    if (spaceId == null || rejectOversizedHtmlSource(doc.html)) return false
    // 만들기 실패(413 등)는 useCreateHtmlPage 의 onError 가 서버 문구로 알린다.
    const created = await createHtmlPage.mutateAsync({ parentId, title: doc.title, html: doc.html }).catch(() => null)
    if (!created) return false
    navigate(routes.pagePath(spaceId, created.id))
    return true
  }
  const createHtmlDocumentFromFile = async (parentId: number | null, file: File) => {
    const html = await readHtmlFile(file)
    if (html == null) return
    await createHtmlDocument(parentId, { title: htmlDocumentTitleForFile(html, file.name), html })
  }
  return {
    create,
    createFromHtml,
    createHtmlDocument,
    createHtmlDocumentFromFile,
    isPending: createPage.isPending || createHtmlPage.isPending,
  }
}
