// 게시글 폼(WP-3158) — 글쓰기·고치기(BoardPostEditorPage)와 AI 초안 화면(BoardDraftEditorPage, WP-3169)이 함께 쓴다.
// 폼은 열 때 받은 값을 붙잡고, 뒤의 재조회·권한 변화로 다시 채우거나 닫지 않는다 — 쓰던 글을 지키고, 고칠 때는 연 때의 version 으로 저장해
// 그사이 남이 고쳤으면 서버가 409 로 알려 준다.
import { Loader2 } from 'lucide-react'
import { type KeyboardEvent, useCallback, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { boardsApi } from '@/api/boards'
import { AiLabel } from '@/components/ai/AiLabel'
import { DraftAttachmentList } from '@/components/attachments/AttachmentList'
import { ComposerDropOverlay } from '@/components/chat/ComposerDropOverlay'
import { IssueBodyImageButton } from '@/components/issue/IssueBodyImageButton'
import { Page, pageReadingWidthClass } from '@/components/layout/Page'
import { boardImageSource } from '@/components/mentions/bodyImageSource'
import { RichInput, type RichInputHandle } from '@/components/mentions/RichInput'
import { type MentionUser, toMentionUser } from '@/components/mentions/types'
import { Button } from '@/components/ui/button'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useBoardMentionCandidates, useSaveBoardPost } from '@/hooks/queries/useBoardPost'
import { useBoard } from '@/hooks/queries/useBoards'
import { useAttachmentDraft } from '@/hooks/useAttachmentDraft'
import { useAuth } from '@/hooks/useAuth'
import { useComposerFileDrop } from '@/hooks/useComposerFileDrop'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useRestoreFocusOnExit } from '@/hooks/useRestoreFocusOnExit'
import { apiErrorStatus, extractApiError, extractApiErrorCode, handleApiError } from '@/lib/api-error'
import { toAttachmentFile, toPending, uploadEach } from '@/lib/attachmentDraft'
import { createdAtError, fromKstInput, toKstInput } from '@/lib/boardAuthorship'
import { effectiveNotice, NO_NOTICE, NOTICE_FIELDS, noticeError, type NoticeKey, sameNotice } from '@/lib/boardNotice'
import { boardDraftsPath, boardPath, boardPostPath } from '@/lib/boardPaths'
import { isIncompleteDateInput } from '@/lib/dateInput'
import { kstDateKey } from '@/lib/formatters'
import { isImeComposing } from '@/lib/imeKey'
import { isSameBody } from '@/lib/issueDraft'
import { displayNameOf } from '@/lib/utils'
import type { BoardPostDetail, BoardPostDraftDetail, BoardPostNotice } from '@/types/board'

import { type BoardAuthor, BoardAuthorshipFields } from './BoardAuthorshipFields'
import { BoardNoticeFields } from './BoardNoticeFields'
import { BoardPostBody } from './BoardPostBody'
import { ConfirmDiscard, SaveFailureBanner } from './SaveConflict'
import { useLeaveGuard } from './useLeaveGuard'

const MAX_ATTACHMENTS = 20
const MAX_TITLE_LENGTH = 200
/** 서버(SavePostRequest.BODY_MAX)와 같은 값 — 둘 다 UTF-16 단위로 센다. */
const MAX_BODY_LENGTH = 1_000_000

const DISCARD_DESCRIPTION = '저장하지 않은 제목·본문·첨부·필독·상단 고정 변경이 사라집니다.'
/** 작성자·작성일 칸이 보일 때(WP-3446). */
const DISCARD_DESCRIPTION_AUTHORSHIP = '저장하지 않은 제목·본문·첨부·필독·상단 고정·작성자·작성일 변경이 사라집니다.'

/** 저장이 거절된 사유. conflict 는 남이 먼저 고친 것, draftGone 은 게시하려던 초안이 이미 게시·버려진 것. */
type SaveFailure = { conflict: boolean; message: string; draftGone?: boolean }

