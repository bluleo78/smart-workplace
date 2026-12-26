import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query'
import { useDeferredValue } from 'react'
import { toast } from 'sonner'

import { wikiApi } from '../../api/wiki'
import { subtreeIds } from '../../components/wiki/wikiMoveTargets'
import { extractApiErrorCode, handleApiError, isVersionConflictError } from '../../lib/api-error'
import { saveLatestOnly } from '../../lib/saveLatestOnly'
import { EDIT_LOCKED_REASON, PAGE_EDIT_LOCKED_CODE } from '../../lib/wiki/editLock'
import type { WikiMovePreview, WikiPageDetail, WikiPageSummary, WikiShareResolved, WikiSpace } from '../../types/wiki'
import { useAuth } from '../useAuth'
import { invalidateSubtreeDetails, onOwnWikiTitleSaved } from '../useWikiStream'
import { dropInactiveWikiPage, wikiKeys, wikiPageKey } from './wikiKeys'

export function useCreatePage(spaceId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ parentId, title }: { parentId: number | null; title: string }) =>
      wikiApi.createPage(spaceId, parentId, title).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: wikiKeys.tree(spaceId) }),
    // #758: 생성도 parentId 를 검증하게 되면서 400 이 처음으로 가능해졌다 — onError 가 없으면 조용히 실패한다.
    onError: (e) => handleApiError(e, '페이지를 만들 수 없습니다'),
  })
}

/** 「HTML 문서」 만들기(WP-1307) — 원본 HTML 을 그대로 보관하는 새 페이지. 만들면 트리를 다시 받는다. 413(5MB 초과)은 서버 문구로 알린다. */
export function useCreateHtmlPage(spaceId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (req: { parentId: number | null; title: string; html: string }) =>
      wikiApi.createHtmlPage(spaceId, req).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: wikiKeys.tree(spaceId) }),
    onError: (e) => handleApiError(e, 'HTML 문서를 만들 수 없습니다'),
  })
}

/** 409 일 때 보이는 문구 — 다른 사람이 먼저 저장해 기준 version 이 낡았다. */
export const HTML_SAVE_CONFLICT_MESSAGE =
  '다른 사람이 먼저 저장했습니다 — 한 번 더 저장하면 지금 소스로 바꿉니다(먼저 저장된 내용은 버전 기록에 남습니다)'

/** 수정 잠금(WP-3210)으로 저장이 막혔을 때 보이는 문구 — 고친 내용은 화면에 남아 잠금을 풀면 다시 저장할 수 있다. */
export const HTML_SAVE_EDIT_LOCKED_MESSAGE = `${EDIT_LOCKED_REASON} — 수정 잠금을 해제한 뒤 저장할 수 있습니다`

/** 서버가 「남이 편집 중」 409 에 싣는 도메인 오류 코드(errors.code, WP-1308) — version 충돌 409 와 가른다. */
export const HTML_LOCKED_CODE = 'HTML_LOCKED'

/**
 * 「HTML 문서」 원본 저장(WP-1307) — 소스 저장·다시 올리기가 쓴다. version 은 호출부가 고치기 시작할 때 잡아 둔 기준이다
 * (저장 순간의 캐시 version 을 쓰면 그사이 다시 받은 최신 version 으로 남의 저장을 조용히 덮는다).
 * 성공하면 열린 페이지 캐시를 응답으로 바꾸고 버전 기록·(제목이 바뀌면) 트리를 다시 받는다.
 * 코드 없는 409(판 충돌)는 안내 뒤 페이지를 다시 받는다(고치던 소스는 호출부가 그대로 둔다). 413 과 권한이 바뀌는 중인 409(PAGE_ACCESS_CHANGING, WP-3498) 등 나머지는 서버 문구로 알린다.
 * 남이 편집 중이라 막힌 409(errors.code HTML_LOCKED, WP-1308)는 서버 문구로 알리고 잠금 상태를 다시 받는다.
 */
