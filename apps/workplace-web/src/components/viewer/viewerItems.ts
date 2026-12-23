// 화면별 데이터 → ViewerItem 어댑터와 묶음 해석(WP-277). 순수 함수만 둔다(vitest 대상).
import { attachmentContentPath } from '../../api/issueAttachments'
import { homeAttachmentContentPath } from '../../lib/homeChatAttachments'
import { formatIssueKey } from '../../lib/issueKey'
import { attachmentMime, canonicalMime } from '../../lib/mimeFromFilename'
import { CONVERTIBLE_MIMES, type PreviewKind, resolvePreviewKind } from '../../lib/previewKind'
import type { IssueAttachment } from '../../types/attachment'
import type { DriveFile, DriveLink, OpenDriveLink, VirtualAttachment } from '../../types/drive'
import type { HomeUploadedFile } from '../../types/home'
import type { EmailAttachmentMeta } from '../../types/mailMessage'
import type { MessageAttachment } from '../../types/messaging'
import type { DriveImportTarget, ViewerItem, ViewerItemSource } from './types'

/** 묶음 키 — 드라이브 파일·링크는 `drive:{driveFileId}`, 그 외 첨부는 `file:{fileId}`(URL ?preview 값). */
export const driveViewerKey = (driveFileId: number) => `drive:${driveFileId}`
export const fileViewerKey = (fileId: number) => `file:${fileId}`

/** 묶음 키 형식(`file:{숫자}`·`drive:{숫자}`) — 만드는 쪽(위 두 함수)과 읽는 쪽(parseViewerKey)이 같은 규칙을 쓴다. */
const VIEWER_KEY_RE = /^(file|drive):(\d+)$/

/**
 * 묶음 키 → 종류·숫자 id. 형식이 아니면(null·다른 용도의 ?preview 값) null.
 * 왜: 호출부가 접두어를 문자열로 자르거나 정규식을 따로 들고 있지 않게(키 형식이 바뀌어도 여기만 고친다).
 */
export function parseViewerKey(key: string | null): { kind: 'file' | 'drive'; id: number } | null {
  const m = key == null ? null : VIEWER_KEY_RE.exec(key)
  return m ? { kind: m[1] as 'file' | 'drive', id: Number(m[2]) } : null
}

/**
 * 메일 첨부 키 `mail:{attachmentId}` — 메일 첨부 id 는 core fileId 가 아니라 `file:` 와 네임스페이스를 나눈다.
 * parseViewerKey(file·drive) 와 따로 둔 이유: 드라이브·이슈 호스트가 그 파싱 결과를 "자기 키"로 보므로 메일 키가 섞이면 안 된다.
 */
export const mailViewerKey = (attachmentId: number) => `mail:${attachmentId}`
const MAIL_KEY_RE = /^mail:\d+$/
/** ?preview 값이 메일 첨부 키인지 — 메일 화면이 다른 용도의 ?preview 를 "찾을 수 없음"으로 안내하지 않게. */
export const isMailViewerKey = (key: string | null): boolean => key != null && MAIL_KEY_RE.test(key)

/**
 * 메일 첨부 형식 — 파라미터·대소문자·별칭(application/x-pdf·image/jpg 등)을 정규화한다.
 * 왜: IMAP 경로는 파라미터를 떼서 저장하지만 Graph 경로는 원문 그대로라, resolvePreviewKind 의 정확 일치가 빗나가지 않게.
 * 비었거나 범용 형식(octet-stream·force-download 등)이면 파일명 확장자로 추론한다 — 메일 클라이언트가 PDF·이미지도
 * 범용 형식으로 보내는 일이 많아 그대로 두면 미리보기가 안 된다. 서버가 준 구체적인 형식은 그대로 믿는다. 추론도 안 되면 octet-stream.
 * 메일 첨부 칩의 형식 아이콘도 이 값을 써서 칩과 뷰어가 같은 형식으로 보이게 한다.
 */
export function mailAttachmentMime(a: EmailAttachmentMeta): string {
  return attachmentMime(a.contentType, a.filename)
}

