import { describe, expect, it } from 'vitest'

import {
  DOCX_MIME as DOCX,
  HWP_MIME as HWP,
  PPTX_MIME as PPTX,
  XLS_MIME as XLS,
  XLSX_MIME as XLSX,
} from '../../lib/previewKind'
import type { IssueAttachment } from '../../types/attachment'
import type { DriveFile, DriveLink, OpenDriveLink, VirtualAttachment } from '../../types/drive'
import type { HomeUploadedFile } from '../../types/home'
import type { EmailAttachmentMeta } from '../../types/mailMessage'
import type { MessageAttachment } from '../../types/messaging'
import type { ViewerItem } from './types'
import {
  attachmentMime,
  driveFileItem,
  driveViewerKey,
  fileViewerKey,
  findChatBundle,
  findHomeChatBundle,
  homeChatAttachmentItem,
  isMailViewerKey,
  issueAttachmentItem,
  issueBodyImageItem,
  issueChatBundle,
  issueDriveLinkItem,
  itemPreviewKind,
  mailAttachmentItem,
  mailViewerKey,
  normalizeAttachmentPreviewKey,
  parseChatViewerKey,
  parseViewerKey,
  resolveBundle,
  siblingPath,
  teamChatBundle,
  virtualAttachmentImportTarget,
  virtualAttachmentItem,
  virtualAttachmentViewerKey,
} from './viewerItems'

const file = { id: 70, fileId: 200, name: '기획안.pdf', mimeType: 'application/pdf', sizeBytes: 300 } as DriveFile

describe('driveFileItem', () => {
  it('드라이브 파일은 요약·참조된 곳을 쓰고 가져오기는 없다', () => {
    const it = driveFileItem(file)
    expect(it).toMatchObject({
      key: 'drive:70',
      contentPath: '/drive/files/70/content',
      downloadPath: '/drive/files/70/download',
      summaryDriveFileId: 70,
      backlinksDriveFileId: 70,
      aiRefs: { source: 'drive', driveFileId: 70 },
    })
    expect(it.importTarget).toBeUndefined()
  })

  // WP-1532: 드라이브 화면의 파일만 서명 재생 주소로 바로 재생한다 — 드라이브 링크(이슈·채팅 권한으로 받음)·첨부는 blob 경로 그대로.
  it('드라이브 파일만 재생 주소 대상(playback — 파일 id·현재 버전)이 있다', () => {
    expect(driveFileItem(file).playback).toEqual({ driveFileId: 70, versionFileId: 200 })
    const link = { driveFileId: 5, spaceId: 1, name: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 9, availability: 'ACTIVE' } as OpenDriveLink
    expect(issueDriveLinkItem('WP', 12, link).playback).toBeUndefined()
  })
})

describe('virtualAttachmentItem', () => {
  it('가상 첨부는 downloadUrl 로 받고 드라이브에 저장·원본 이동만 있다', () => {
    const a = { fileId: 9, name: 'a.png', mimeType: 'image/png', sizeBytes: 10, downloadUrl: '/api/v1/x/9/content', deepLink: '/projects/WP/issues/3' } as VirtualAttachment
    expect(virtualAttachmentItem(a)).toEqual({
      key: 'file:9', name: 'a.png', mimeType: 'image/png', sizeBytes: 10,
      contentPath: '/api/v1/x/9/content', downloadPath: '/api/v1/x/9/content',
      importTarget: { kind: 'file', fileId: 9 }, sourceLink: '/projects/WP/issues/3',
    })
  })

  // WP-1392: 가져오기는 fileId 가 있을 때만 — 응답에 남는 다른 필드(예전·새 서버의 여분 필드)는 판단에 쓰지 않는다.
  it('fileId 가 없으면 가져오기(importTarget)가 없고, 여분 필드는 무시한다', () => {
    const a = { fileId: 9, name: 'a.png', mimeType: 'image/png', sizeBytes: 10, downloadUrl: '/api/v1/x/9/content', deepLink: '/x' } as VirtualAttachment
    expect(virtualAttachmentImportTarget(a)).toEqual({ kind: 'file', fileId: 9 })
    expect(virtualAttachmentImportTarget({ ...a, importable: false } as VirtualAttachment)).toEqual({ kind: 'file', fileId: 9 })
    const noFile = { ...a, fileId: null } as VirtualAttachment
    expect(virtualAttachmentItem(noFile).importTarget).toBeUndefined()
    expect(virtualAttachmentImportTarget(noFile)).toBeNull()
  })

  // WP-1392: 메일 첨부는 메일 화면과 같은 항목 — 키 mail:{id}(file:{id} 와 네임스페이스가 달라 같은 숫자 fileId 와 섞이지 않음), 메일 콘텐츠 경로.
  // WP-1400: 가져오기는 메일 첨부 대상(mailAttachmentId)으로 — fileId 가 없어도 저장할 수 있다.
  it('메일 첨부는 mail:{id} 키·메일 경로이고 메일 첨부 대상으로 가져온다', () => {
    const a = {
      fileId: null, name: '견적서.pdf', mimeType: 'application/pdf', sizeBytes: 10, sourceType: 'MAIL', mailAttachmentId: 9,
      downloadUrl: '/api/v1/mail/attachments/9/content', deepLink: '/mail/1?messageId=3',
    } as VirtualAttachment
    const it = virtualAttachmentItem(a)
    expect(it).toMatchObject({ key: 'mail:9', contentPath: '/mail/attachments/9/content', aiRefs: { source: 'mail', attachmentId: 9 }, sourceLink: '/mail/1?messageId=3' })
    expect(it.importTarget).toEqual({ kind: 'mail', mailAttachmentId: 9 })
    expect(virtualAttachmentImportTarget(a)).toEqual({ kind: 'mail', mailAttachmentId: 9 })
    expect(it.key).not.toBe(virtualAttachmentItem({ ...a, sourceType: 'ISSUE', fileId: 9, mailAttachmentId: null }).key)
  })

  // WP-1392 리뷰: id 가 빠진 비정상 행(메일 id 없는 MAIL·fileId 없는 행)이 `file:null` 한 키에 몰리면 다른 행을 눌러도 첫 행이 열린다.
  // 행마다 다른 대체 키를 쓰고, 그 키는 드라이브·이슈·메일 호스트 파서에 잡히지 않으며, 가져오기도 없다.
  it('id 가 빠진 행은 file:null 이 아니라 행마다 다른 대체 키이고 가져오기가 없다', () => {
    const base = { fileId: null, name: 'x.txt', mimeType: 'text/plain', sizeBytes: 1, deepLink: '/mail/1' }
    const mailA = { ...base, sourceType: 'MAIL', mailAttachmentId: null, downloadUrl: '/api/v1/mail/attachments/1/content' } as VirtualAttachment
    const mailB = { ...mailA, mailAttachmentId: undefined, downloadUrl: '/api/v1/mail/attachments/2/content' } as VirtualAttachment
    const issue = { ...base, sourceType: 'ISSUE', downloadUrl: '/api/v1/projects/WP/issues/1/attachments/3/content' } as VirtualAttachment
    const keys = [mailA, mailB, issue].map((a) => virtualAttachmentItem(a).key)
    expect(new Set(keys).size).toBe(3)
    for (const key of keys) {
      expect(key).not.toMatch(/null|undefined/)
      expect(parseViewerKey(key)).toBeNull()
      expect(isMailViewerKey(key)).toBe(false)
    }
    expect(virtualAttachmentItem(issue).importTarget).toBeUndefined()
    expect(virtualAttachmentImportTarget(issue)).toBeNull()
    // 메일 id 가 빠진 메일 행도 저장 대상이 없다(어느 API 로도 저장할 수 없음).
    expect(virtualAttachmentImportTarget(mailA)).toBeNull()
    expect(virtualAttachmentItem(mailA).importTarget).toBeUndefined()
  })

  // 목록 탐색용 키 함수는 항목을 만들지 않고 같은 키를 낸다(파일·메일·id 없는 행).
  it('virtualAttachmentViewerKey 는 virtualAttachmentItem 의 키와 같다', () => {
    const rows = [
      { fileId: 9, name: 'a.png', mimeType: 'image/png', sizeBytes: 1, sourceType: 'ISSUE', downloadUrl: '/a', deepLink: '/x' },
      { fileId: null, name: 'b.pdf', mimeType: 'application/pdf', sizeBytes: 1, sourceType: 'MAIL', mailAttachmentId: 9, downloadUrl: '/b', deepLink: '/x' },
      { fileId: null, name: 'c.txt', mimeType: 'text/plain', sizeBytes: 1, sourceType: 'MAIL', downloadUrl: '/c', deepLink: '/x' },
    ] as VirtualAttachment[]
    for (const a of rows) expect(virtualAttachmentViewerKey(a)).toBe(virtualAttachmentItem(a).key)
  })
})

