import type { Query, QueryClient } from '@tanstack/react-query'

import type { WikiPageDetail } from '../../types/wiki'

export const wikiKeys = {
  all: ['wiki'] as const,
  spaces: () => ['wiki', 'spaces'] as const,
  // 노트 「최근」(WP-1764) — 열기·고치기를 기록해도 따로 무효화하지 않는다(wikiKeys.all 무효화에는 함께 걸린다).
  // useWikiRecent 의 refetchOnMount: 'always' 로 화면에 들어올 때 새로 받는다.
  recent: () => ['wiki', 'recent'] as const,
  // 노트 「즐겨찾기」(WP-1765) — 목록과 id 목록(별 단추용). starredIds 는 starred 의 하위가 아닌 형제 키 — 목록 무효화가 낙관 중인 id 를 덮지 않게.
  starred: () => ['wiki', 'starred'] as const,
  starredIds: () => ['wiki', 'starred-ids'] as const,
  tree: (spaceId: number) => ['wiki', 'tree', spaceId] as const,
  // 모든 공간의 트리 — 어느 공간이 바뀌었는지 모를 때(프로젝트 노트 공간 연결·리포트 「지금 생성」) 한꺼번에 무효화한다.
  trees: () => ['wiki', 'tree'] as const,
  page: (pageId: number) => ['wiki', 'page', pageId] as const,
  // 공유 링크로 받은 페이지 상세(WP-579) — 토큰을 넣어 멤버 캐시·다른 링크 캐시와 나눈다(멘션·이미지 blob 과 같은 방식). page(id) 가 접두라
  // page(id) 로 무효화하면 함께 무효화된다.
  sharedPage: (pageId: number, token: string) => ['wiki', 'page', pageId, token] as const,
  // 프로젝트 노트 공간 요약(WP-1480) — 프로젝트 설정의 「노트 공간」 영역.
  projectSpace: (projectKey: string) => ['wiki', 'projectSpace', projectKey] as const,
  // 프로젝트 노트 공간 요약 전체(접두) — 이름 변경 같은 공간 이벤트로 열린 설정의 노트 공간 링크를 한꺼번에 다시 받을 때(WP-2559).
  projectSpaces: () => ['wiki', 'projectSpace'] as const,
  members: (spaceId: number) => ['wiki', 'members', spaceId] as const,
  // 멤버인 조직도 부서(WP-1052) — members 와 따로 둔다(members 접두가 아니라 멤버 무효화가 부서 목록까지 다시 받지 않게).
  memberGroups: (spaceId: number) => ['wiki', 'member-groups', spaceId] as const,
  mentions: (pageId: number) => ['wiki', 'mentions', pageId] as const,
  backlinks: (pageId: number) => ['wiki', 'backlinks', pageId] as const,
  // 노트의 회의 녹음(WP-3231) — page(id) 접두가 아니다(녹음 상태가 바뀔 때 본문까지 다시 받지 않게).
  recordings: (pageId: number) => ['wiki', 'recordings', pageId] as const,
  // 녹음 전문(WP-3232) — recordings(pageId) 의 하위라 목록 무효화에 함께 걸린다.
  utterances: (pageId: number, id: number) => ['wiki', 'recordings', pageId, 'utterances', id] as const,
  // 노트의 회의록 작성 상태(WP-3234) — recordings(pageId) 의 하위라 녹음 알림의 목록 무효화에 함께 걸린다.
  minutes: (pageId: number) => ['wiki', 'recordings', pageId, 'minutes'] as const,
  // 워크스페이스 녹음 정책(WP-3232) — 설정 › 앱 설정 › 노트.
  recordingPolicy: () => ['wiki', 'recordingPolicy'] as const,
  // 버전 기록(WP-282). 한 판 키는 목록 키의 접두가 아니다 — 복원 뒤 목록만 무효화할 때 바뀌지 않는 판 본문 캐시까지 다시 받지 않게.
  revisions: (pageId: number) => ['wiki', 'revisions', pageId] as const,
  revision: (pageId: number, version: number) => ['wiki', 'revision', pageId, version] as const,
  // 페이지 공유(WP-579) — 설정·기록·스페이스의 공유 중 목록·링크로 연 묶음.
  share: (pageId: number) => ['wiki', 'share', pageId] as const,
  shareEvents: (pageId: number) => ['wiki', 'shareEvents', pageId] as const,
  sharedPages: (spaceId: number) => ['wiki', 'sharedPages', spaceId] as const,
  shareLink: (token: string) => ['wiki', 'shareLink', token] as const,
  // 다른 스페이스로 옮기기 미리보기(WP-988) — 옮기기 직전의 사실이라 캐시하지 않고 쓴다.
  movePreview: (pageId: number, targetSpaceId: number) => ['wiki', 'movePreview', pageId, targetSpaceId] as const,
  // 근거 주소로 연 녹음이 놓인 노트 — /wiki/recordings/:recordingId(WP-3234).
  recordingLocation: (recordingId: number) => ['wiki', 'recording-location', recordingId] as const,
  // 알림에서 연 노트의 입구 판정(멤버·공유 대상) — /wiki/open/:pageId.
  entry: (pageId: number) => ['wiki', 'entry', pageId] as const,
  // 「HTML 문서」 편집 잠금 상태(WP-1308) — page(id) 접두가 아니다(본문 재조회가 잠금을, 잠금 이벤트가 본문을 다시 받지 않게).
  htmlLock: (pageId: number) => ['wiki', 'htmlLock', pageId] as const,
  myShares: () => ['wiki', 'myShares'] as const,
  allShares: () => ['wiki', 'allShares'] as const,
  sharePolicy: () => ['wiki', 'sharePolicy'] as const,
  // 외부(비로그인) 보기(WP-579) — 'wiki' 아래에 두지 않는다: 로그인 화면의 wikiKeys.all 무효화가 공개 화면까지 다시 받게 하지 않으려고.
  // publicShareLink 는 그 링크의 모든 페이지 응답 접두(닫힌 링크 캐시를 한 번에 버릴 때).
  publicShareLink: (token: string) => ['wikiPublicShare', token] as const,
  publicShare: (token: string, pageId: number | null) => ['wikiPublicShare', token, pageId] as const,
}