// 첨부 형식 일반 규칙은 lib/mimeFromFilename 으로 옮겼다(WP-1519) — 기존 호출부를 위해 여기서도 내보낸다.
export { attachmentMime }

/** 콘텐츠 API 경로 끝 — siblingPath 가 옆 API 경로로 바꿀 부분. */
const CONTENT_SUFFIX_RE = /\/content$/

/**
 * 콘텐츠 경로 끝 `/content` → `/{name}` — 점검(`security-check`, WP-1262)·변환 PDF(`preview`, WP-1457) API 가
 * 출처마다 콘텐츠 API 옆에 같은 모양·같은 가드로 있다. 두 경로가 한 규칙(정규식)을 쓰게 한 곳에 둔다.
 * 끝이 `/content` 가 아니면(옆 API 가 없는 모르는 출처) undefined — 호출자는 그 경로를 달지 않는다.
 */
export const siblingPath = (contentPath: string, name: string): string | undefined =>
  CONTENT_SUFFIX_RE.test(contentPath) ? contentPath.replace(CONTENT_SUFFIX_RE, `/${name}`) : undefined

/** 가상 첨부 중 서버가 `/content` 옆에 `/preview` 를 두는 출처(WP-1457) — 이슈·이슈챗·채널 메시지 첨부. 노트(WIKI)는 경로가 없다. */
const VIRTUAL_PREVIEW_SOURCES: ReadonlySet<string> = new Set(['ISSUE', 'CHAT_MESSAGE', 'MESSAGE'])

/**
 * HTML 항목에만 점검 경로를 붙인다(WP-1262) — ViewerBody 가 HTML 로 그리는 판정(resolvePreviewKind === 'HTML')과 같아 본문과 패널이 늘 일치한다.
 * 경로가 `/content` 로 끝나지 않으면(모르는 출처) 붙이지 않는다. 어댑터가 만든 항목의 mimeType·contentPath 로 파생해 감싼다.
 */
function withSecurityCheck(item: ViewerItem): ViewerItem {
  if (resolvePreviewKind(item.mimeType) !== 'HTML') return item
  const securityCheckPath = siblingPath(item.contentPath, 'security-check')
  return securityCheckPath ? { ...item, securityCheckPath } : item
}

/** 메일 첨부 표시·저장 이름 — 첨부 칩과 뷰어(제목·접근 이름·저장 파일명)가 같은 이름을 쓰게 한 곳에 둔다. */
export const mailAttachmentName = (a: EmailAttachmentMeta) => a.filename || `attachment-${a.id}`

/**
 * 메일 첨부 — 소유자 전용 콘텐츠 경로로 받고 내려받기도 같은 경로다(변환 대상이어도 원본을 내려받는다).
 * ☁ 드라이브에 저장은 메일 첨부 저장 API 로 한다(WP-1400 — file 행이 없어 메일 서버에서 받아 새 드라이브 파일로 만든다).
 * ✨(요약)·원본 이동(이미 메일 안)은 두지 않는다.
 * 이름이 없으면 예전 다운로드 버튼과 같은 `attachment-{id}` 로 저장되게 한다.
 * 한글·오피스(변환 대상) 형식이면 서버 변환 PDF 경로(previewPath)를 단다(WP-432).
 * 드라이브와 달리 변환 대상일 때만 두는 이유: 그 밖의 첨부 객체를 지금과 똑같이 유지하려고.
 */
export function mailAttachmentItem(a: EmailAttachmentMeta): ViewerItem {
  const path = `/mail/attachments/${a.id}/content`
  const mimeType = mailAttachmentMime(a)
  return withSecurityCheck({
    key: mailViewerKey(a.id),
    name: mailAttachmentName(a),
    mimeType,
    sizeBytes: a.sizeBytes,
    contentPath: path,
    downloadPath: path,
    ...(CONVERTIBLE_MIMES.has(mimeType) ? { previewPath: `/mail/attachments/${a.id}/preview` } : {}),
    importTarget: { kind: 'mail', mailAttachmentId: a.id },
    aiRefs: { source: 'mail', attachmentId: a.id },
  })
}