describe('issueAttachmentItem / issueDriveLinkItem', () => {
  it('이슈 업로드 첨부는 가져오기 가능, 요약 없음', () => {
    const a = { fileId: 5, originalName: '로그.txt', mimeType: 'text/plain', sizeBytes: 3 } as IssueAttachment
    expect(issueAttachmentItem('WP', 12, a)).toMatchObject({
      key: 'file:5', name: '로그.txt', contentPath: '/projects/WP/issues/12/attachments/5/content', importTarget: { kind: 'file', fileId: 5 },
      // WP-1261: read_file 이슈 첨부 식별자 — attachmentId 는 core fileId.
      aiRefs: { source: 'issue', issueKey: 'WP-12', attachmentId: 5 },
    })
    expect(issueAttachmentItem('WP', 12, a).summaryDriveFileId).toBeUndefined()
  })
  it('이슈 드라이브 링크가 휴지통·삭제면 unavailable 이고 요약·드라이브에서 열기가 없다', () => {
    const l = { driveFileId: 70, fileId: 200, name: '기획안.pdf', mimeType: 'application/pdf', sizeBytes: 300, spaceId: 1, availability: 'TRASHED' } as OpenDriveLink
    const it = issueDriveLinkItem('WP', 12, l)
    expect(it).toMatchObject({
      key: 'drive:70', contentPath: '/projects/WP/issues/12/drive-links/70/content', unavailable: true,
    })
    // 휴지통·삭제된 원본은 요약·드라이브에서 열기를 걸지 않는다(열어도 볼 수 없는 곳으로 보내지 않게).
    expect(it.summaryDriveFileId).toBeUndefined()
    expect(it.driveOpen).toBeUndefined()
  })
  it('활성 드라이브 링크는 요약·드라이브에서 열기를 쓴다', () => {
    const l = { driveFileId: 71, fileId: 201, name: 'b.pdf', mimeType: 'application/pdf', sizeBytes: 3, spaceId: 2, availability: 'ACTIVE' } as OpenDriveLink
    expect(issueDriveLinkItem('WP', 12, l)).toMatchObject({
      key: 'drive:71', summaryDriveFileId: 71, driveOpen: { spaceId: 2, driveFileId: 71, name: 'b.pdf' }, unavailable: false,
    })
  })
})

describe('issueBodyImageItem', () => {
  it('blob 이 없으면 크기 null·image/png 로 둔다', () => {
    expect(issueBodyImageItem({ src: '/api/v1/p/i.png', fileId: 3, alt: '', blob: null })).toMatchObject({
      key: 'file:3', name: 'image', mimeType: 'image/png', sizeBytes: null,
    })
  })
})

