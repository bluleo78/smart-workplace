// 위키 E2E 팩토리 — 스페이스·페이지 응답 모킹용.
import type { WikiHtmlLockStatus, WikiPageDetail, WikiPageSummary, WikiSearchResult, WikiSpace } from '../../src/types/wiki'
import type { MinutesState, Recording } from '../../src/types/wikiRecording'

export function wikiSpace(over: Partial<WikiSpace> = {}): WikiSpace {
  return {
    id: 1,
    type: 'TEAM',
    name: '팀 위키',
    ownerId: 1,
    role: 'VIEWER',
    createdAt: '2026-01-01T00:00:00Z',
    ...over,
  }
}

export function wikiPageSummary(over: Partial<WikiPageSummary> = {}): WikiPageSummary {
  return {
    id: 101,
    parentId: null,
    title: '온보딩 가이드',
    position: 0,
    // #736: 기본값은 AI 이력 없음 — 배지 노출 케이스는 over 로 명시 지정.
    aiLastUsedAt: null,
    ...over,
  }
}

/**
 * 위키 검색 결과 한 건(S2) 모킹 — 타입의 필수 필드(updatedByName 포함)를 채운다.
 * 필수 필드를 한 곳에서 채워, 필드가 늘면 이 팩토리만 고치게 한다(목마다 리터럴로 쓰면 곳곳이 깨진다).
 * 기본 updatedByName 은 null(한 번도 고치지 않은 노트)로 둔다.
 */
export function wikiSearchResult(over: Partial<WikiSearchResult> = {}): WikiSearchResult {
  return {
    id: 101,
    spaceId: 1,
    spaceName: '팀 위키',
    title: '온보딩 가이드',
    snippet: '신규 입사자를 위한 안내 문서입니다.',
    updatedAt: '2026-01-01T00:00:00Z',
    updatedByName: null,
    ...over,
  }
}

export function wikiPageDetail(over: Partial<WikiPageDetail> = {}): WikiPageDetail {
  return {
    id: 101,
    spaceId: 1,
    parentId: null,
    title: '온보딩 가이드',
    body: '# 온보딩\n신규 입사자를 위한 안내 문서입니다.',
    version: 1,
    updatedBy: 1,
    updatedAt: '2026-01-01T00:00:00Z',
    aiLastUsedAt: null,
    aiLastAction: null,
    ...over,
  }
}

/** 「HTML 문서」 편집 잠금 상태(WP-1308) — 기본은 잠금 없음. 남이 잠근 상태는 { locked: true, holderName } 로 준다. */
export function wikiHtmlLock(over: Partial<WikiHtmlLockStatus> = {}): WikiHtmlLockStatus {
  const locked = over.locked ?? false
  return {
    locked,
    mine: false,
    holderId: locked ? 2 : null,
    holderName: locked ? '김민지' : null,
    acquiredAt: locked ? '2026-11-02T09:00:00Z' : null,
    expiresAt: locked ? '2026-11-02T09:10:00Z' : null,
    canForceRelease: false,
    ...over,
  }
}

/** 「HTML 문서」 페이지 상세(WP-1307) — 원본 HTML 을 그대로 보관한다. body 는 서버가 원본에서 뽑은 글자. */
export function wikiHtmlPageDetail(over: Partial<WikiPageDetail> = {}): WikiPageDetail {
  return wikiPageDetail({
    title: '분기 대시보드',
    body: '분기 대시보드',
    kind: 'HTML',
    html: '<!doctype html><html><head><title>분기 대시보드</title></head><body><h1>매출 차트</h1><script>document.body.dataset.ran = "1"</script></body></html>',
    ...over,
  })
}

/** 노트 녹음 한 건(WP-3234) — 기본은 변환을 마쳐 전문이 있는 1분짜리. */
export function wikiRecording(over: Partial<Recording> = {}): Recording {
  return {
    id: 7,
    startedAt: new Date(2026, 11, 22, 14, 0).toISOString(),
    startedAtConfirmed: false,
    durationMs: 60000,
    status: 'READY',
    failedStage: null,
    errorCode: null,
    diarized: false,
    speakers: [],
    audioDeletedAt: null,
    audioExpiresAt: null,
    canRetry: false,
    utteranceCount: 3,
    ...over,
  }
}

/** 노트의 회의록 상태(WP-3234) — 기본은 작업 없음. */
export function wikiMinutes(over: Partial<MinutesState> = {}): MinutesState {
  return {
    jobId: null,
    status: null,
    requestedBy: null,
    errorCode: null,
    errorMessage: null,
    skippedRecordings: 0,
    hasMinutes: false,
    canAdd: false,
    canUndo: false,
    undoJobId: null,
    ...over,
  }
}