export function useSaveHtml(spaceId: number) {
  const qc = useQueryClient()
  // lockToken: 편집 「저장」의 편집 세션 표지(WP-1308) — 다시 올리기는 주지 않는다.
  return useMutation<WikiPageDetail, unknown, { pageId: number; html: string; version: number; title?: string; lockToken?: string }>({
    mutationFn: ({ pageId, ...req }) => wikiApi.saveHtml(pageId, req).then((r) => r.data),
    onSuccess: (data, vars) => {
      const prevTitle = qc.getQueryData<WikiPageDetail>(wikiKeys.page(data.id))?.title
      qc.setQueryData<WikiPageDetail>(wikiKeys.page(data.id), data)
      void qc.invalidateQueries({ queryKey: wikiKeys.revisions(data.id) })
      if (vars.title != null || prevTitle !== data.title) void qc.invalidateQueries({ queryKey: wikiKeys.tree(spaceId) })
    },
    onError: (e, vars) => {
      // WP-1308: 남이 편집 중(잠금)이라 막혔다 — 서버 문구(「○○ 님이 편집 중입니다 …」)로 알리고 잠금 상태를 다시 받아 띠·단추를 맞춘다.
      if (extractApiErrorCode(e) === HTML_LOCKED_CODE) {
        handleApiError(e, 'HTML 문서를 저장하지 못했습니다')
        void qc.invalidateQueries({ queryKey: wikiKeys.htmlLock(vars.pageId) })
        return
      }
      // WP-3210: 수정 잠금이 켜진 페이지(내 다른 창에서 잠근 경우 포함) — version 충돌 문구로 오해하지 않게 따로 알리고 상세를 다시 받아
      // 띠·막힘을 맞춘다. 고치던 소스는 호출부가 그대로 둔다(잠금을 해제하면 다시 저장할 수 있다).
      if (extractApiErrorCode(e) === PAGE_EDIT_LOCKED_CODE) {
        toast.error(HTML_SAVE_EDIT_LOCKED_MESSAGE)
        void qc.invalidateQueries({ queryKey: wikiKeys.page(vars.pageId), exact: true })
        return
      }
      if (isVersionConflictError(e)) {
        toast.error(HTML_SAVE_CONFLICT_MESSAGE)
        void qc.invalidateQueries({ queryKey: wikiKeys.page(vars.pageId), exact: true })
        return
      }
      handleApiError(e, 'HTML 문서를 저장하지 못했습니다')
    },
  })
}

/**
 * 노트 제목 저장(WP-287) — 본문은 동기화 서버가 실시간으로 저장하므로 제목만 짧은 REST 로 보낸다(body:null = 본문 유지).
 * 제목은 버전 검사 없이 나중 값 우선이라 판 충돌 409 는 없다. 수정 잠금(PAGE_EDIT_LOCKED)과, 노트가 옮겨 간 스페이스의 권한이 바뀌는 중
 * (PAGE_ACCESS_CHANGING, WP-3498 — WikiEditor 의 제목 저장 스케줄러는 다시 보낸다)이면 409 다. 성공하면 열린 페이지 캐시의 제목만 바꾸고(본문은 Yjs 가 원본이라
 * 캐시 본문을 덮지 않는다) 사이드바 트리를 갱신한다.
 * shareToken: 공유 화면(편집 링크, WP-579)이면 공유 토큰 헤더를 실어 보내고, 공유된 페이지 트리(링크 열기 캐시)의 제목도 바꾼다 —
 * 공유 화면의 트리는 스페이스 트리가 아니라 그 캐시에서 그린다.
 */