describe('resolveBundle', () => {
  const a = { key: 'a' } as never, b = { key: 'b' } as never, c = { key: 'c' } as never
  it('목록에 있으면 그 위치', () => {
    expect(resolveBundle([a, b, c], 'b', null)).toEqual({ items: [a, b, c], index: 1 })
  })
  it('목록에서 빠졌으면 스냅숏 1건 묶음', () => {
    const snap = { key: 'z' } as never
    expect(resolveBundle([a, b], 'z', snap)).toEqual({ items: [snap], index: 0 })
  })
  it('닫힘·스냅숏 불일치면 null', () => {
    expect(resolveBundle([a], null, null)).toBeNull()
    expect(resolveBundle([a], 'z', { key: 'y' } as never)).toBeNull()
  })
})

describe('normalizeAttachmentPreviewKey', () => {
  it('예전 숫자 ?preview=123 은 file:123 으로 읽는다(옛 딥링크 호환)', () => {
    expect(normalizeAttachmentPreviewKey('123')).toBe('file:123')
  })
  it('이미 키 형식이거나 비어 있으면 그대로', () => {
    expect(normalizeAttachmentPreviewKey('file:9')).toBe('file:9')
    expect(normalizeAttachmentPreviewKey(null)).toBeNull()
  })
})

describe('parseViewerKey', () => {
  it('키를 만든 함수와 왕복한다(file·drive)', () => {
    expect(parseViewerKey(driveViewerKey(70))).toEqual({ kind: 'drive', id: 70 })
    expect(parseViewerKey(fileViewerKey(200))).toEqual({ kind: 'file', id: 200 })
  })

  it('형식이 아닌 값(null·숫자만·다른 접두어·숫자 아님·여분 문자)은 null', () => {
    for (const v of [null, '', '70', 'mail:1', 'drive:', 'drive:abc', 'drive:1x', ' file:1', 'file:-1']) {
      expect(parseViewerKey(v)).toBeNull()
    }
  })
})

describe('mailAttachmentItem', () => {
  const att = (o: Partial<EmailAttachmentMeta> = {}): EmailAttachmentMeta => ({
    id: 7, filename: '안건.pdf', contentType: 'application/pdf', sizeBytes: 1234, contentId: null, ...o,
  })

  it('메일 첨부는 mail: 키·첨부 콘텐츠 경로로 받고 ☁ 는 메일 첨부 저장, ✨·참조·원본 이동은 없다', () => {
    expect(mailAttachmentItem(att())).toEqual({
      key: 'mail:7', name: '안건.pdf', mimeType: 'application/pdf', sizeBytes: 1234,
      contentPath: '/mail/attachments/7/content', downloadPath: '/mail/attachments/7/content',
      // WP-1400: ☁ 드라이브에 저장은 메일 첨부 id 로 메일 첨부 저장 API 를 쓴다.
      importTarget: { kind: 'mail', mailAttachmentId: 7 },
      // WP-1261: 미리 보는 동안 AI 가 read_file 로 읽는 식별자 — 메일 messageId 없이 attachmentId 만.
      aiRefs: { source: 'mail', attachmentId: 7 },
    })
  })

  it('형식은 파라미터를 떼고 소문자로 맞춘다(Graph 경로는 원문 그대로 저장)', () => {
    expect(mailAttachmentItem(att({ contentType: ' Image/PNG; name="a.png"' })).mimeType).toBe('image/png')
  })

  it('octet-stream·빈 형식이면 파일명 확장자로 추론한다 — 서버의 구체적인 형식은 그대로 믿는다', () => {
    expect(mailAttachmentItem(att({ filename: 'report.PDF', contentType: 'application/octet-stream' })).mimeType).toBe('application/pdf')
    expect(mailAttachmentItem(att({ filename: 'notes.md', contentType: null })).mimeType).toBe('text/markdown')
    expect(mailAttachmentItem(att({ filename: 'page.htm', contentType: 'Application/Octet-Stream; name=page.htm' })).mimeType).toBe('text/html')
    expect(mailAttachmentItem(att({ filename: 'a.tar.gz', contentType: 'application/octet-stream' })).mimeType).toBe('application/octet-stream')
    expect(mailAttachmentItem(att({ filename: 'a.pdf', contentType: 'image/png' })).mimeType).toBe('image/png')
    expect(mailAttachmentItem(att({ filename: 'a.pdf', contentType: 'application/force-download' })).mimeType).toBe('application/pdf')
    expect(mailAttachmentItem(att({ filename: 'b.jpg', contentType: 'binary/octet-stream' })).mimeType).toBe('image/jpeg')
    // svg 는 파일명으로 추론하지 않는다(보안).
    expect(mailAttachmentItem(att({ filename: 'x.svg', contentType: 'application/octet-stream' })).mimeType).toBe('application/octet-stream')
  })

  it('형식 별칭은 표준 이름으로 맞춘다', () => {
    expect(mailAttachmentItem(att({ contentType: 'application/x-pdf' })).mimeType).toBe('application/pdf')
    expect(mailAttachmentItem(att({ filename: 'p.jpg', contentType: 'image/pjpeg' })).mimeType).toBe('image/jpeg')
  })

  it('메일 한글 첨부는 변환 PDF 경로를 갖고 CONVERTED_PDF — 형식 별칭은 정규형으로(WP-432)', () => {
    const it = mailAttachmentItem(att({ filename: '회의.hwp', contentType: 'application/haansofthwp' }))
    expect(it.previewPath).toBe('/mail/attachments/7/preview')
    expect(it.mimeType).toBe('application/x-hwp')
    expect(itemPreviewKind(it)).toBe('CONVERTED_PDF')
    // 내려받기는 원본 그대로다.
    expect(it.downloadPath).toBe('/mail/attachments/7/content')
  })

  it('범용 형식 오피스 첨부도 파일명으로 변환 대상을 알아본다(octet-stream + pptx)', () => {
    const it = mailAttachmentItem(att({ filename: '발표.pptx', contentType: 'application/octet-stream' }))
    expect(it.previewPath).toBe('/mail/attachments/7/preview')
    expect(itemPreviewKind(it)).toBe('CONVERTED_PDF')
  })

  it('변환 대상이 아닌 메일 첨부(PDF·XLSX)는 previewPath 가 없고 원래 렌더러로 연다 — DOCX 는 변환 대상(WP-1457)', () => {
    expect(mailAttachmentItem(att()).previewPath).toBeUndefined()
    const xlsx = mailAttachmentItem(att({ filename: 'a.xlsx', contentType: XLSX }))
    expect(xlsx.previewPath).toBeUndefined()
    expect(itemPreviewKind(xlsx)).toBe('XLSX')
    const docx = mailAttachmentItem(att({ filename: 'a.docx', contentType: DOCX }))
    expect(docx.previewPath).toBe('/mail/attachments/7/preview')
    expect(itemPreviewKind(docx)).toBe('CONVERTED_PDF')
  })

  it('형식·파일명이 없으면 octet-stream·attachment-{id} 로 채운다(예전 다운로드 파일명 규칙)', () => {
    const it = mailAttachmentItem(att({ filename: null, contentType: null }))
    expect(it.mimeType).toBe('application/octet-stream')
    expect(it.name).toBe('attachment-7')
    expect(mailAttachmentItem(att({ filename: '', contentType: '  ' }))).toMatchObject({
      name: 'attachment-7', mimeType: 'application/octet-stream',
    })
  })
})

