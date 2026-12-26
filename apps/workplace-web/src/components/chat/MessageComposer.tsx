// 메시지 작성기 — RichInput(@멘션) 기반. Enter 전송·Shift+Enter 줄바꿈은 RichInput 이 처리.
// 한 줄 레이아웃 [＋] [입력] [보내기](WP-235). ＋ 메뉴(ComposerAttachMenu)·이미지 붙여넣기·파일 드롭 → 즉시 사전 업로드(pending 칩),
// 전송 시 fileIds 동봉. 드라이브 링크: ＋ → 드라이브에서 링크(피커는 ComposerAttachMenu 소유) → pending 칩, 전송 시 driveFileIds 동봉.
// 본문이 비어도 첨부/드라이브 링크가 있으면 전송 허용(첨부만 있는 메시지).
// keepDraft(채널·DM 본문 작성칸)면 보내지 않은 글을 대화마다 localStorage 에 남겨 되살린다(WP-3687). 첨부·드라이브 링크는 남기지 않는다.
// 보관 채널(archived)·보낼 수 없는 대화(blockedNotice, 예: 정지된 상대 — WP-723)는 입력기 대신 안내만, 단순 비활성(disabled)은 입력기를 숨긴다.
import { useEffect, useRef, useState } from 'react'

import { messagingApi } from '@/api/messaging'
import { ComposerAttachmentChips } from '@/components/chat/ComposerAttachmentChips'
import { ComposerAttachMenu } from '@/components/chat/ComposerAttachMenu'
import { ComposerDropOverlay } from '@/components/chat/ComposerDropOverlay'
import { pageGutterClass } from '@/components/layout/Page'
import { chatOverLimitMessage } from '@/components/mentions/chatFormatting'
import { convertPlaintextMentions } from '@/components/mentions/mentionSerialize'
import { RichInput, type RichInputHandle } from '@/components/mentions/RichInput'
import type { MentionCandidate } from '@/components/mentions/types'
import { type PendingFile, useAttachmentDraft } from '@/hooks/useAttachmentDraft'
import { useCommentDraftOwner } from '@/hooks/useCommentDraftOwner'
import { useComposerDraft } from '@/hooks/useComposerDraft'
import { useComposerFileDrop } from '@/hooks/useComposerFileDrop'
import { MAX_ATTACHMENTS_PER_MESSAGE } from '@/lib/attachmentLimits'
import { channelMessageDraftKey } from '@/lib/issueCommentDraft'
import { MESSAGE_PLACEHOLDER } from '@/lib/submitEnter'
import { cn } from '@/lib/utils'

import { rejectComposerFileDrop } from './composerFileDrop'
import { MessageComposerPlaceholder } from './MessageComposerPlaceholder'

/** 입력창 좌우 여백 — 데스크톱은 페이지 여백(16px) 축으로 헤더 제목·메시지와 시작선을 맞추고, 모바일은 메시지 목록(max-lg:px-3)과 같은 12px 유지. */
const composerGutterClass = cn(pageGutterClass, 'max-lg:px-3')

type MessageComposerProps = {
  // 첨부 사전 업로드 대상 채널.
  channelId: number
  // 첨부 업로드 함수 오버라이드 — 채널이 아직 없는 새 메시지 화면은 전송 시점까지 업로드를 미룬다(WP-99).
  // 생략하면 channelId 로 즉시 사전 업로드.
  uploadFn?: (files: File[]) => Promise<{ data: PendingFile[] }>
  // @멘션 후보 = 해당 채널/DM 의 구성원.
  members: MentionCandidate[]
  // 전송 성공 시 resolved Promise, 실패 시 rejected Promise 를 반환해야 한다.
  // RichInput clearOnSubmit 이 Promise 를 받아 성공 시에만 입력창을 비운다 (#169).
  onSend: (body: string, fileIds: number[], driveFileIds: number[]) => void | Promise<unknown>
  // 단순 비활성(수신자 미선택·전송중 등) — 입력기를 숨긴다(안내 문구 없음).
  disabled?: boolean
  // 보관된 채널 — "보관됨" 안내만 표시하고 입력기를 띄우지 않는다.
  archived?: boolean
  // 보낼 수 없는 대화의 안내 문구 — 있으면 입력기 대신 이 문구만 보인다(예: 받는 사람이 모두 정지된 DM, WP-723).
  blockedNotice?: string
  // 입력칸의 접근 가능한 이름 — 같은 화면에 작성기가 둘(본문·스레드 답글)일 때 구분하려 호출처가 넘긴다(WP-2518).
  ariaLabel?: string
  // 보내기만 막는다 — 입력한 글은 남겨 복사할 수 있다(스레드 루트가 답글을 받지 못하는 경우, WP-2716). 입력기를 숨기는 disabled·blockedNotice 와 다르다.
  sendDisabled?: boolean
  // 채널 진입 시 작성창 자리를 먼저 그리고 편집기 초기화는 다음 태스크로 미룬다(WP-2794).
  deferEditorInitialization?: boolean
  // 보내지 않은 글을 대화마다 남긴다 — 채널·DM 본문 작성칸만 켠다(스레드 답글·새 메시지는 끈 채, WP-3687).
  keepDraft?: boolean
}