export function useSaveTitle(spaceId: number, pageId: number, shareToken?: string) {
  const qc = useQueryClient()
  return useMutation<WikiPageDetail | null, unknown, { title: string }>({
    // 제목을 빠르게 두 번 바꾸면 요청이 겹쳐 서버에 뒤바뀌어 닿고 앞 제목이 남을 수 있다 — 한 번에 하나씩 보낸다(WP-3575).
    // 더 새 제목에 밀려 보내지 않은 저장은 null 로 끝난다.
    mutationFn: ({ title }) =>
      saveLatestOnly(`wiki-title-${pageId}`, () => wikiApi.savePageTitle(pageId, title, shareToken).then((r) => r.data)),
    onSuccess: (data) => {
      if (!data) return
      qc.setQueryData<WikiPageDetail>(wikiPageKey(data.id, shareToken), (cur) => (cur ? { ...cur, title: data.title } : cur))
      qc.invalidateQueries({ queryKey: wikiKeys.tree(spaceId) })
      // 「최근」·「즐겨찾기」의 자기 제목·하위 페이지의 상위 경로도 바뀐다(WP-2687) — 내 캐시는 이미 새 제목이라
      // 내 이벤트 메아리로는 제목 변경을 판정하지 못하므로 여기서 직접 다시 받게 한다. 이벤트와 같은 간격 조절을 거치고,
      // 저장한 제목을 적어 두어 메아리가 한 번 더 받지 않게 한다(WP-2687 리뷰).
      onOwnWikiTitleSaved(qc, data.id, data.title)
      if (shareToken) {
        qc.setQueryData<WikiShareResolved>(wikiKeys.shareLink(shareToken), (cur) =>
          cur ? { ...cur, pages: cur.pages.map((p) => (p.id === data.id ? { ...p, title: data.title } : p)) } : cur,
        )
      }
    },
    // 실패 알림은 호출부(WikiEditor 의 제목 저장 스케줄러)가 연속 실패에 한 번만 한다 — 여기서 띄우면 재시도마다 쌓인다.
  })
}

/**
 * 노트 「전체 폭」 저장(WP-793). 누르는 즉시 열린 페이지 캐시를 바꿔 본문 폭이 바로 바뀌고(낙관적), 실패하면 되돌린 뒤 알린다.
 * 응답이 오면 서버 값으로 맞춘다 — 같은 페이지를 다른 사람이 동시에 바꿨다면 나중 값이 남는다.
 */
export function useSavePageFullWidth(shareToken?: string) {
  const qc = useQueryClient()
  const setFullWidth = (pageId: number, fullWidth?: boolean) =>
    qc.setQueryData<WikiPageDetail>(wikiPageKey(pageId, shareToken), (cur) => (cur ? { ...cur, fullWidth } : cur))
  return useMutation<WikiPageDetail, unknown, { pageId: number; fullWidth: boolean }, { prev?: boolean }>({
    mutationFn: ({ pageId, fullWidth }) => wikiApi.savePageFullWidth(pageId, fullWidth, shareToken).then((r) => r.data),
    onMutate: async ({ pageId, fullWidth }) => {
      const key = wikiPageKey(pageId, shareToken)
      // 진행 중인 상세 재조회가 낙관적 값을 옛 값으로 덮지 않게 먼저 멈춘다.
      await qc.cancelQueries({ queryKey: key, exact: true })
      const prev = qc.getQueryData<WikiPageDetail>(key)?.fullWidth
      setFullWidth(pageId, fullWidth)
      return { prev }
    },
    onSuccess: (data) => setFullWidth(data.id, data.fullWidth),
    onError: (e, { pageId }, ctx) => {
      setFullWidth(pageId, ctx?.prev)
      handleApiError(e, '페이지 폭을 바꿀 수 없습니다')
    },
    // 저장 중 공동 편집자의 본문 저장 알림으로 시작된 재조회가 옛 값으로 낙관적 값을 덮을 수 있다 — 끝나면 서버 값으로 다시 맞춘다.
    onSettled: (_d, _e, { pageId }) => qc.invalidateQueries({ queryKey: wikiPageKey(pageId, shareToken), exact: true }),
  })
}

/**
 * 노트 「수정 잠금」 켜기·끄기(WP-3210). 누르는 즉시 상세 캐시의 잠금 필드를 바꿔(낙관적 — 켤 때는 현재 사용자 id) 칩·띠가 바로 보이고,
 * 성공하면 서버 응답(잠근 사람·시각·이름)으로 덮은 뒤 버전 기록(잠금 행이 생긴다)을 다시 받는다. 실패하면 되돌리고 알린다.
 */