/**
 * 항목의 미리보기 종류 — 변환 PDF 경로가 있고 변환 대상 형식이면 CONVERTED_PDF, 아니면 mime 기준(resolvePreviewKind).
 * 왜: 변환 경로는 드라이브(WP-431)·메일(WP-432)·이슈 첨부·채팅 업로드·드라이브 링크·메인 AI 첨부·첨부 모아보기(WP-1457)에 있지만
 * 노트 첨부·이슈 본문 이미지·열 수 없는 링크에는 없다 — 그 출처의 문서는 미지원 안내(+ 다운로드)로 둔다.
 * 항목에는 형식과 무관하게 경로를 달고, 쓸지는 여기서 형식(CONVERTIBLE_MIMES)으로 고른다.
 */
export function itemPreviewKind(item: ViewerItem): PreviewKind {
  if (item.previewPath && CONVERTIBLE_MIMES.has(item.mimeType)) return 'CONVERTED_PDF'
  return resolvePreviewKind(item.mimeType)
}

/**
 * 드라이브 화면의 파일 — 요약·참조된 곳을 쓰고, 이미 드라이브라 가져오기는 없다.
 * 형식은 별칭을 정규형으로 맞춘다(haansofthwp → x-hwp) — 변환 대상 판정이 정확 일치라서.
 * previewPath 는 모든 드라이브 파일에 두고, 실제로 쓸지는 itemPreviewKind 가 형식으로 고른다.
 * playback(WP-1532)도 같다 — 영상·오디오일 때만 뷰어가 서명 재생 주소로 재생한다.
 */
export function driveFileItem(f: DriveFile): ViewerItem {
  return withSecurityCheck({
    key: driveViewerKey(f.id),
    name: f.name,
    mimeType: canonicalMime(f.mimeType),
    sizeBytes: f.sizeBytes,
    contentPath: `/drive/files/${f.id}/content`,
    downloadPath: `/drive/files/${f.id}/download`,
    previewPath: `/drive/files/${f.id}/preview`,
    // 영상·오디오는 서명 재생 주소로 바로 재생(WP-1532). 형식과 무관하게 달고, 쓸지는 뷰어 본문이 형식으로 고른다.
    playback: { driveFileId: f.id, versionFileId: f.fileId },
    summaryDriveFileId: f.id,
    backlinksDriveFileId: f.id,
    aiRefs: { source: 'drive', driveFileId: f.id },
  })
}

/**
 * 가상 첨부를 드라이브로 가져올 대상(WP-1400) — 없으면 null(가져올 수 없음).
 * 메일 첨부(MAIL)는 file 행이 없어 fileId 가 null 이므로 메일 첨부 id 로 메일 첨부 저장 API 를 쓴다.
 * 그 밖은 core fileId(file 행)가 있어야 가져온다 — 예전 서버 응답(롤링 배포 중)도 fileId 로만 판단한다.
 * 키 규칙(virtualAttachmentViewerKey)과 같은 순서로 판정해 뷰어 항목과 목록 행이 같은 대상을 쓴다.
 */
export function virtualAttachmentImportTarget(a: VirtualAttachment): DriveImportTarget | null {
  if (a.sourceType === 'MAIL' && a.mailAttachmentId != null) return { kind: 'mail', mailAttachmentId: a.mailAttachmentId }
  if (a.fileId != null) return { kind: 'file', fileId: a.fileId }
  return null
}

/**
 * 가상 첨부의 묶음 키 — ViewerItem 을 만들지 않고 키만 구한다(목록에서 열린 키를 찾을 때 렌더마다 항목 전체를 만들지 않게).
 * 메일 첨부는 `mail:{id}`, core 파일은 `file:{fileId}`. 둘 다 없는 비정상 응답(메일 id 가 빠진 MAIL·fileId 가 없는 행)은
 * `file:null` 처럼 여러 행이 한 키를 나눠 갖지 않게 출처·내려받기 경로로 만든 대체 키를 쓴다 — `file:`·`drive:`·`mail:` 로
 * 시작하지 않아 parseViewerKey·isMailViewerKey 가 다른 화면의 키로 잘못 읽지 않는다(WP-1392).
 */
