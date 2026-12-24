import type { BlobProgress } from '../../api/blobContent'
import type { ConvertedPreviewResponse } from '../../api/drive'

/**
 * 통합 첨부 뷰어가 받는 공통 항목(WP-276).
 * 화면(드라이브·이슈·채팅·메일)은 자기 데이터를 이 형태로 바꿔 넘기기만 하고,
 * 버튼 노출(✨·☁·참조된 곳·드라이브에서 열기)은 뷰어가 필드 유무로만 결정한다 — 화면별 분기가 뷰어로 새지 않게.
 */
export interface ViewerItem {
  /** 묶음 안 고유 키 — 열림 상태(?preview·채팅은 router state) 값으로도 쓴다. 드라이브 파일·링크 = `drive:{driveFileId}`, 메일 첨부 = `mail:{attachmentId}`, 채팅 = `{msg|cmsg|turn}:{메시지}:{file|drive}:{id}`, 그 외 = `file:{fileId}`. */
  key: string
  name: string
  mimeType: string
  /** 메타 크기. 모르면 null(10MB 확인을 건너뛴다). */
  sizeBytes: number | null
  /** 인증 blob 경로(`/api/v1` 접두어 있어도 됨). */
  contentPath: string
  /** 다운로드 경로 — 드라이브는 /download(감사 로그), 나머지는 contentPath 와 같다. */
  downloadPath: string
  /**
   * 서버 변환 PDF 경로 — 드라이브·공유 링크·메일(WP-431·432)과 이슈 첨부·채팅 업로드·드라이브 링크·메인 AI 첨부·첨부 모아보기(콘텐츠 경로 옆 `/preview`, WP-1457).
   * 있으면 DOCX·DOC·HWP·HWPX·PPTX·PPT 를 원래 모양(PDF)으로 본다. 쓸지는 itemPreviewKind 가 형식으로 고른다.
   */
  previewPath?: string
  /** 있으면 HTML 미리보기 안내 줄에서 AI 보안 점검을 조회·요청한다(WP-1262). 공개 공유 링크는 두지 않는다. */
  securityCheckPath?: string
  /** 있으면 ✨ AI 요약(드라이브 파일·드라이브 링크). */
  summaryDriveFileId?: number
  /** 있으면 "참조된 곳"(드라이브 화면에서 연 파일만). */
  backlinksDriveFileId?: number
  /** 있으면 ☁ 드라이브에 저장 — 업로드 첨부(core fileId)는 가져오기, 메일 첨부(메일 첨부 id)는 메일 첨부 저장 API(WP-1400). */
  importTarget?: DriveImportTarget
  /** 있으면 ⋯ "드라이브에서 열기" — 누를 때 파일이 있는 폴더를 찾아 연다(driveOpen.ts). */
  driveOpen?: DriveOpenTarget
  /** 있으면 ⋯ "원본으로 이동". */
  sourceLink?: string
  /** 있으면 뷰어가 「Office에서 편집」(모바일 하단 「편집」)을 둔다(WP-3355 — Microsoft 365 의 docx·xlsx·pptx). */
  officeEditUrl?: string
  /**
   * 있으면 영상·오디오를 blob 으로 통째 받지 않고 이 드라이브 파일의 서명 재생 주소를 미디어 요소에 바로 넣어 재생한다(WP-1532 — Range 로 받으며
   * 재생, 받는 중 %·10MB 확인 없음). 드라이브 화면의 파일(driveFileItem)에만 둔다 — 발급이 드라이브 볼 권한을 보므로, 이슈·채팅의 드라이브 링크
   * (그 화면 권한으로 받음)·공유 링크·첨부는 지금처럼 blob 으로 받는다.
   * versionFileId 는 현재 버전의 core file id — 새 버전이 오르면(목록 재조회) 값이 바뀌어 캐시된 이전 버전 주소를 쓰지 않는다.
   */
  playback?: DrivePlaybackTarget
  /** 드라이브 링크 원본이 휴지통·삭제 — 받지 않고 안내만. */
  unavailable?: boolean
  /**
   * 있으면 원본·변환 PDF·다운로드를 이 출처로 받는다(WP-1227 공유 링크 미리보기 — 공개 경로 + 열람 토큰 헤더).
   * 없으면 기존대로 앱 인증 클라이언트(driveApi)로 받는다 — 드라이브·메일·채팅 뷰어 동작은 그대로다.
   */
  source?: ViewerItemSource
  /**
   * WP-1261: 미리 보는 동안 AI 화면 컨텍스트의 「보고 있는 파일」 식별자 — 키는 AI 도구 인자명 그대로다
   * (드라이브 `{source:'drive', driveFileId}`, 메일 `{source:'mail', attachmentId}`, 이슈 `{source:'issue', issueKey, attachmentId}`,
   * 채널 `{source:'message', channelId, messageId, attachmentId}`, 게시판 `{source:'board', postId, attachmentId}`(WP-3450),
   * 이슈 채팅 `{source:'issue_chat', messageId, attachmentId}`,
   * 메인 AI 채팅 `{fileId}`(read_chat_attachment)). 없으면 이름·크기만 알린다 — AI 가 내용을 읽을 길이 없는 항목(첨부 모아보기 등).
   */
  aiRefs?: Record<string, string | number>
}

/**
 * 드라이브로 가져올 대상(WP-1400) — 어느 API 로 저장할지가 출처마다 달라 태그로 나눈다.
 * - file: core file 행이 있는 업로드 첨부(이슈·채팅·노트) → import-attachment
 * - mail: file 행이 없는 메일 첨부 → 메일 첨부 저장(save-to-drive). 메일 서버에서 받아 새 드라이브 파일로 만든다.
 */
export type DriveImportTarget = { kind: 'file'; fileId: number } | { kind: 'mail'; mailAttachmentId: number }

/**
 * 항목별 받기 출처(WP-1227). 앱 로그인 세션이 아닌 다른 인증(공유 열람 토큰)으로 받아야 하는 항목이 쓴다.
 * 결과 모양은 기본 출처(driveApi.fetchBlobByPath·fetchConvertedPreview)와 같아야 한다 — 뷰어 본문이 출처를 몰라도 같게 그린다.
 */
export interface ViewerItemSource {
  /** 원본 blob — path 는 항목 contentPath. */
  fetchBlob: (path: string, opts: { onProgress?: BlobProgress; signal?: AbortSignal }) => Promise<Blob>
  /** 변환 PDF 상태 — path 는 previewPath(첫 요청은 `?start=true` 가 붙는다). 200/202/422/404 는 상태로, 그 밖은 throw. */
  fetchConverted: (path: string, signal?: AbortSignal) => Promise<ConvertedPreviewResponse>
  /** 원본 다운로드(브라우저 저장까지). 실패는 throw — 뷰어가 토스트로 알린다. */
  download: (item: ViewerItem) => Promise<void>
}

/** 재생 주소 대상(WP-1532) — 드라이브 파일 id 와 현재 버전 core file id. */
export interface DrivePlaybackTarget {
  driveFileId: number
  versionFileId: number
}

/** ⋯ "드라이브에서 열기" 대상 — 폴더 id 를 모르므로 공간·파일 id·이름(폴더 검색용)만 든다. */
export interface DriveOpenTarget {
  spaceId: number
  driveFileId: number
  name: string
}