describe('mailViewerKey / isMailViewerKey', () => {
  it('mail:{숫자} 만 메일 키로 본다 — 다른 화면 키·잘못된 값은 아니다', () => {
    expect(mailViewerKey(3)).toBe('mail:3')
    expect(isMailViewerKey('mail:3')).toBe(true)
    expect(isMailViewerKey('file:3')).toBe(false)
    expect(isMailViewerKey('mail:x')).toBe(false)
    expect(isMailViewerKey(null)).toBe(false)
  })

  it('메일 키는 드라이브·이슈 호스트의 parseViewerKey 에 잡히지 않는다', () => {
    expect(parseViewerKey('mail:3')).toBeNull()
  })
})

// ─── 채팅 3곳(WP-279) ─────────────────────────────────────────────────────────

/** 메시지 묶음에서 업로드·링크 한 건씩 꺼내 보는 테스트 헬퍼 — 어댑터는 묶음 함수 하나(chatBundle)로만 노출된다. */
const teamChatAttachmentItem = (channelId: number, a: MessageAttachment) => teamChatBundle(channelId, { id: a.messageId, attachments: [a] })[0]
const teamChatDriveLinkItem = (channelId: number, messageId: number, l: DriveLink) => teamChatBundle(channelId, { id: messageId, driveLinks: [l] })[0]
const issueChatAttachmentItem = (threadId: number, a: MessageAttachment) => issueChatBundle(threadId, { id: a.messageId, attachments: [a] })[0]
const issueChatDriveLinkItem = (threadId: number, messageId: number, l: DriveLink) => issueChatBundle(threadId, { id: messageId, driveLinks: [l] })[0]

const msgAtt = (o: Partial<MessageAttachment> = {}): MessageAttachment =>
  ({ fileId: 5, messageId: 42, originalName: '사진.png', mimeType: 'image/png', sizeBytes: 10, ...o }) as MessageAttachment
const link = (o: Partial<OpenDriveLink> = {}): OpenDriveLink =>
  ({ driveFileId: 70, fileId: 200, name: '기획안.pdf', mimeType: 'application/pdf', sizeBytes: 300, spaceId: 1, availability: 'ACTIVE', ...o }) as OpenDriveLink

describe('attachmentMime', () => {
  it('구체적인 형식은 정규화만, 범용·빈 형식이면 파일명으로 추론한다(SVG 는 추론하지 않음)', () => {
    expect(attachmentMime('Image/PNG; x=1', 'a.pdf')).toBe('image/png')
    expect(attachmentMime('application/octet-stream', 'r.PDF')).toBe('application/pdf')
    expect(attachmentMime('', 'n.md')).toBe('text/markdown')
    expect(attachmentMime(null, null)).toBe('application/octet-stream')
    expect(attachmentMime('application/octet-stream', 'x.svg')).toBe('application/octet-stream')
  })
})

describe('teamChatAttachmentItem / teamChatDriveLinkItem', () => {
  it('팀 채팅 업로드는 메시지 첨부 경로·msg 키, ☁ 가져오기만 있다', () => {
    expect(teamChatAttachmentItem(3, msgAtt())).toEqual({
      key: 'msg:42:file:5', name: '사진.png', mimeType: 'image/png', sizeBytes: 10,
      contentPath: '/messaging/channels/3/messages/42/attachments/5/content',
      downloadPath: '/messaging/channels/3/messages/42/attachments/5/content',
      // WP-1457: 변환 경로는 늘 단다 — 쓸지는 itemPreviewKind 가 형식으로 고른다(이미지는 원래 렌더러).
      previewPath: '/messaging/channels/3/messages/42/attachments/5/preview',
      importTarget: { kind: 'file', fileId: 5 },
      aiRefs: { source: 'message', channelId: 3, messageId: 42, attachmentId: 5 },
    })
  })
  it('팀 채팅은 업로드 형식을 원문 저장한다 — 범용 형식이면 파일명으로 추론', () => {
    expect(teamChatAttachmentItem(3, msgAtt({ originalName: '보고서.pdf', mimeType: 'application/octet-stream' })).mimeType).toBe('application/pdf')
    expect(teamChatAttachmentItem(3, msgAtt({ originalName: 'logo.svg', mimeType: 'application/octet-stream' })).mimeType).toBe('application/octet-stream')
  })
  it('활성 드라이브 링크는 ✨·드라이브에서 열기, ☁ 없음', () => {
    const it = teamChatDriveLinkItem(3, 42, link())
    expect(it).toMatchObject({
      key: 'msg:42:drive:70',
      contentPath: '/messaging/channels/3/messages/42/drive-links/70/content',
      downloadPath: '/messaging/channels/3/messages/42/drive-links/70/content',
      summaryDriveFileId: 70,
      driveOpen: { spaceId: 1, driveFileId: 70, name: '기획안.pdf' },
      aiRefs: { source: 'drive', driveFileId: 70 },
      unavailable: false,
    })
    expect(it.importTarget).toBeUndefined()
    expect(it.sourceLink).toBeUndefined()
  })
  it('원본이 휴지통·삭제된 링크는 unavailable, ✨·드라이브에서 열기 없음', () => {
    const it = teamChatDriveLinkItem(3, 42, link({ availability: 'DELETED' }))
    expect(it.unavailable).toBe(true)
    expect(it.summaryDriveFileId).toBeUndefined()
    expect(it.driveOpen).toBeUndefined()
    // 열 수 없는 원본은 AI 에게도 읽을 식별자를 주지 않는다.
    expect(it.aiRefs).toBeUndefined()
  })
})