/**
 * keepDraft 면 초안 키(사용자·워크스페이스·대화)가 바뀔 때 입력칸을 새로 만든다 — 쓰던 글·첨부가 다른 대화로 넘어가지 않게.
 * 끄면 key 가 고정이라 다시 마운트하지 않는다.
 */
export function MessageComposer({ keepDraft = false, ...props }: MessageComposerProps) {
  const owner = useCommentDraftOwner()
  const draftKey = keepDraft && owner ? channelMessageDraftKey(owner, props.channelId) : null
  const instanceKey = keepDraft ? (draftKey ?? `channel:${props.channelId}`) : 'no-draft'
  return <ConversationComposer key={instanceKey} draftKey={draftKey} {...props} />
}

/** 대화 하나의 작성칸 — 안내·숨김을 가르고, 그 사이에도 남아야 하는 첨부 초안을 들고 있는다. */
function ConversationComposer({
  uploadFn,
  disabled = false,
  archived = false,
  blockedNotice,
  ...props
}: Omit<MessageComposerProps, 'keepDraft'> & { draftKey: string | null }) {
  // 첨부 초안 상태 — 파일 사전 업로드(pending) + 드라이브 링크(pendingDrive) + 개인 스페이스(드라이브 피커 시작 위치).
  // uploadFn 으로 팀 채팅 업로드 API 주입 (#358 공유 훅).
  const attachments = useAttachmentDraft(uploadFn ?? ((files) => messagingApi.uploadAttachments(props.channelId, files)), {
    rejectOversize: true,
    maxFiles: MAX_ATTACHMENTS_PER_MESSAGE,
  })

  // 보관된 채널·보낼 수 없는 대화는 입력기를 띄우지 않고 안내만 표시(전송 자체를 차단).
  const notice = archived ? '이 채널은 보관되었습니다' : blockedNotice
  if (notice) {
    return (
      <div className={cn('border-t py-3', composerGutterClass)}>
        <p className="text-sm text-muted-foreground" data-testid="composer-blocked-notice">
          {notice}
        </p>
      </div>
    )
  }

  // 단순 비활성(수신자 미선택·전송중 등)은 입력기를 숨긴다 — "보관됨" 오표시 방지.
  if (disabled) {
    return null
  }

  return <ComposerInput attachments={attachments} {...props} />
}

/**
 * 실제 입력칸 — 초안 되살리기·저장·전송 중 표시는 useComposerDraft 가 맡는다.
 * 보일 때만 마운트한다: 안내가 떴다 사라지면 저장된 글을 다시 읽어, 처음 되살린 글(이미 보냈을 수 있다)이 다시 뜨지 않는다.
 */