export function virtualAttachmentViewerKey(a: VirtualAttachment): string {
  if (a.sourceType === 'MAIL' && a.mailAttachmentId != null) return mailViewerKey(a.mailAttachmentId)
  if (a.fileId != null) return fileViewerKey(a.fileId)
  return `virtual:${a.sourceType}:${a.downloadUrl}`
}

/**
 * 첨부 모아보기의 가상 첨부 — 서버가 준 downloadUrl 로 받고, 원본(이슈·메시지·노트·메일)으로 이동할 수 있다.
 * 메일 첨부(MAIL)는 file 행이 없어 메일 화면과 같은 항목(mailAttachmentItem, 키 `mail:{id}`)을 쓴다 — 키가 `file:{id}` 와
 * 네임스페이스가 달라 메일 첨부 id 가 다른 출처의 fileId 와 같아도 섞이지 않는다(WP-1392). 가져오기(☁)는 메일 첨부면 메일 첨부 저장,
 * 그 밖은 fileId 가 있을 때만(virtualAttachmentImportTarget).
 */
export function virtualAttachmentItem(a: VirtualAttachment): ViewerItem {
  if (a.sourceType === 'MAIL' && a.mailAttachmentId != null) {
    const mail = mailAttachmentItem({ id: a.mailAttachmentId, filename: a.name, contentType: a.mimeType, sizeBytes: a.sizeBytes, contentId: null })
    return { ...mail, sourceLink: a.deepLink }
  }
  // 메일이 아닌 행은 fileId 가 있을 때만 가져오기(file 대상) — 판정은 목록 행의 저장 버튼과 같은 함수다.
  const importTarget = virtualAttachmentImportTarget(a)
  // 변환 경로는 이슈·이슈챗·채널 메시지 첨부에만(WP-1457) — 이슈 본문 이미지는 첨부 /preview 가드가 거절하므로 뺀다.
  // 같은 파일이 이슈 화면과 모아보기에서 다르게 보이지 않게 하려는 것.
  const convertible = VIRTUAL_PREVIEW_SOURCES.has(a.sourceType) && a.kind !== 'BODY_IMAGE'
  return withSecurityCheck({
    // 키는 목록 탐색(virtualAttachmentViewerKey)과 같은 규칙 — id 가 빠진 비정상 행도 `file:null` 로 한 키에 몰리지 않는다.
    key: virtualAttachmentViewerKey(a),
    name: a.name,
    // 형식은 이슈·채팅 첨부와 같은 규칙으로 정규화 — octet-stream 으로 저장된 `보고서.DOCX` 도 변환 판정에 들게(WP-1457).
    mimeType: attachmentMime(a.mimeType, a.name),
    sizeBytes: a.sizeBytes,
    contentPath: a.downloadUrl,
    downloadPath: a.downloadUrl,
    ...(convertible ? { previewPath: siblingPath(a.downloadUrl, 'preview') } : {}),
    ...(importTarget ? { importTarget } : {}),
    sourceLink: a.deepLink,
  })
}

/**
 * 이슈 업로드 첨부 — 멤버 권한 콘텐츠 경로. 다운로드도 같은 엔드포인트라(api downloadAttachment 와 동일) 경로를 같이 쓴다.
 * 변환 PDF 경로(previewPath)는 콘텐츠 경로 옆 `/preview`(WP-1457) — 쓸지는 itemPreviewKind 가 형식으로 고른다.
 */