describe('issueChatAttachmentItem / issueChatDriveLinkItem', () => {
  it('이슈 채팅 업로드는 스레드 메시지 첨부 경로·cmsg 키, ☁ 만', () => {
    expect(issueChatAttachmentItem(8, msgAtt({ mimeType: 'text/plain', originalName: 'a.txt' }))).toEqual({
      key: 'cmsg:42:file:5', name: 'a.txt', mimeType: 'text/plain', sizeBytes: 10,
      contentPath: '/chat/threads/8/messages/42/attachments/5/content',
      downloadPath: '/chat/threads/8/messages/42/attachments/5/content',
      previewPath: '/chat/threads/8/messages/42/attachments/5/preview',
      importTarget: { kind: 'file', fileId: 5 },
      // issueKey 는 묶음이 모른다 — 화면 컨텍스트가 이슈 상세의 issueKey 로 채운다(overlayScreenContext).
      aiRefs: { source: 'issue_chat', messageId: 42, attachmentId: 5 },
    })
  })
  it('이슈 채팅 드라이브 링크는 링크 경로 + ✨', () => {
    expect(issueChatDriveLinkItem(8, 42, link())).toMatchObject({
      key: 'cmsg:42:drive:70',
      contentPath: '/chat/threads/8/messages/42/drive-links/70/content',
      summaryDriveFileId: 70,
      unavailable: false,
    })
    expect(issueChatDriveLinkItem(8, 42, link({ availability: 'TRASHED' })).unavailable).toBe(true)
  })
})

describe('homeChatAttachmentItem', () => {
  it('메인 AI 채팅은 세션 첨부 경로·home:{fileId} 키, ✨·☁·원본 이동이 없다', () => {
    const a: HomeUploadedFile = { fileId: 77, originalName: 'shot.png', mimeType: 'image/png', sizeBytes: 9 }
    expect(homeChatAttachmentItem('s-1', a)).toEqual({
      key: 'home:77', name: 'shot.png', mimeType: 'image/png', sizeBytes: 9,
      contentPath: '/home/sessions/s-1/attachments/77/content',
      downloadPath: '/home/sessions/s-1/attachments/77/content',
      previewPath: '/home/sessions/s-1/attachments/77/preview',
      // 이 대화의 첨부는 read_chat_attachment({fileId}) 로 읽는다.
      aiRefs: { fileId: 77 },
    })
  })
})

describe('채팅 키는 다른 호스트 파서에 잡히지 않는다', () => {
  it('드라이브·이슈(parseViewerKey)·메일·첨부 모아보기 정규화가 채팅 키를 자기 키로 보지 않는다', () => {
    const keys = [
      teamChatAttachmentItem(3, msgAtt()).key,
      teamChatDriveLinkItem(3, 42, link()).key,
      issueChatAttachmentItem(8, msgAtt()).key,
      issueChatDriveLinkItem(8, 42, link()).key,
      homeChatAttachmentItem('s', { fileId: 1, originalName: 'a', mimeType: 'image/png', sizeBytes: 1 }).key,
    ]
    for (const k of keys) {
      expect(parseViewerKey(k)).toBeNull()
      expect(isMailViewerKey(k)).toBe(false)
      expect(normalizeAttachmentPreviewKey(k)).toBe(k)
    }
    // 팀 채팅과 이슈 채팅은 같은 메시지 id·파일 id 라도 키가 다르다.
    expect(keys[0]).not.toBe(keys[2])
  })
})

describe('드라이브 링크 형식', () => {
  it('링크 형식도 정규화·파일명 추론을 거친다(대소문자·파라미터·octet-stream)', () => {
    expect(teamChatDriveLinkItem(3, 42, link({ mimeType: 'Application/PDF; x=1' })).mimeType).toBe('application/pdf')
    expect(issueChatDriveLinkItem(8, 42, link({ name: '표.csv', mimeType: 'application/octet-stream' })).mimeType).toBe('text/csv')
  })
})

