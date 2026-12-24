// 게시글 댓글(WP-3158) — 일반 텍스트 1~2000자. 댓글을 끈 게시판은 목록과 지우기만 남고, 댓글이 없으면 영역째 숨긴다(WP-3448). 실패하면 쓰던 글자를 둔다.
import { Loader2 } from 'lucide-react'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'

import { BoardAiMark } from '@/components/board-app/BoardAiMark'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog'
import { FormError } from '@/components/ui/form-field'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { UserAvatar } from '@/components/users/UserAvatar'
import {
  useAddBoardComment,
  useBoardComments,
  useDeleteBoardComment,
  useUpdateBoardComment,
} from '@/hooks/queries/useBoardComments'
import { focusLostOrDetached, useRestoreFocusOnExit } from '@/hooks/useRestoreFocusOnExit'
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning'
import { extractApiError, handleApiError } from '@/lib/api-error'
import { formatDateTimeMinute } from '@/lib/formatters'
import { isSubmitEnter } from '@/lib/submitEnter'
import type { BoardComment } from '@/types/board'

const MAX_LENGTH = 2000

/** 보내기 전 검사 — 서버(SaveCommentRequest)와 같이 앞뒤 공백을 다듬은 길이로 본다. */
function invalidReason(text: string): string | null {
  const length = text.trim().length
  if (length === 0) return '댓글을 입력해 주세요'
  return length > MAX_LENGTH ? `댓글은 ${MAX_LENGTH}자까지 입력할 수 있습니다` : null
}

/** 댓글 입력칸 — 새 댓글과 고치기가 함께 쓴다. Enter 는 보내기(한글 조합 중·모바일은 줄바꿈), Shift+Enter 는 줄바꿈. */
function CommentForm({
  id,
  label,
  initial = '',
  submitLabel,
  pending,
  serverError,
  autoFocus,
  onSubmit,
  onCancel,
}: {
  id: string
  label: string
  initial?: string
  submitLabel: string
  pending: boolean
  serverError: string | null
  autoFocus?: boolean
  /** 다듬은 글. 성공하면 done 을 불러 칸을 비운다. */
  onSubmit: (body: string, done: () => void) => void
  onCancel?: () => void
}) {
  const [text, setText] = useState(initial)
  // 쓰던 댓글은 새로고침·창 닫기·버전 갱신의 자동 새로고침으로 잃지 않게 저장 안 한 입력으로 알린다.
  useUnsavedChangesWarning(text !== initial)
  const [invalid, setInvalid] = useState<string | null>(null)
  const error = invalid ?? serverError
  const input = useRef<HTMLTextAreaElement>(null)
  // 고치기는 열리면 글 끝에서 이어 쓴다(autoFocus 속성은 커서를 맨 앞에 둔다).
  useEffect(() => {
    const el = input.current
    if (!autoFocus || !el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [autoFocus])
  const submit = () => {
    if (pending) return
    const reason = invalidReason(text)
    setInvalid(reason)
    if (!reason) onSubmit(text.trim(), () => setText((now) => (now === text ? '' : now)))
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape' && onCancel && !e.nativeEvent.isComposing) onCancel()
    if (!isSubmitEnter(e.nativeEvent)) return
    e.preventDefault()
    submit()
  }
  return (
    <div className="space-y-2">
      <Textarea
        ref={input}
        id={id}
        aria-label={label}
        placeholder={label}
        value={text}
        rows={3}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => {
          setText(e.target.value)
          setInvalid(null)
        }}
        onKeyDown={onKeyDown}
      />
      <FormError id={`${id}-error`}>{error}</FormError>
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            취소
          </Button>
        )}
        <Button type="button" size="sm" onClick={submit} disabled={pending}>
          {pending && <Loader2 aria-hidden="true" className="animate-spin" />}
          {submitLabel}
        </Button>
      </div>
    </div>
  )
}

function CommentRow({
  comment,
  boardId,
  postId,
  enabled,
  onDeleted,
}: {
  comment: BoardComment
  boardId: number
  postId: number
  enabled: boolean
  onDeleted: () => void
}) {
  const [editing, setEditing] = useState(false)
  const editButton = useRef<HTMLButtonElement>(null)
  useRestoreFocusOnExit(editing, editButton)
  const deleteButton = useRef<HTMLButtonElement>(null)
  const update = useUpdateBoardComment(boardId, postId)
  const remove = useDeleteBoardComment(boardId, postId)
  // 지우기가 실패하면 잠겼던 삭제 단추로 — 확인창이 닫힐 때 단추가 잠겨 있으면 초점이 body 로 빠진다.
  useRestoreFocusOnExit(remove.isPending, deleteButton)
  const { author } = comment
  const agent = author.kind === 'AGENT'
  const canEdit = enabled && comment.canEdit
  const close = () => {
    update.reset()
    setEditing(false)
  }

  return (
    <li className="flex gap-3">
      <UserAvatar user={{ id: author.userId ?? 0, username: author.name, name: author.name }} size="md" agent={agent} decorative />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-medium">{author.name}</span>
          <BoardAiMark kind={author.kind} />
          {!agent && author.department && <span className="text-xs text-muted-foreground">{author.department}</span>}
          <span className="text-xs text-muted-foreground">{formatDateTimeMinute(comment.createdAt)}</span>
          {comment.edited && <span className="text-xs text-muted-foreground">(수정됨)</span>}
        </p>
        {editing && canEdit ? (
          <CommentForm
            id={`board-comment-${comment.id}`}
            label="댓글 고치기"
            initial={comment.body}
            submitLabel="저장"
            autoFocus
            pending={update.isPending}
            serverError={update.isError ? extractApiError(update.error, '댓글을 고치지 못했습니다') : null}
            onCancel={close}
            onSubmit={(body) => update.mutate({ id: comment.id, body }, { onSuccess: close })}
          />
        ) : (
          <>
            <p className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">{comment.body}</p>
            {(canEdit || comment.canDelete) && (
              <div className="-ml-2 flex gap-1">
                {canEdit && (
                  <Button
                    ref={editButton}
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-xs text-muted-foreground"
                    aria-label="댓글 수정"
                    onClick={() => setEditing(true)}
                  >
                    수정
                  </Button>
                )}
                {comment.canDelete && (
                  <DeleteConfirmDialog
                    entityName="댓글"
                    itemName={comment.body}
                    description="이 댓글을 삭제합니다. 되돌릴 수 없습니다."
                    // mutateAsync — 목록을 다시 받으면 이 줄이 먼저 사라져 mutate 의 콜백은 불리지 않는다.
                    onConfirm={() =>
                      void remove.mutateAsync(comment.id).then(onDeleted, (e) => handleApiError(e, '댓글을 삭제하지 못했습니다'))
                    }
                    trigger={
                      <Button
                        ref={deleteButton}
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-xs text-muted-foreground"
                        aria-label="댓글 삭제"
                        disabled={remove.isPending}
                      >
                        삭제
                      </Button>
                    }
                  />
                )}
              </div>
            )}
          </>
        )}
      </div>
    </li>
  )
}