export function issueAttachmentItem(projectKey: string, number: number, a: IssueAttachment): ViewerItem {
  const path = attachmentContentPath(projectKey, number, a.fileId)
  return withSecurityCheck({
    key: fileViewerKey(a.fileId),
    name: a.originalName,
    // 형식은 채팅·링크와 같은 규칙으로 정규화 — octet-stream 으로 저장된 `보고서.DOCX` 가 변환 판정에서 빠지지 않게(WP-1457).
    mimeType: attachmentMime(a.mimeType, a.originalName),
    sizeBytes: a.sizeBytes,
    contentPath: path,
    downloadPath: path,
    previewPath: siblingPath(path, 'preview'),
    importTarget: { kind: 'file', fileId: a.fileId },
    // read_file 의 이슈 첨부 attachmentId 는 core fileId 다(get_issue_detail attachments[].attachmentId 와 같은 값).
    aiRefs: { source: 'issue', issueKey: formatIssueKey(projectKey, number), attachmentId: a.fileId },
  })
}

/**
 * 이슈에 링크된 드라이브 파일 — 링크 전용 콘텐츠 경로(열람자가 그 드라이브 공간 권한이 없어도 이슈 권한으로 받음).
 * 예외: 건 뒤에 다른 공간으로 옮겨져 열람자가 볼 수 없게 된(잠긴) 파일은 이슈 권한만으로는 받지 못한다(404, WP-3317).
 * 요약은 드라이브 권한 API 라 403 일 수 있다 → 뷰어가 403 이면 ✨ 를 숨긴다.
 */
export function issueDriveLinkItem(projectKey: string, number: number, l: OpenDriveLink): ViewerItem {
  return driveLinkItem(driveViewerKey(l.driveFileId), `/projects/${projectKey}/issues/${number}/drive-links/${l.driveFileId}/content`, l)
}

/**
 * 드라이브 링크 공통 항목(이슈·팀 채팅·이슈 채팅) — 화면마다 다른 것은 키와 링크 전용 콘텐츠 경로뿐이다.
 * 활성 링크만 ✨(요약)·드라이브에서 열기·변환 PDF 경로(previewPath, WP-1457)를 건다. 원본이 휴지통·삭제면 unavailable — 열어도 볼 수 없는 곳(요약 없음·not-found)으로 보내지 않게.
 * ☁(가져오기)는 없다 — 이미 드라이브 파일이다.
 */
function driveLinkItem(key: string, path: string, l: OpenDriveLink): ViewerItem {
  const unavailable = l.availability !== 'ACTIVE'
  const item: ViewerItem = {
    key,
    name: l.name,
    // 링크 형식도 업로드와 같은 규칙 — 대소문자·파라미터 정규화, 범용 형식이면 파일명으로 추론(드라이브 업로드도 형식이 범용일 수 있다).
    mimeType: attachmentMime(l.mimeType, l.name),
    sizeBytes: l.sizeBytes,
    contentPath: path,
    downloadPath: path,
    ...(unavailable
      ? {}
      : {
          previewPath: siblingPath(path, 'preview'),
          summaryDriveFileId: l.driveFileId,
          driveOpen: { spaceId: l.spaceId, driveFileId: l.driveFileId, name: l.name },
          aiRefs: { source: 'drive', driveFileId: l.driveFileId },
        }),
    unavailable,
  }
  // 열 수 없는 링크에는 점검 경로를 달지 않는다.
  return unavailable ? item : withSecurityCheck(item)
}

/**
 * 채팅 업로드 첨부 공통 항목 — 콘텐츠 경로로 받고 내려받기도 같은 경로(감사 경로 없음). 변환 PDF 경로는 그 옆 `/preview`(WP-1457).
 * importable 이면 ☁ 드라이브에 저장(core fileId — 메시지·이슈 채팅 첨부 소스 프로바이더가 권한을 검사).
 * 원본으로 이동(sourceLink)은 두지 않는다 — 이미 그 메시지를 보고 있는 화면에서 연다.
 */