/**
 * 「최근」·「즐겨찾기」 두 목록을 무효화한다(WP-2687) — 제목 변경·삭제로 줄의 제목·상위 경로가 낡을 때.
 * starredIds(별 단추용 id 목록)는 제목과 무관해 건드리지 않는다.
 */
export function invalidateWikiLists(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: wikiKeys.recent() })
  void qc.invalidateQueries({ queryKey: wikiKeys.starred() })
}

/**
 * 지운 노트를 지금 보는 화면이 없으면 그 상세 캐시를 버린다(WP-296) — 나중에 돌아왔을 때 낡은 캐시를 잠깐이라도 그리지 않게.
 * 열린 화면(observer 있음)의 캐시는 남는다 — 재조회가 404 면 오류 화면이다(wikiPageViewMode).
 */
export function dropInactiveWikiPage(qc: QueryClient, pageId: number): void {
  qc.removeQueries({ queryKey: wikiKeys.page(pageId), exact: true, type: 'inactive' })
}

/** 그 스페이스에 속한 노트 상세(공유 링크로 받은 것 포함)를 고르는 필터 — 키에는 스페이스가 없어 받아 둔 상세의 spaceId 로 찾는다. */
export function wikiPagesOfSpace(spaceId: number) {
  return {
    queryKey: ['wiki', 'page'],
    predicate: (q: Query) => (q.state.data as Pick<WikiPageDetail, 'spaceId'> | undefined)?.spaceId === spaceId,
  }
}

/** 페이지 상세 캐시 키 — 공유 토큰으로 받았으면 그 토큰의 키, 아니면 멤버 키. */
export function wikiPageKey(pageId: number, shareToken?: string) {
  return shareToken ? wikiKeys.sharedPage(pageId, shareToken) : wikiKeys.page(pageId)
}