describe('parseChatViewerKey / findChatBundle / findHomeChatBundle', () => {
  it('키를 표면·메시지 id(또는 fileId)로 읽는다 — 다른 형식은 null', () => {
    expect(parseChatViewerKey('msg:42:file:5')).toEqual({ surface: 'msg', messageId: 42 })
    expect(parseChatViewerKey('cmsg:7:drive:70')).toEqual({ surface: 'cmsg', messageId: 7 })
    expect(parseChatViewerKey('home:77')).toEqual({ surface: 'home', fileId: 77 })
    for (const k of [null, 'file:5', 'msg:x:file:5', 'msg:1:mail:2', 'home:', 'turn:1:file:2']) expect(parseChatViewerKey(k)).toBeNull()
  })

  const m42 = { id: 42, attachments: [msgAtt()], driveLinks: [link()] }
  it('키의 메시지를 목록에서 찾아 그 메시지 묶음을 다시 만든다(업로드 → 링크 순)', () => {
    const b = findChatBundle('msg:42:drive:70', 'msg', [{ id: 1 }, m42], (m) => teamChatBundle(3, m))
    expect(b?.map((i) => i.key)).toEqual(['msg:42:file:5', 'msg:42:drive:70'])
  })
  it('다른 표면 키·목록에 없는 메시지·삭제·미확정·묶음에 없는 항목이면 null', () => {
    const build = (m: typeof m42) => teamChatBundle(3, m)
    expect(findChatBundle('cmsg:42:file:5', 'msg', [m42], build)).toBeNull()
    expect(findChatBundle('msg:43:file:5', 'msg', [m42], build)).toBeNull()
    expect(findChatBundle('msg:42:file:5', 'msg', [{ ...m42, deleted: true }], build)).toBeNull()
    expect(findChatBundle('msg:42:file:9', 'msg', [m42], build)).toBeNull()
    expect(findChatBundle(null, 'msg', [m42], build)).toBeNull()
    expect(findChatBundle('cmsg:42:file:5', 'cmsg', [m42], (m) => issueChatBundle(8, m))?.length).toBe(2)
  })
  it('메인 AI 는 그 fileId 가 든 턴이 묶음, 세션이 없으면 null', () => {
    const a = (fileId: number) => ({ fileId, originalName: `f${fileId}`, mimeType: 'image/png', sizeBytes: 1 })
    const turns = [{ attachments: [a(1), a(2)] }, {}, { attachments: [a(3)] }]
    expect(findHomeChatBundle('home:2', 's', turns)?.map((i) => i.key)).toEqual(['home:1', 'home:2'])
    expect(findHomeChatBundle('home:3', 's', turns)?.length).toBe(1)
    expect(findHomeChatBundle('home:9', 's', turns)).toBeNull()
    expect(findHomeChatBundle('home:1', null, turns)).toBeNull()
  })
})

describe('itemPreviewKind — 변환 미리보기 판정(WP-431)', () => {
  const hwp = { id: 80, fileId: 300, name: '보고서.hwp', mimeType: 'application/x-hwp', sizeBytes: 10 } as DriveFile
  it('드라이브 HWP 는 변환 PDF 경로를 갖고 CONVERTED_PDF', () => {
    const it = driveFileItem(hwp)
    expect(it.previewPath).toBe('/drive/files/80/preview')
    expect(itemPreviewKind(it)).toBe('CONVERTED_PDF')
  })
  it('드라이브 파일 형식 별칭은 정규형으로 맞춘다(haansofthwp → x-hwp)', () => {
    const it = driveFileItem({ ...hwp, mimeType: 'application/haansofthwp' })
    expect(it.mimeType).toBe('application/x-hwp')
    expect(itemPreviewKind(it)).toBe('CONVERTED_PDF')
  })
  it('이슈 첨부·이슈 드라이브 링크의 HWP 도 변환 경로를 갖고 CONVERTED_PDF(WP-1457)', () => {
    const a = { fileId: 6, originalName: '보고서.hwp', mimeType: 'application/x-hwp', sizeBytes: 3 } as IssueAttachment
    const issue = issueAttachmentItem('WP', 12, a)
    expect(issue.previewPath).toBe('/projects/WP/issues/12/attachments/6/preview')
    expect(itemPreviewKind(issue)).toBe('CONVERTED_PDF')
    const l = { driveFileId: 81, fileId: 301, name: '보고서.hwp', mimeType: 'application/x-hwp', sizeBytes: 3, spaceId: 1, availability: 'ACTIVE' } as OpenDriveLink
    const link = issueDriveLinkItem('WP', 12, l)
    expect(link.previewPath).toBe('/projects/WP/issues/12/drive-links/81/preview')
    expect(itemPreviewKind(link)).toBe('CONVERTED_PDF')
  })
  it('변환 대상이 아닌 드라이브 파일(xlsx)은 previewPath 가 있어도 원래 렌더러(XLSX)', () => {
    const it = driveFileItem({ ...hwp, name: 'a.xlsx', mimeType: XLSX })
    expect(it.previewPath).toBeDefined()
    expect(itemPreviewKind(it)).toBe('XLSX')
  })
  it('범용 형식 첨부도 파일명 확장자로 HWP 를 알아본다', () => {
    expect(attachmentMime('application/octet-stream', '보고서.hwp')).toBe('application/x-hwp')
  })
})