export function BoardCommentSection({ postId, boardId, enabled }: { postId: number; boardId: number; enabled: boolean }) {
  const comments = useBoardComments(postId)
  const add = useAddBoardComment(boardId, postId)
  // 지운 댓글의 단추는 사라진다 — 초점이 body 로 빠지지 않게 댓글 제목(영역이 사라졌으면 그 자리의 안내 문장)으로 옮긴다.
  const anchor = useRef<HTMLHeadingElement>(null)
  const list = comments.data
  // 한 번 보인 영역은 다시 받는 동안 감추지 않는다(다시 시도를 누른 자리가 깜빡이지 않게).
  const [wasVisible, setWasVisible] = useState(false)
  const visible = enabled || !!list?.length || (!list && (comments.isError || wasVisible))
  if (visible && !wasVisible) setWasVisible(true)
  // 지우기 밖의 사라짐(다시 시도 뒤 0개, 쓰는 사이 댓글 꺼짐)도 초점을 안내 문장이 받는다.
  // 마지막 초점이 이 영역에 있었을 때만 — 댓글을 건드리지 않고 읽던 사람의 자리를 글 끝으로 끌어내리지 않는다.
  const heldFocus = useRef(false)
  useEffect(() => {
    if (visible) return
    if (heldFocus.current && focusLostOrDetached()) anchor.current?.focus({ preventScroll: true })
    heldFocus.current = false
  }, [visible])

  if (!visible) {
    // 보인 적 없으면 아무것도 두지 않는다. 보이다가 사라졌으면 초점이 머물 화면에 안 보이는 문장만 남긴다.
    // relative — sr-only 는 absolute 라, 없으면 앱 셸을 기준으로 놓여 긴 글에서 화면 밖 아래로 나간다.
    return wasVisible ? (
      <div className="relative">
        <p ref={anchor} tabIndex={-1} className="sr-only">
          댓글이 없습니다
        </p>
      </div>
    ) : null
  }

  return (
    <section
      aria-labelledby="board-comments-heading"
      className="space-y-4"
      onFocus={() => (heldFocus.current = true)}
      // 요소가 사라져 잃은 초점은 갈 곳(relatedTarget)이 없다 — 다른 곳으로 옮겼을 때만 놓는다.
      onBlur={(e) => {
        if (e.relatedTarget) heldFocus.current = false
      }}
    >
      <h2
        id="board-comments-heading"
        ref={anchor}
        tabIndex={-1}
        className="text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {list ? `댓글 ${list.length}` : '댓글'}
      </h2>
      {!list && comments.isPending && (
        <div role="status" aria-label="댓글을 불러오는 중">
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {!list && comments.isError && (
        <LoadErrorState
          variant="inline"
          title="댓글을 불러오지 못했습니다"
          queries={[comments]}
          error={comments.error}
          testId="board-comments-error"
        />
      )}
      {list?.length === 0 && <p className="text-sm text-muted-foreground">아직 댓글이 없습니다</p>}
      {!!list?.length && (
        <ul aria-label="댓글 목록" className="space-y-4">
          {list.map((comment) => (
            <CommentRow
              key={comment.id}
              comment={comment}
              boardId={boardId}
              postId={postId}
              enabled={enabled}
              // 확인창이 닫히며 돌려놓는 초점(한 틱 뒤)보다 나중에 옮긴다 — 응답이 더 빠르면 그 처리가 body 로 되돌렸다.
              // 지우는 사이 다른 칸으로 옮겼으면 그 자리를 빼앗지 않는다.
              onDeleted={() => setTimeout(() => focusLostOrDetached() && anchor.current?.focus(), 0)}
            />
          ))}
        </ul>
      )}
      {enabled && (
        <CommentForm
          id="board-comment-new"
          label="댓글 입력"
          submitLabel="등록"
          pending={add.isPending}
          serverError={add.isError ? extractApiError(add.error, '댓글을 쓰지 못했습니다') : null}
          onSubmit={(body, done) => add.mutate(body, { onSuccess: done })}
        />
      )}
    </section>
  )
}