function chatUploadItem(
  key: string,
  path: string,
  a: HomeUploadedFile,
  importable: boolean,
  aiRefs: Record<string, string | number>,
): ViewerItem {
  return withSecurityCheck({
    key,
    name: a.originalName,
    mimeType: attachmentMime(a.mimeType, a.originalName),
    sizeBytes: a.sizeBytes,
    contentPath: path,
    downloadPath: path,
    previewPath: siblingPath(path, 'preview'),
    ...(importable ? { importTarget: { kind: 'file', fileId: a.fileId } } : {}),
    aiRefs,
  })
}

/**
 * 채팅 묶음 키 — 팀·이슈 채팅은 `{표면}:{메시지}:{file|drive}:{id}`, 메인 AI 채팅은 `home:{fileId}`.
 * 묶음은 한 메시지 안이지만 같은 드라이브 파일이 여러 메시지에 링크될 수 있어 메시지 id 를 넣는다.
 * 표면 접두어(팀 `msg`·이슈 채팅 `cmsg`)를 나눠 서로 다른 테이블의 같은 메시지 id 가 겹치지 않게 하고,
 * `file:`/`drive:`/`mail:` 로 시작하지 않아 드라이브·이슈·메일 호스트 파서(parseViewerKey·isMailViewerKey)에 잡히지 않는다.
 * 메인 AI 턴에는 안정된 id 가 없어(렌더 위치는 대화 전환·새 턴에 바뀜) 업로드마다 고유한 core fileId 만 쓴다 — 그 파일이 든 턴이 묶음이다.
 * 키만으로 호스트가 지금 그린 메시지에서 묶음을 다시 만들 수 있다(앞으로가기·드라이브에서 돌아오기·새로고침 뒤 다시 열기).
 */
const chatViewerKey = (surface: 'msg' | 'cmsg', messageId: number, itemKey: string) => `${surface}:${messageId}:${itemKey}`
const CHAT_KEY_RE = /^(msg|cmsg):(\d+):(?:file|drive):\d+$/
const HOME_KEY_RE = /^home:(\d+)$/

/** 채팅 키 → 표면·메시지 id(팀·이슈) 또는 fileId(메인 AI). 채팅 키가 아니면 null. */
export function parseChatViewerKey(
  key: string | null,
): { surface: 'msg' | 'cmsg'; messageId: number } | { surface: 'home'; fileId: number } | null {
  if (key == null) return null
  const c = CHAT_KEY_RE.exec(key)
  if (c) return { surface: c[1] as 'msg' | 'cmsg', messageId: Number(c[2]) }
  const h = HOME_KEY_RE.exec(key)
  return h ? { surface: 'home', fileId: Number(h[1]) } : null
}

/**
 * 메인 AI 채팅 첨부 — 세션 소유자 전용 경로. 키는 `home:{fileId}`(턴에 안정된 id 가 없음 — chatViewerKey 주석).
 * ✨(업로드 요약 없음)·☁(세션 첨부 가져오기 API 없음)·원본 이동은 없다.
 */
export function homeChatAttachmentItem(sessionId: string, a: HomeUploadedFile): ViewerItem {
  // 이 대화의 첨부는 read_chat_attachment({fileId}) 로 읽는다(read_file 이 아니라 source 를 두지 않는다).
  return chatUploadItem(`home:${a.fileId}`, homeAttachmentContentPath(sessionId, a.fileId), a, false, { fileId: a.fileId })
}

/** 묶음 원본으로 쓰는 메시지 최소 필드 — 팀(MessageResponse)·이슈 채팅(ChatMessageResponse) 공통. */
interface ChatBundleMessage {
  id: number
  attachments?: MessageAttachment[] | null
  driveLinks?: DriveLink[] | null
}

/** 표면별 메시지 경로 앞부분 — 팀 채팅은 채널, 이슈 채팅은 스레드 아래 메시지. */
const CHAT_MESSAGES_BASE: Record<'msg' | 'cmsg', (root: number) => string> = {
  msg: (channelId) => `/messaging/channels/${channelId}/messages`,
  cmsg: (threadId) => `/chat/threads/${threadId}/messages`,
}