// WP-1262: HTML 항목에만 보안 점검 경로(`…/content` → `…/security-check`)가 붙는다.
describe('securityCheckPath', () => {
  const htmlFile = { ...file, id: 71, mimeType: 'text/html; charset=utf-8', name: 'a.html' } as DriveFile
  const attachment = (mimeType: string) => ({ fileId: 5, originalName: 'a.html', mimeType, sizeBytes: 1 }) as IssueAttachment
  const link = (over: Partial<OpenDriveLink> = {}) =>
    ({ driveFileId: 8, name: 'l.html', mimeType: 'text/html', sizeBytes: 1, availability: 'ACTIVE', spaceId: 1, ...over }) as OpenDriveLink
  const upload = (over: Partial<HomeUploadedFile> = {}) =>
    ({ fileId: 6, originalName: 'h.html', mimeType: 'text/html', sizeBytes: 1, ...over }) as HomeUploadedFile

  it('siblingPath_replacesTrailingContent', () => {
    expect(siblingPath('/drive/files/1/content', 'security-check')).toBe('/drive/files/1/security-check')
  })

  it('driveFileItem_hasPath_whenHtmlWithCharsetParam', () => {
    expect(driveFileItem(htmlFile).securityCheckPath).toBe('/drive/files/71/security-check')
    expect(driveFileItem(file).securityCheckPath).toBeUndefined()
  })

  it('virtualAttachmentItem_hasPath_whenHtml', () => {
    const v = { fileId: 3, name: 'a.html', mimeType: 'text/html', sizeBytes: 1, downloadUrl: '/api/v1/projects/WP/issues/1/attachments/3/content', deepLink: '/x' } as VirtualAttachment
    expect(virtualAttachmentItem(v).securityCheckPath).toBe('/api/v1/projects/WP/issues/1/attachments/3/security-check')
  })

  it('issueAttachmentItem_hasPath_whenMimeHasCharsetParam', () => {
    // WP-1457: 이슈 첨부 형식도 채팅·링크처럼 정규화(attachmentMime)해 파라미터가 붙은 원문 mime 도 text/html —
    // 본문이 HTML 로 그려지므로 점검 카드도 함께 둔다(본문과 패널이 늘 같은 판정).
    const item = issueAttachmentItem('WP', 1, attachment('text/html; charset=utf-8'))
    expect(item.mimeType).toBe('text/html')
    expect(item.securityCheckPath).toBe('/projects/WP/issues/1/attachments/5/security-check')
  })

  it('issueAttachmentItem_hasPath_onlyForHtml', () => {
    expect(issueAttachmentItem('WP', 1, attachment('text/html')).securityCheckPath).toMatch(/\/security-check$/)
    expect(issueAttachmentItem('WP', 1, attachment('application/pdf')).securityCheckPath).toBeUndefined()
  })

  it('issueDriveLinkItem_hasPath_onlyWhenActive', () => {
    expect(issueDriveLinkItem('WP', 1, link()).securityCheckPath).toBe('/projects/WP/issues/1/drive-links/8/security-check')
    expect(issueDriveLinkItem('WP', 1, link({ availability: 'TRASHED' })).securityCheckPath).toBeUndefined()
  })

  it('homeAndMailAndChatItems_havePath_whenHtml', () => {
    expect(homeChatAttachmentItem('s1', upload()).securityCheckPath).toMatch(/\/security-check$/)
    expect(homeChatAttachmentItem('s1', upload({ mimeType: 'application/pdf', originalName: 'x.pdf' })).securityCheckPath).toBeUndefined()
    const mail = { id: 4, filename: 'm.html', contentType: 'text/html', sizeBytes: 1 } as EmailAttachmentMeta
    expect(mailAttachmentItem(mail).securityCheckPath).toBe('/mail/attachments/4/security-check')
    const team = teamChatBundle(2, { id: 9, attachments: [upload() as unknown as MessageAttachment], driveLinks: [link()] })
    expect(team.map((i) => i.securityCheckPath)).toEqual([
      '/messaging/channels/2/messages/9/attachments/6/security-check',
      '/messaging/channels/2/messages/9/drive-links/8/security-check',
    ])
  })
})