export function useSetPageEditLock(pageId: number, shareToken?: string) {
  const qc = useQueryClient()
  const { user } = useAuth()
  const key = wikiPageKey(pageId, shareToken)
  type Snapshot = Pick<WikiPageDetail, 'editLockedBy' | 'editLockedAt' | 'editLockedByName'>
  const apply = (s: Snapshot) => qc.setQueryData<WikiPageDetail>(key, (cur) => (cur ? { ...cur, ...s } : cur))
  return useMutation<WikiPageDetail, unknown, boolean, { prev?: Snapshot }>({
    mutationFn: (locked) => wikiApi.setPageEditLock(pageId, locked, shareToken).then((r) => r.data),
    onMutate: async (locked) => {
      // 진행 중인 상세 재조회가 낙관적 값을 옛 값으로 덮지 않게 먼저 멈춘다.
      await qc.cancelQueries({ queryKey: key, exact: true })
      const cur = qc.getQueryData<WikiPageDetail>(key)
      const prev = cur && {
        editLockedBy: cur.editLockedBy,
        editLockedAt: cur.editLockedAt,
        editLockedByName: cur.editLockedByName,
      }
      apply(
        locked
          ? { editLockedBy: user?.id ?? -1, editLockedAt: new Date().toISOString(), editLockedByName: user?.name ?? null }
          : { editLockedBy: null, editLockedAt: null, editLockedByName: null },
      )
      return { prev }
    },
    onSuccess: (data) => {
      apply({ editLockedBy: data.editLockedBy, editLockedAt: data.editLockedAt, editLockedByName: data.editLockedByName })
      qc.invalidateQueries({ queryKey: wikiKeys.revisions(pageId) })
    },
    onError: (e, _locked, ctx) => {
      if (ctx?.prev) apply(ctx.prev)
      handleApiError(e, '수정 잠금을 바꿀 수 없습니다')
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key, exact: true }),
  })
}

/** 노트·스페이스 삭제 mutation 의 키 — 지우는 중인지 다른 화면이 본다(useIsDeletingWikiPage). 둘 다 변수는 지우는 것의 id 다. */
const deletePageMutationKey = ['wiki', 'delete-page'] as const
const deleteSpaceMutationKey = ['wiki', 'delete-space'] as const

/**
 * 내가 이 노트(또는 노트가 든 스페이스)를 지우는 중인지(WP-3636) — 삭제 알림이 삭제 응답이나 화면 이동보다 먼저 와도 보던 화면에
 * 「불러올 수 없습니다」를 비추지 않게 한다. 실패하면 false 로 돌아온다.
 * 노트: 끝난 직후의 한 번은 미룬 값으로 잇는다 — 화면 이동은 낮은 우선순위로 그려져, 바로 false 가 되면 옮기기 전에 안내가 한 번 그려진다.
 * 스페이스: 지운 뒤에는 늘 /wiki 로 옮기고 그 화면의 코드를 내려받느라 늦을 수 있어, 성공한 뒤에도 true 로 둔다.
 */
export function useIsDeletingWikiPage(pageId: number | null, spaceId: number): boolean {
  const pages = useMutationState({ filters: { mutationKey: deletePageMutationKey, status: 'pending' }, select: (m) => m.state.variables })
  const spaces = useMutationState({
    filters: { mutationKey: deleteSpaceMutationKey, predicate: (m) => m.state.status !== 'error' },
    select: (m) => m.state.variables,
  })
  const deleting = pages.includes(pageId) || spaces.includes(spaceId)
  const settling = useDeferredValue(deleting)
  return deleting || settling
}