function saveFailure(error: unknown): SaveFailure {
  if (apiErrorStatus(error) === 409 && extractApiErrorCode(error) === 'BOARD_POST_CONFLICT') {
    return { conflict: true, message: '다른 사람이 먼저 고쳤습니다' }
  }
  if (apiErrorStatus(error) === 409 && extractApiErrorCode(error) === 'BOARD_DRAFT_GONE') {
    return {
      conflict: false,
      draftGone: true,
      message: '이미 게시했거나 버린 초안입니다. 필요하면 내용을 복사해 새 글로 올려 주세요',
    }
  }
  return { conflict: false, message: extractApiError(error, '글을 저장하지 못했습니다') }
}

/** 새 글의 멘션 — 참조가 바뀌지 않게 한 값을 쓴다. */
const NO_MENTIONS: MentionUser[] = []

/** 글에 저장된 필독·상단 고정 날짜(WP-3167) — 옛 응답에 칸이 없으면 끈 것이다(롤링 배포). */
const noticeOf = (post: BoardPostDetail | undefined): BoardPostNotice =>
  post ? { mustReadUntil: post.mustReadUntil ?? null, pinnedUntil: post.pinnedUntil ?? null } : NO_NOTICE

/** post 가 있으면 고치기, 없으면 새 글. draft 는 새 글을 채워 여는 AI 초안(WP-3169)이다. */
export function BoardPostForm({
  boardId,
  post,
  draft,
}: {
  boardId: number
  post?: BoardPostDetail
  draft?: BoardPostDraftDetail
}) {
  // 지금 폼의 기준 값 — 「새로 불러오기」만 바꾼다. seed 는 본문 편집칸을 새 원문으로 다시 만드는 번호.
  const [base, setBase] = useState(() => ({ post, seed: 0 }))
  // 폼을 채운 원래 값 — 고치던 글이거나 AI 초안. dirty 판정의 기준이기도 하다.
  const source = base.post ?? draft
  const [title, setTitle] = useState(source?.title ?? '')
  const [body, setBody] = useState(source?.body ?? '')
  const [notice, setNotice] = useState(() => noticeOf(post))
  // 이 폼에서 손댄 필독·상단 고정 칸.
  const [touchedNotice, setTouchedNotice] = useState<Partial<Record<NoticeKey, boolean>>>({})
  const [noticeErrors, setNoticeErrors] = useState<Partial<Record<NoticeKey, string>>>({})
  const mustReadRef = useRef<HTMLInputElement>(null)
  const pinnedRef = useRef<HTMLInputElement>(null)
  // 작성자·작성일(WP-3446) — 테넌트 관리자에게만. 쓰던 칸이 사라지지 않게 폼을 연 때의 역할로 붙잡는다(저장 때 서버가 다시 본다).
  // AI 초안은 확인한 사람의 이름으로 올리는 자리라 보이지 않는다.
  const { user, isAdmin } = useAuth()
  const [showAuthorship] = useState(() => isAdmin && !draft)
  const me: BoardAuthor = { userId: user?.id ?? null, name: displayNameOf(user) }
  const [author, setAuthor] = useState<BoardAuthor>(() => post?.author ?? me)
  const [createdAt, setCreatedAt] = useState(() => (post ? toKstInput(post.createdAt) : ''))
  const [createdAtMessage, setCreatedAtMessage] = useState<string | null>(null)
  const createdAtRef = useRef<HTMLInputElement>(null)
  const [titleError, setTitleError] = useState<string | null>(null)
  const [imageUploading, setImageUploading] = useState(false)
  const [tab, setTab] = useState('write')
  const [failure, setFailure] = useState<SaveFailure | null>(null)
  // 초안이 사라진 뒤에는 다시 보내지 않는다 — draftId 를 떼고 보내면 두 탭에서 두 번 게시된다.
  const draftGone = failure?.draftGone ?? false
  const [confirmingReload, setConfirmingReload] = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)
  const richRef = useRef<RichInputHandle>(null)

  const isMobile = useIsMobile()
  const save = useSaveBoardPost(boardId, post?.id ?? null)
  const attachments = useAttachmentDraft((files) => uploadEach(files, (file) => boardsApi.uploadAttachment(boardId, file)), {
    drive: false,
    rejectOversize: true,
    maxFiles: MAX_ATTACHMENTS,
    limitUnit: '글',
    initial: post?.attachments.map(toPending),
  })
  const files = attachments.pending.map(toAttachmentFile)
  const drop = useComposerFileDrop((dropped) => void attachments.onFiles(dropped))
  const fileInput = useRef<HTMLInputElement>(null)

  // 쓰기 권한을 잃은 글쓴이도 글·첨부는 고치지만 새 그림과 멘션 후보는 게시판 쓰기 권한이 있어야 받는다. 상세를 못 받으면 서버에 맡긴다.
  const board = useBoard(boardId)
  const writable = board.data?.canWrite ?? board.isError
  const candidates = useBoardMentionCandidates(boardId, { enabled: writable })
  const members = (writable && candidates.data) || []
  const initialMentions: MentionUser[] = source?.mentions ?? NO_MENTIONS
  const previewMentions = useMemo(
    () => [...initialMentions, ...(candidates.data ?? []).map(toMentionUser)],
    [initialMentions, candidates.data],
  )
  const bodyMode = useMemo(() => ({ imageSource: boardImageSource(boardId) }), [boardId])
  const uploadImage = useCallback((file: File) => boardsApi.uploadImage(boardId, file).then((r) => r.data), [boardId])

  // 그림을 못 넣는 까닭 — 게시판을 아직 받는 중이면 권한 탓을 하지 않는다. 여러 번 붙여넣어도 안내는 하나다.
  const notifyImageBlocked = () =>
    toast.info(
      !board.data && !board.isError
        ? '게시판 정보를 불러오는 중입니다. 잠시 뒤 다시 넣어 주세요'
        : '게시판 글쓰기 권한이 없어 그림을 넣을 수 없습니다',
      { id: 'board-image-blocked' },
    )

  const baseNotice = noticeOf(base.post)
  // 필독·상단 고정(WP-3167) — 게시판이 켠 칸만 보인다. 게시판을 받기 전에는 저장한 값을 그대로 둔다.
  // 쓰는 동안 기능이 꺼져도 손댄 칸은 남긴다 — 넣은 날짜를 말없이 버리지 않고 그대로 보내 서버의 거절을 보이고, 끄는 순간 칸이
  // 사라져 초점을 잃지도 않게 한다(WP-3633).
  const noticeEnabled = {
    mustReadUntil: (board.data?.mustReadEnabled ?? false) || touchedNotice.mustReadUntil === true,
    pinnedUntil: (board.data?.pinEnabled ?? false) || touchedNotice.pinnedUntil === true,
  }
  const noticeRefs = { mustReadUntil: mustReadRef, pinnedUntil: pinnedRef }
  const today = kstDateKey(new Date())
  const nextNotice = effectiveNotice(notice, baseNotice, noticeEnabled)
  const noticeChanged = !sameNotice(nextNotice, baseNotice)

  const baseAuthorId = base.post ? base.post.author.userId : me.userId
  const baseCreatedAt = base.post ? toKstInput(base.post.createdAt) : ''
  const authorChanged = showAuthorship && author.userId !== baseAuthorId
  const createdAtChanged = showAuthorship && createdAt !== baseCreatedAt

  const uploading = attachments.uploading || imageUploading
  const dirty =
    uploading ||
    noticeChanged ||
    authorChanged ||
    createdAtChanged ||
    title !== (source?.title ?? '') ||
    !isSameBody(body, source?.body ?? '') ||
    attachments.fileIds.join() !== (base.post?.attachments ?? []).map((a) => a.fileId).join()
  // 취소 링크와 같은 곳 — 뒤로 갈 앱 화면이 없을 때도 여기로 나간다.
  const cancelPath = post ? boardPostPath(post.id) : draft ? boardDraftsPath : boardPath(boardId)
  const guard = useLeaveGuard(dirty, cancelPath)
  const [reloading, setReloading] = useState(false)
  const busy = uploading || reloading || save.isPending || guard.leaving
  // 저장 중에는 입력을 막는다(inert) — 그사이 친 글자는 저장에 실리지 않고 사라진다. 막히며 빠진 초점은 실패하면 돌려놓는다.
  const focusBeforeSave = useRef<HTMLElement | null>(null)
  useRestoreFocusOnExit(save.isPending, focusBeforeSave)

  // 같은 틱의 두 번 누름(단축키+클릭)을 막는다.
  const saving = useRef(false)
  // 단축키는 편집칸의 지금 원문을 넘겨받는다 — 조합 중이던 글자는 아직 body state 에 없을 수 있다.
  const submit = (nextBody = body) => {
    if (busy || draftGone || saving.current) return
    const trimmed = title.trim()
    const invalid = !trimmed
      ? '제목을 입력해 주세요'
      : trimmed.length > MAX_TITLE_LENGTH
        ? `제목은 ${MAX_TITLE_LENGTH}자까지 입력할 수 있습니다`
        : null
    setTitleError(invalid)
    if (invalid) return titleRef.current?.focus()
    const errors: Partial<Record<NoticeKey, string>> = {}
    let firstInvalid: NoticeKey | null = null
    // 「오늘」은 저장하는 때의 것 — 화면을 그린 뒤 자정(KST)이 지났을 수 있다.
    const submitDay = kstDateKey(new Date())
    for (const { key } of NOTICE_FIELDS) {
      if (!noticeEnabled[key]) continue
      const message = noticeError(notice[key], baseNotice[key], submitDay, isIncompleteDateInput(noticeRefs[key].current))
      if (!message) continue
      errors[key] = message
      firstInvalid ??= key
    }
    setNoticeErrors(errors)
    if (firstInvalid) return noticeRefs[firstInvalid].current?.focus()
    if (showAuthorship) {
      const incomplete = isIncompleteDateInput(createdAtRef.current)
      const message = createdAtError(createdAt, baseCreatedAt, new Date(), incomplete)
      setCreatedAtMessage(message)
      if (message) return createdAtRef.current?.focus()
    }
    if (nextBody.length > MAX_BODY_LENGTH) {
      return setFailure({ conflict: false, message: '글 본문은 1,000,000자까지 입력할 수 있습니다' })
    }
    saving.current = true
    focusBeforeSave.current = document.activeElement as HTMLElement | null
    setFailure(null)
    save.mutate(
      {
        title: trimmed,
        body: nextBody,
        attachmentFileIds: attachments.fileIds,
        version: base.post?.version,
        draftId: draft?.id,
        // 안 바꿨으면 빼서 서버 값을 그대로 둔다. 바꿨으면 두 날짜를 함께 보낸다.
        notice: noticeChanged ? nextNotice : undefined,
        // 바꾼 칸만 — 그대로 둔 작성일을 다시 보내면 저장된 초가 지워진다(WP-3446).
        authorId: authorChanged ? (author.userId ?? undefined) : undefined,
        createdAt: createdAtChanged && createdAt ? fromKstInput(createdAt) : undefined,
      },
      {
        onSuccess: (saved) => {
          toast.success(post ? '글을 저장했습니다' : '글을 등록했습니다')
          guard.leaveTo(boardPostPath(saved.id))
        },
        onError: (error) => setFailure(saveFailure(error)),
        onSettled: () => (saving.current = false),
      },
    )
  }

  /** 409 뒤 — 최신 글을 받아 폼을 그것으로 바꾼다. 받지 못하면 쓰던 내용을 그대로 둔다. */
  const reload = async () => {
    if (!post) return
    setReloading(true)
    try {
      const latest = (await boardsApi.post(post.id)).data
      setBase((b) => ({ post: latest, seed: b.seed + 1 }))
      setTitle(latest.title)
      setBody(latest.body)
      setNotice(noticeOf(latest))
      setTouchedNotice({})
      setNoticeErrors({})
      setAuthor(latest.author)
      setCreatedAt(toKstInput(latest.createdAt))
      setCreatedAtMessage(null)
      // 게시판이 켠 글 기능도 그사이 바뀌었을 수 있다.
      void board.refetch()
      attachments.replace(latest.attachments.map(toPending))
      setTitleError(null)
      setFailure(null)
    } catch (error) {
      handleApiError(error, '글을 불러오지 못했습니다')
    } finally {
      setReloading(false)
    }
  }

  const discardDescription = showAuthorship ? DISCARD_DESCRIPTION_AUTHORSHIP : DISCARD_DESCRIPTION
  const submitLabel = post ? '저장' : '등록'
  const submitButton = (
    <Button type="button" size="sm" onClick={() => submit()} disabled={busy || draftGone}>
      {save.isPending && <Loader2 aria-hidden="true" className="animate-spin" />}
      {submitLabel}
    </Button>
  )
  const cancel = (
    <Button asChild variant="ghost" size="sm">
      <Link to={cancelPath}>취소</Link>
    </Button>
  )
  // 제목의 Enter 는 등록이 아니라 본문으로 — 본문 없는 글이 올라가 알림까지 나가지 않게. 조합을 확정하는 Enter 는 아무것도 하지 않는다.
  const onTitleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    if (!isImeComposing(e.nativeEvent) && tab === 'write') richRef.current?.focus()
  }

  return (
    <Page width="reading">
      <Page.Header
        title={post ? '글 수정' : '글쓰기'}
        actions={
          <>
            {cancel}
            {submitButton}
          </>
        }
        mobilePrimaryAction={submitButton}
        mobileActions={cancel}
      />
      {/* 스크롤 본문 밖 — 긴 글의 끝에서 저장해도 실패 안내가 보이게. */}
      {failure && (
        <SaveFailureBanner
          message={failure.message}
          widthClass={pageReadingWidthClass}
          onReload={failure.conflict ? () => setConfirmingReload(true) : undefined}
          reloadDisabled={reloading || uploading}
        />
      )}
      <Page.Body>
        <div data-testid="board-post-form" className="space-y-4" inert={save.isPending || guard.leaving}>
          {draft && (
            <div className="space-y-1">
              <AiLabel>AI 초안</AiLabel>
              <p className="text-sm text-muted-foreground">AI 가 쓴 초안입니다. 고친 뒤 등록하면 내 이름으로 게시됩니다.</p>
            </div>
          )}
          <FormField label="제목" htmlFor="board-post-title" error={titleError ?? undefined}>
            <Input
              id="board-post-title"
              ref={titleRef}
              autoComplete="off"
              autoFocus={!post && !draft}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                setTitleError(null)
              }}
              onKeyDown={onTitleKeyDown}
            />
          </FormField>

          <Tabs value={tab} onValueChange={setTab}>
            <TabsList aria-label="본문 보기 방식">
              <TabsTrigger value="write">쓰기</TabsTrigger>
              <TabsTrigger value="preview">미리보기</TabsTrigger>
            </TabsList>
            {/* 편집칸은 미리보기 중에도 둔다(감추기만) — 지우면 글자와 올리던 그림이 사라진다. */}
            <TabsContent value="write" forceMount className="space-y-2 data-[state=inactive]:hidden">
              <RichInput
                key={base.seed}
                ref={richRef}
                bodyMode={bodyMode}
                bodyText
                initialBody={source?.body ?? ''}
                initialMentions={initialMentions}
                members={members}
                ariaLabel="본문"
                placeholder=""
                inputTestId="board-post-body"
                submitTestId="board-post-submit"
                // 모바일은 vh 상한이 키보드 뒤로 커서를 숨겨 두지 않는다(InlineEditableBody 와 같다).
                editorMaxHeightClass={isMobile ? '' : 'max-h-[60vh]'}
                imageUpload={writable ? uploadImage : undefined}
                onImagesBlocked={notifyImageBlocked}
                onBodyChange={setBody}
                onUploadingChange={setImageUploading}
                onSubmit={(next) => submit(next)}
              />
              {writable && candidates.isError && apiErrorStatus(candidates.error) !== 403 && (
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  멘션 후보를 불러오지 못했습니다
                  <Button type="button" variant="ghost" size="sm" onClick={() => void candidates.refetch()}>
                    다시 시도
                  </Button>
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">마크다운으로 서식을 넣을 수 있습니다</p>
                {writable && (
                  <IssueBodyImageButton testId="board-post-image" onFiles={(images) => richRef.current?.insertImages(images)} />
                )}
              </div>
            </TabsContent>
            <TabsContent value="preview" className="min-h-40 rounded-md border px-3 py-2">
              {body.trim() ? (
                <BoardPostBody boardId={boardId} body={body} mentions={previewMentions} />
              ) : (
                <p className="text-sm text-muted-foreground">미리 볼 내용이 없습니다</p>
              )}
            </TabsContent>
          </Tabs>

          <BoardNoticeFields
            enabled={noticeEnabled}
            value={notice}
            base={baseNotice}
            today={today}
            errors={noticeErrors}
            inputRefs={noticeRefs}
            onChange={(key, next) => {
              setNotice((n) => ({ ...n, [key]: next }))
              setTouchedNotice((t) => ({ ...t, [key]: true }))
              setNoticeErrors((e) => ({ ...e, [key]: undefined }))
            }}
          />

          {showAuthorship && (
            <BoardAuthorshipFields
              isNew={!post}
              meId={me.userId}
              author={author}
              onAuthorChange={setAuthor}
              createdAt={createdAt}
              onCreatedAtChange={(next) => {
                setCreatedAt(next)
                setCreatedAtMessage(null)
              }}
              error={createdAtMessage}
              createdAtRef={createdAtRef}
            />
          )}

          <section aria-label="첨부" className="relative space-y-2" {...drop.dropProps}>
            {drop.isDragging && <ComposerDropOverlay />}
            <DraftAttachmentList files={files} onRemove={attachments.removeFile} />
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed px-3 py-3">
              <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()}>
                파일 첨부
              </Button>
              <span className="text-xs text-muted-foreground">
                파일을 끌어다 놓을 수 있습니다 (파일당 25MB, 최대 {MAX_ATTACHMENTS}개)
              </span>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                data-testid="board-post-attachment-input"
                onChange={(e) => {
                  const picked = Array.from(e.target.files ?? [])
                  e.target.value = ''
                  void attachments.onFiles(picked)
                }}
              />
            </div>
          </section>
          {uploading && (
            <p role="status" className="text-sm text-muted-foreground">
              파일을 올리는 중입니다. 끝나면 {submitLabel}할 수 있습니다.
            </p>
          )}
        </div>
      </Page.Body>
      {/* 저장 중을 화면 낭독기에 알린다 — 막힌(inert) 영역 밖에 늘 두고 글자만 바꿔야 읽힌다. */}
      <p role="status" data-testid="board-post-saving" className="sr-only">
        {save.isPending ? '저장하는 중' : ''}
      </p>

      <ConfirmDiscard
        open={guard.asking}
        title="저장하지 않은 내용을 버릴까요?"
        description={discardDescription}
        action="버리고 나가기"
        cancel="계속 쓰기"
        onCancel={guard.stay}
        onConfirm={guard.discard}
      />
      <ConfirmDiscard
        open={confirmingReload}
        title="쓰던 내용을 버리고 새로 불러올까요?"
        description={discardDescription}
        action="버리고 불러오기"
        cancel="계속 쓰기"
        onCancel={() => setConfirmingReload(false)}
        onConfirm={() => {
          setConfirmingReload(false)
          void reload()
        }}
      />
    </Page>
  )
}