// WP-1457: 문서(DOCX·HWP·PPTX)는 어디서 열든 서버 변환 PDF — 첨부·링크마다 `/content` 옆 `/preview` 를 쓴다.
describe('previewPath — 출처별 변환 경로(WP-1457)', () => {
  /** 출처별 항목 빌더 — 이름·형식만 바꿔 같은 파일을 각 화면에서 연 항목을 만든다. */
  const builders: [string, (name: string, mimeType: string) => ViewerItem][] = [
    ['드라이브', (name, mimeType) => driveFileItem({ id: 80, fileId: 300, name, mimeType, sizeBytes: 1 } as DriveFile)],
    ['메일', (name, mimeType) => mailAttachmentItem({ id: 7, filename: name, contentType: mimeType, sizeBytes: 1, contentId: null })],
    ['이슈 첨부', (name, mimeType) => issueAttachmentItem('WP', 12, { fileId: 5, originalName: name, mimeType, sizeBytes: 1 } as IssueAttachment)],
    ['팀 채팅 업로드', (name, mimeType) => teamChatBundle(3, { id: 9, attachments: [msgAtt({ originalName: name, mimeType, messageId: 9 })] })[0]],
    ['이슈챗 업로드', (name, mimeType) => issueChatBundle(4, { id: 9, attachments: [msgAtt({ originalName: name, mimeType, messageId: 9 })] })[0]],
    ['메인 AI 첨부', (name, mimeType) => homeChatAttachmentItem('s1', { fileId: 5, originalName: name, mimeType, sizeBytes: 1 })],
    ['이슈 드라이브 링크', (name, mimeType) => issueDriveLinkItem('WP', 12, link({ driveFileId: 80, name, mimeType }))],
    ['팀 채팅 드라이브 링크', (name, mimeType) => teamChatBundle(3, { id: 9, driveLinks: [link({ driveFileId: 80, name, mimeType })] })[0]],
    ['이슈챗 드라이브 링크', (name, mimeType) => issueChatBundle(4, { id: 9, driveLinks: [link({ driveFileId: 80, name, mimeType })] })[0]],
    ...(['ISSUE', 'CHAT_MESSAGE', 'MESSAGE'] as const).map((sourceType): [string, (name: string, mimeType: string) => ViewerItem] => [
      `모아보기 ${sourceType}`,
      (name, mimeType) => virtualAttachmentItem({
        fileId: 5, name, mimeType, sizeBytes: 1, sourceType, downloadUrl: '/api/v1/projects/WP/issues/12/attachments/5/content', deepLink: '/x',
      } as VirtualAttachment),
    ]),
  ]
  const docs: [string, string][] = [['a.docx', DOCX], ['a.hwp', HWP], ['a.pptx', PPTX]]

  it.each(builders.flatMap(([source, build]) => docs.map(([name, mime]) => [source, name, build(name, mime)] as const)))(
    '변환 대상은 출처 어디서든 CONVERTED_PDF — %s %s',
    (_source, _name, item) => {
      expect(item.previewPath).toMatch(/\/preview$/)
      expect(itemPreviewKind(item)).toBe('CONVERTED_PDF')
    },
  )

  it.each(builders)('XLSX·XLS 는 previewPath 가 있어도 XLSX — %s', (_source, build) => {
    expect(itemPreviewKind(build('a.xlsx', XLSX))).toBe('XLSX')
    expect(itemPreviewKind(build('a.xls', XLS))).toBe('XLSX')
  })

  it('previewPath 는 /content 를 /preview 로', () => {
    expect(siblingPath('/drive/files/1/content', 'preview')).toBe('/drive/files/1/preview')
    // 끝이 /content 가 아니면(모르는 출처) 경로를 만들지 않는다.
    expect(siblingPath('/api/v1/wiki/x/file.docx', 'preview')).toBeUndefined()
    expect(siblingPath('/a/content/b', 'preview')).toBeUndefined()
    const paths = builders.filter(([s]) => s !== '드라이브' && s !== '메일').map(([source, build]) => [source, build('a.docx', DOCX).previewPath])
    expect(Object.fromEntries(paths)).toEqual({
      '이슈 첨부': '/projects/WP/issues/12/attachments/5/preview',
      '팀 채팅 업로드': '/messaging/channels/3/messages/9/attachments/5/preview',
      '이슈챗 업로드': '/chat/threads/4/messages/9/attachments/5/preview',
      '메인 AI 첨부': '/home/sessions/s1/attachments/5/preview',
      '이슈 드라이브 링크': '/projects/WP/issues/12/drive-links/80/preview',
      '팀 채팅 드라이브 링크': '/messaging/channels/3/messages/9/drive-links/80/preview',
      '이슈챗 드라이브 링크': '/chat/threads/4/messages/9/drive-links/80/preview',
      '모아보기 ISSUE': '/api/v1/projects/WP/issues/12/attachments/5/preview',
      '모아보기 CHAT_MESSAGE': '/api/v1/projects/WP/issues/12/attachments/5/preview',
      '모아보기 MESSAGE': '/api/v1/projects/WP/issues/12/attachments/5/preview',
    })
  })

  it('변환 경로가 없는 출처의 DOCX 는 UNSUPPORTED', () => {
    const v = (o: Partial<VirtualAttachment>) =>
      virtualAttachmentItem({ fileId: 5, name: 'a.docx', mimeType: DOCX, sizeBytes: 1, deepLink: '/x', ...o } as VirtualAttachment)
    const items = [
      // 노트 첨부 — 서버가 /preview 를 두지 않는다.
      v({ sourceType: 'WIKI', downloadUrl: '/api/v1/wiki/pages/3/attachments/5/content' }),
      // 이슈 본문 이미지 — 첨부 /preview 가드가 본문 이미지를 404 로 거절한다.
      v({ sourceType: 'ISSUE', kind: 'BODY_IMAGE', downloadUrl: '/api/v1/projects/WP/issues/12/attachments/5/content' }),
      // 경로가 /content 로 끝나지 않는 행.
      v({ sourceType: 'ISSUE', downloadUrl: '/api/v1/somewhere/5' }),
      // 휴지통 드라이브 링크 — 열 수 없다.
      issueDriveLinkItem('WP', 12, link({ name: 'a.docx', mimeType: DOCX, availability: 'TRASHED' })),
    ]
    for (const it of items) {
      expect(it.previewPath).toBeUndefined()
      expect(itemPreviewKind(it)).toBe('UNSUPPORTED')
    }
  })

  it('octet-stream 으로 저장된 보고서.DOCX 이슈 첨부·팀 채팅 업로드·모아보기도 CONVERTED_PDF', () => {
    const octet = 'application/octet-stream'
    const issue = issueAttachmentItem('WP', 12, { fileId: 5, originalName: '보고서.DOCX', mimeType: octet, sizeBytes: 1 } as IssueAttachment)
    const team = teamChatBundle(3, { id: 9, attachments: [msgAtt({ originalName: '보고서.DOCX', mimeType: octet, messageId: 9 })] })[0]
    const virtual = virtualAttachmentItem({
      fileId: 5, name: '보고서.DOCX', mimeType: octet, sizeBytes: 1, sourceType: 'MESSAGE', downloadUrl: '/api/v1/messaging/channels/3/messages/9/attachments/5/content', deepLink: '/x',
    } as VirtualAttachment)
    for (const it of [issue, team, virtual]) {
      expect(it.mimeType).toBe(DOCX)
      expect(itemPreviewKind(it)).toBe('CONVERTED_PDF')
    }
  })
})

// WP-3317: 잠긴 링크는 열 수 없어 뷰어 묶음에서 뺀다.
describe('chatBundle — 잠긴 드라이브 링크', () => {
  const locked: DriveLink = { locked: true, linkId: 70, createdById: 1, createdAt: '2026-01-01T00:00:00Z' }
  const open = {
    locked: false, linkId: 2, driveFileId: 70, fileId: 200, name: '열린.txt', mimeType: 'text/plain', sizeBytes: 1,
    hasThumbnail: false, spaceId: 1, spaceName: '팀', availability: 'ACTIVE', createdById: 1, createdAt: '2026-01-01T00:00:00Z',
  } satisfies DriveLink

  it('팀·이슈 채팅 묶음 모두 열 수 있는 링크만 담는다', () => {
    expect(teamChatBundle(3, { id: 9, driveLinks: [locked, open] }).map((i) => i.key)).toEqual(['msg:9:drive:70'])
    expect(issueChatBundle(4, { id: 9, driveLinks: [locked, open] }).map((i) => i.key)).toEqual(['cmsg:9:drive:70'])
  })
})