export function useDeletePage(spaceId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: deletePageMutationKey,
    mutationFn: (pageId: number) => wikiApi.deletePage(pageId).then((r) => r.data),
    onSuccess: (_, pageId) => {
      // 사이드바에서 다른 노트를 지운 경우처럼 보는 화면이 없는 노트의 캐시는 버린다.
      dropInactiveWikiPage(qc, pageId)
      // 하위 문서를 보던 중이면 그 화면도 다시 받는다(WP-3636) — 트리에서 하위를 찾으므로 트리를 다시 받기 전에 부른다.
      invalidateSubtreeDetails(qc, pageId)
      return qc.invalidateQueries({ queryKey: wikiKeys.tree(spaceId) })
    },
  })
}

// 페이지 이동(재정렬/재부모) — 드래그앤드롭으로 트리 위치 변경.
// 백엔드가 형제 position 을 재시퀀스하므로 클라이언트는 목표 index(position)만 전달한다.
export function useMovePage(spaceId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      pageId,
      parentId,
      position,
      targetSpaceId,
    }: {
      pageId: number
      parentId: number | null
      position: number
      /** 다른 스페이스로 옮길 때만(WP-988). */
      targetSpaceId?: number
    }) => wikiApi.movePage(pageId, parentId, position, targetSpaceId).then((r) => r.data),
    onSuccess: (_, { pageId, targetSpaceId }) => {
      // 「최근」·「즐겨찾기」 행은 노트의 상위 경로를 함께 싣는다 — 이동으로 그 경로가 바뀌므로 두 갈래 모두에서 다시 받는다.
      // 안 받으면 목록을 연 채 머무는 화면이 옛 상위 경로를 새로고침 전까지 그대로 보인다(WP-2685).
      qc.invalidateQueries({ queryKey: wikiKeys.recent() })
      qc.invalidateQueries({ queryKey: wikiKeys.starred() })
      if (targetSpaceId == null) {
        qc.invalidateQueries({ queryKey: wikiKeys.tree(spaceId) })
        return
      }
      // 옮긴 서브트리 id 는 원본 트리를 다시 받기 전에(무효화 전에) 구한다.
      const moved = subtreeIds(qc.getQueryData<WikiPageSummary[]>(wikiKeys.tree(spaceId)) ?? [], pageId)
      qc.invalidateQueries({ queryKey: wikiKeys.tree(spaceId) })
      // 스페이스를 넘은 이동(WP-988) — 캐시된 서브트리 상세의 spaceId 를 먼저 새 스페이스로 바꾼다. 낡은 상세가 남으면 새 주소로 간 화면이
      // 「옛 주소 → 새 주소」 연결(WikiPageView)을 거꾸로 타 옛 스페이스로 튀었다가 재조회 뒤 돌아온다(하위 페이지를 열 때도 같다).
      qc.setQueriesData<WikiPageDetail>({ queryKey: ['wiki', 'page'] }, (old) =>
        old && moved.has(old.id) ? { ...old, spaceId: targetSpaceId } : old,
      )
      // 두 스페이스의 트리·공유 중 목록, 옮긴 페이지들, 스페이스 목록(쪽수)을 다시 받는다.
      qc.invalidateQueries({ queryKey: wikiKeys.tree(targetSpaceId) })
      qc.invalidateQueries({ queryKey: wikiKeys.sharedPages(spaceId) })
      qc.invalidateQueries({ queryKey: wikiKeys.sharedPages(targetSpaceId) })
      qc.invalidateQueries({ queryKey: ['wiki', 'page'], predicate: (q) => moved.has(q.queryKey[2] as number) })
      qc.invalidateQueries({ queryKey: wikiKeys.spaces() })
    },
    // #758: 서버가 자기 자신/후손을 부모로 지정하는 이동을 400 으로 거부한다. 사이드바 DnD 는
    // 드래그 중인 노드의 후손을 드롭 대상에서 빼지 않으므로 사용자가 실제로 그 드롭을 할 수 있다 —
    // onError 가 없으면 트리가 조용히 제자리로 돌아가 "드래그가 먹히지 않는다" 로만 보인다.
    onError: (e) => handleApiError(e, '페이지를 이동할 수 없습니다'),
  })
}