function ComposerInput({
  attachments,
  draftKey,
  members,
  onSend,
  ariaLabel = '채팅 메시지 작성',
  sendDisabled = false,
  deferEditorInitialization = false,
}: Pick<MessageComposerProps, 'members' | 'onSend' | 'ariaLabel' | 'sendDisabled' | 'deferEditorInitialization'> & {
  attachments: ReturnType<typeof useAttachmentDraft>
  draftKey: string | null
}) {
  const {
    pending,
    pendingDrive,
    uploading,
    hasAny,
    fileIds,
    driveFileIds,
    spacesResolved,
    personalSpaceId,
    onFiles,
    removeFile,
    removeDrive,
    addDrive,
    commitSent,
  } = attachments
  // 입력창 영역 파일 드롭 → 사전 업로드(WP-235). 편집기가 준비되면 첨부 드롭과 안내를 켠다.
  const { isDragging, dropProps } = useComposerFileDrop(onFiles)

  const inputRef = useRef<RichInputHandle>(null)
  const { seed, locked, onBodyChange, send } = useComposerDraft(draftKey, inputRef)

  const [editorReady, setEditorReady] = useState(false)
  const showPlaceholder = deferEditorInitialization && !editorReady
  // 아직 파일을 받을 수 없는 동안(편집기 준비 전·앞 전송 대기).
  const blocked = showPlaceholder || locked

  // 첫 프레임에 페인트할 기회를 준 뒤 별도 태스크에서 TipTap 을 마운트한다.
  // 프레임 전이나 타이머 대기 중 채널을 나가면 해당 예약을 취소한다.
  useEffect(() => {
    if (!showPlaceholder) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        setEditorReady(true)
      }, 0)
    })
    return () => {
      cancelAnimationFrame(frame)
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [showPlaceholder])

  // 본문·첨부·드라이브 링크 모두 비면 전송 차단. 전송 성공 시 보낸 첨부만 뺌 (#169, WP-1868).
  // RichInput clearOnSubmit 이 반환된 Promise 를 보고 성공 시에만 입력창을 비운다.
  const handleSubmit = async (body: string): Promise<void> => {
    // #366: 평문으로 입력한 @에이전트 멘션을 <@id> 로 변환 — AI 트리거 누락 방지.
    const trimmed = convertPlaintextMentions(body, members).trim()
    if (!trimmed && !hasAny) return
    // 초안에서 덜어 낼 글은 변환 전 원문이다 — 저장한 글과 같아야 지워진다.
    await send(body, async () => onSend(trimmed, fileIds, driveFileIds))
    // 성공 경로에서만 도달(실패면 throw 로 초안 유지). 이 render 의 id 가 곧 보낸 목록이라 전송 중 붙인 첨부는 남는다(WP-1868).
    commitSent(fileIds, driveFileIds)
  }

  return (
    <div
      className={cn('relative border-t py-3', composerGutterClass, locked && 'cursor-wait opacity-60')}
      data-testid="message-composer"
      // 잠긴 동안에도 파일 드롭은 여기서 삼킨다 — inert 를 이 칸에 걸면 드롭이 빠져나가 브라우저가 파일을 연다.
      {...(blocked ? { onDragOver: rejectComposerFileDrop, onDrop: rejectComposerFileDrop } : dropProps)}
    >
      {!blocked && isDragging && <ComposerDropOverlay />}
      {/* 앞 칸의 전송이 끝날 때까지 통째로 잠근다(WP-3687). */}
      <div inert={locked} data-testid="message-composer-body">
        <ComposerAttachmentChips
          testIdPrefix="composer"
          pending={pending}
          pendingDrive={pendingDrive}
          onRemoveFile={removeFile}
          onRemoveDrive={removeDrive}
        />
        {showPlaceholder ? (
          <MessageComposerPlaceholder />
        ) : (
          <RichInput
            // 앞 전송이 끝나 보낸 글을 걷어 낼 때만 다시 만든다 — 첨부와 편집기 준비 상태는 그대로다.
            key={seed.n}
            ref={inputRef}
            initialBody={seed.body}
            initialMentions={seed.mentions}
            onBodyChange={onBodyChange}
            ariaLabel={ariaLabel}
            members={members}
            onSubmit={handleSubmit}
            clearOnSubmit
            // 첨부/드라이브 링크가 있으면 본문이 비어도 전송 허용.
            allowEmptySubmit={hasAny}
            disableWhenEmpty
            placeholder={MESSAGE_PLACEHOLDER}
            submitLabel={uploading ? '업로드 중…' : '보내기'}
            submitDisabled={uploading || sendDisabled}
            // 서식 기호까지 센 저장 본문(마크다운) 기준 — 서버 상한과 같은 기준이다(WP-101).
            maxLength={4000}
            overLimitMessage={chatOverLimitMessage}
            inlineSubmit
            // 서식 입력(WP-101) — 「Aa」 로 여닫는 서식 도구 줄 + 단축키·마크다운 입력 규칙.
            formatting
            onFiles={onFiles}
            leftActions={
              <ComposerAttachMenu
                testIdPrefix="composer"
                onFiles={onFiles}
                personalSpaceId={personalSpaceId}
                spacesResolved={spacesResolved}
                onAddDrive={addDrive}
              />
            }
            inputTestId="message-composer-input"
            submitTestId="message-composer-submit"
          />
        )}
      </div>
    </div>
  )
}