/**
 * 표면별 업로드 첨부의 AI 읽기 식별자(read_file) — 팀 채팅은 채널 메시지 첨부, 이슈 채팅은 이슈 챗 첨부.
 * 이슈 채팅 묶음은 스레드 id 만 알아 issueKey 를 넣지 못한다 — 화면 컨텍스트가 페이지(이슈 상세)의 issueKey 로 채운다(overlayScreenContext).
 */
const CHAT_UPLOAD_AI_REFS: Record<'msg' | 'cmsg', (root: number, messageId: number, fileId: number) => Record<string, number | string>> = {
  msg: (channelId, messageId, fileId) => ({ source: 'message', channelId, messageId, attachmentId: fileId }),
  cmsg: (_threadId, messageId, fileId) => ({ source: 'issue_chat', messageId, attachmentId: fileId }),
}

/**
 * 팀·이슈 채팅 메시지 한 건의 묶음 — 업로드(☁ 가져오기 가능) → 드라이브 링크(✨·드라이브에서 열기), 화면 표시 순서.
 * 두 표면은 경로 앞부분(채널·스레드)과 키 접두어만 다르다. 업로드는 메시지 첨부 경로, 링크는 그 표면 권한으로 받는 링크 전용 경로.
 * 팀 채팅은 업로드 형식을 원문 저장하므로 범용 형식이면 파일명으로 추론한다(chatUploadItem → attachmentMime).
 * @param root 팀 채팅 = 채널 id, 이슈 채팅 = 스레드 id
 */
export function chatBundle(surface: 'msg' | 'cmsg', root: number, m: ChatBundleMessage): ViewerItem[] {
  const base = `${CHAT_MESSAGES_BASE[surface](root)}/${m.id}`
  return [
    ...(m.attachments ?? []).map((a) =>
      chatUploadItem(
        chatViewerKey(surface, m.id, fileViewerKey(a.fileId)),
        `${base}/attachments/${a.fileId}/content`,
        a,
        true,
        CHAT_UPLOAD_AI_REFS[surface](root, m.id, a.fileId),
      ),
    ),
    // 잠긴 링크는 열 수 없어 묶음에서 뺀다(WP-3317).
    ...(m.driveLinks ?? []).flatMap((l) =>
      l.locked ? [] : [driveLinkItem(chatViewerKey(surface, m.id, driveViewerKey(l.driveFileId)), `${base}/drive-links/${l.driveFileId}/content`, l)],
    ),
  ]
}

/** 팀 채팅 메시지 묶음(채널 id 기준). */
export const teamChatBundle = (channelId: number, m: ChatBundleMessage) => chatBundle('msg', channelId, m)

/** 이슈 채팅 메시지 묶음(스레드 id 기준). */
export const issueChatBundle = (threadId: number, m: ChatBundleMessage) => chatBundle('cmsg', threadId, m)

/** 메인 AI 사용자 턴 한 건의 묶음. */
export function homeChatBundle(sessionId: string, attachments: readonly HomeUploadedFile[]): ViewerItem[] {
  return attachments.map((a) => homeChatAttachmentItem(sessionId, a))
}

/**
 * 열린 키 → 지금 그린 메시지 목록에서 그 키가 든 묶음(팀·이슈 채팅). 키가 다른 표면이거나, 메시지가 목록에 없거나
 * (페이지 밖·삭제됨·미확정), 항목이 그 메시지 묶음에 없으면 null.
 * 왜: 열림을 클릭 스냅숏이 아니라 키에 담아, 앞으로가기·드라이브에서 돌아오기·새로고침 뒤에도 같은 묶음을 다시 만든다.
 */
export function findChatBundle<M extends ChatBundleMessage & { deleted?: boolean }>(
  key: string | null,
  surface: 'msg' | 'cmsg',
  messages: readonly M[],
  build: (m: M) => ViewerItem[],
): ViewerItem[] | null {
  const p = parseChatViewerKey(key)
  if (p == null || p.surface !== surface) return null
  const m = messages.find((x) => x.id === p.messageId)
  if (m == null || m.deleted || m.id < 0) return null
  const items = build(m)
  return items.some((i) => i.key === key) ? items : null
}