/**
 * 다른 스페이스로 옮기기 미리보기(WP-988) — 대화상자에서 대상 스페이스를 골랐을 때만 부른다(targetSpaceId 가 null 이면 끔).
 * 옮기기 직전의 사실이라 캐시하지 않는다(gcTime 0).
 */
export function useWikiMovePreview(pageId: number | null, targetSpaceId: number | null) {
  return useQuery<WikiMovePreview>({
    queryKey: wikiKeys.movePreview(pageId ?? 0, targetSpaceId ?? 0),
    queryFn: () => wikiApi.getMovePreview(pageId as number, targetSpaceId as number).then((r) => r.data),
    enabled: pageId != null && targetSpaceId != null,
    gcTime: 0,
  })
}

// 팀 노트 스페이스 생성 — 성공 시 스페이스 목록을 무효화해 드롭다운에 즉시 반영한다.
// (이동/다이얼로그 닫기는 호출처의 onSuccess 에서 처리)
export function useCreateSpace() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (name: string) => wikiApi.createSpace(name).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: wikiKeys.spaces() }),
  })
}

// 팀 노트 스페이스 이름 바꾸기(WP-2271) — 성공 시 이름이 실린 목록을 무효화해 선택 상자·⋯ 메뉴·즐겨찾기 등의 이름을 바로 바꾼다.
// 오류 토스트는 두지 않는다 — 이름 창이 오류를 입력칸 아래에 보이므로 토스트까지 띄우면 같은 문구가 두 번 보인다.
export function useRenameSpace() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ spaceId, name }: { spaceId: number; name: string }) => wikiApi.renameSpace(spaceId, name),
    // 스페이스 이름이 실려 오는 목록만 다시 받는다 — 스페이스 목록과 즐겨찾기·최근 행. 열린 페이지 본문·트리는 이름과 무관해 건드리지 않는다
    // (다른 멤버 화면은 실시간 wiki-space 갱신이 같은 키를 무효화한다 — resourceInvalidation).
    // WP-2271 리뷰 후속: 공유 중 목록(sharedPages·myShares·allShares)과 백링크도 spaceName 을 싣고 있어 함께 무효화한다 — 안 하면 옛 이름이 남는다.
    onSuccess: (_, { spaceId }) =>
      Promise.all([
        qc.invalidateQueries({ queryKey: wikiKeys.sharedPages(spaceId) }),
        qc.invalidateQueries({ queryKey: wikiKeys.myShares() }),
        qc.invalidateQueries({ queryKey: wikiKeys.allShares() }),
        qc.invalidateQueries({ queryKey: ['wiki', 'backlinks'] }),
        qc.invalidateQueries({ queryKey: wikiKeys.spaces() }),
        qc.invalidateQueries({ queryKey: wikiKeys.starred() }),
        qc.invalidateQueries({ queryKey: wikiKeys.recent() }),
      ]),
  })
}

// 팀 노트 스페이스 삭제(WP-580). onDeleted(화면 이동)를 캐시 정리보다 먼저 부른다 — 지운 스페이스 화면에 머문 채 캐시를 지우면
// 사이드바가 "볼 수 없는 공간"으로 깜박이고 트리를 다시 받다 404 가 난다. 목록에서는 바로 빼 /wiki 리다이렉트가 지운 스페이스로
// 돌아가지 않게 한다(다시 받기는 실시간 wiki-space/deleted 알림이 한다 — resourceInvalidation).
export function useDeleteSpace({ onDeleted }: { onDeleted?: (spaceId: number) => void } = {}) {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: deleteSpaceMutationKey,
    mutationFn: wikiApi.deleteSpace,
    onSuccess: (_, spaceId) => {
      onDeleted?.(spaceId)
      qc.setQueryData<WikiSpace[]>(wikiKeys.spaces(), (prev) => prev?.filter((s) => s.id !== spaceId))
      qc.removeQueries({ queryKey: wikiKeys.tree(spaceId) })
    },
    onError: (e) => handleApiError(e, '스페이스를 삭제할 수 없습니다'),
  })
}