/** 열린 키 → 그 fileId 가 든 메인 AI 사용자 턴의 묶음. 세션이 없거나(첫 응답 전) 턴이 없으면 null. */
export function findHomeChatBundle(
  key: string | null,
  sessionId: string | null,
  // 턴 유니온(확인카드 결과 줄 등 첨부 없는 턴 포함)을 그대로 받는다 — 첨부가 있는 턴만 본다.
  turns: readonly object[],
): ViewerItem[] | null {
  const p = parseChatViewerKey(key)
  if (p == null || p.surface !== 'home' || sessionId == null) return null
  for (const t of turns) {
    const atts = (t as { attachments?: readonly HomeUploadedFile[] }).attachments
    if (atts?.some((a) => a.fileId === p.fileId)) return homeChatBundle(sessionId, atts)
  }
  return null
}

/**
 * 첨부 모아보기 ?preview 값 정규화 — 예전 형식(숫자 fileId, `?preview=123`)을 지금 키(`file:123`)로 읽는다.
 * 왜: 이전 버전이 만든 딥링크·북마크가 "찾을 수 없음"으로 떨어지지 않게(읽을 때만 바꾸고 URL 은 건드리지 않는다).
 */
export function normalizeAttachmentPreviewKey(value: string | null): string | null {
  return value != null && /^\d+$/.test(value) ? fileViewerKey(Number(value)) : value
}

/** 이슈 본문 이미지 — 이미 받은 blob 이 있으면 타입·크기를 그대로 쓴다. */
export function issueBodyImageItem({ src, fileId, alt, blob }: { src: string; fileId: number; alt: string; blob: Blob | null }): ViewerItem {
  return {
    key: fileViewerKey(fileId),
    name: alt || 'image',
    mimeType: blob?.type || 'image/png',
    sizeBytes: blob?.size ?? null,
    contentPath: src,
    downloadPath: src,
  }
}

/**
 * URL 의 현재 키 → 열 묶음과 위치.
 * 목록에 있으면 목록 전체가 묶음, 목록에서 빠졌으면(필터 변경·딥링크·실시간 삭제) 클릭 스냅숏 1건 묶음.
 * 왜: 열린 뷰어가 목록 재조회로 다른 파일로 바뀌거나 사라지지 않게 한다(드라이브 previewSnap 패턴 일반화).
 */
export function resolveBundle(
  items: ViewerItem[],
  currentKey: string | null,
  snapshot: ViewerItem | null,
): { items: ViewerItem[]; index: number } | null {
  if (currentKey == null) return null
  const index = items.findIndex((i) => i.key === currentKey)
  if (index >= 0) return { items, index }
  if (snapshot?.key === currentKey) return { items: [snapshot], index: 0 }
  return null
}

/**
 * 노트 본문 첨부 파일(WP-1545) — 본문 링크 주소를 그대로 받기·다운로드 경로로 쓴다. 노트 첨부에는 변환 PDF(/preview)·보안 점검 경로가
 * 없어 두지 않는다. 형식은 이 화면에서 올린 업로드 응답을 먼저, 없으면 이름 확장자로 정한다.
 * 공유 화면(편집 링크 토큰·공개 공유)은 source 로 받는 길을 바꾸고 AI 식별자를 싣지 않는다 — 로그인 사용자의 노트일 때만 read_file 대상이다.
 */
export function wikiAttachmentItem(a: {
  pageId: number
  fileId: number
  url: string
  name: string
  mimeType?: string | null
  sizeBytes?: number | null
  source?: ViewerItemSource
}): ViewerItem {
  return {
    key: fileViewerKey(a.fileId),
    name: a.name,
    mimeType: attachmentMime(a.mimeType ?? null, a.name),
    sizeBytes: a.sizeBytes ?? null,
    contentPath: a.url,
    downloadPath: a.url,
    ...(a.source ? { source: a.source } : { aiRefs: { source: 'wiki', pageId: a.pageId, attachmentId: a.fileId } }),
  }
}
