// 드라이브 폴더 이름 입력 다이얼로그 — 새 폴더(create) / 이름 변경(rename). window.prompt 대체 (#135).
// WP-2537: 열림·입력 상태를 DrivePage 가 들고 있으면 열기·키 입력마다 페이지 전체(행 수십~백여 개)가 다시 그려져 열림이 느렸다.
// 상태·요청·JSX 를 이 컴포넌트로 옮기고 페이지는 ref 핸들(open)만 부른다 — 다이얼로그 상태가 바뀌어도 페이지·목록은 다시 그려지지 않는다.
// WP-3356: 요청 함수(submit)는 밖에서 받는다 — 드라이브 공간과 Microsoft 365 라이브러리가 같은 창을 쓴다.
import { type Ref, useEffect, useId, useImperativeHandle, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FormError, FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { extractApiError } from '@/lib/api-error'

type NameDialogState = { mode: 'create' | 'rename'; folderId?: number }

/** 페이지가 다이얼로그를 여는 핸들 — input 은 입력칸 초기값(이름 변경 시 현재 폴더 이름). */
export interface DriveFolderNameDialogHandle {
  open(next: NameDialogState, input?: string): void
}

export function DriveFolderNameDialog({
  ref,
  submit,
  onDone,
  onCloseAutoFocus,
  describeError = extractApiError,
  onLateError,
}: {
  ref: Ref<DriveFolderNameDialogHandle>
  /** 만들기·이름 변경 요청 — 실패(reject)하면 창을 연 채 이유를 보인다. */
  submit: (dialog: NameDialogState, name: string) => Promise<unknown>
  /** 만들기·이름 변경 요청이 성공하면(닫혔든 아니든) 부른다 — 페이지는 목록 재조회를 넘긴다. */
  onDone: () => void
  /** 닫힐 때 초점을 호출부가 정한다(WP-3356) — preventDefault 하면 기본 복원을 건너뛴다. */
  onCloseAutoFocus?: (e: Event) => void
  /** 실패 문구를 고르는 법(WP-3356) — 기본은 서버 문구, 없으면 fallback. */
  describeError?: (error: unknown, fallback: string) => string
  /** 창을 닫거나 화면을 떠난 뒤에 온 실패의 문구를 받는다(WP-3356) — 없으면 알리지 않는다. */
  onLateError?: (message: string) => void
}) {
  const [nameDialog, setNameDialog] = useState<NameDialogState | null>(null)
  // WP-3437: 창에 보일 종류 — 닫을 때 비우지 않는다(이름 칸·오류도 같다). 퇴장 애니메이션 동안에도 열었을 때 문구가 남아야 해 nameDialog(닫으면 null)와 따로 든다.
  const [shownMode, setShownMode] = useState<NameDialogState['mode']>('create')
  const [nameInput, setNameInput] = useState('')
  // 빈값 확인 클릭 시 에러 메시지 — 무음 실패 대신 인라인 안내 (#360).
  const [nameError, setNameError] = useState('')
  // WP-1389: 폴더 이름 요청 진행 중 여부 — 확인 버튼을 잠근다.
  const [nameSubmitting, setNameSubmitting] = useState(false)
  // WP-1389: 대화상자를 열고 닫을 때마다 바뀌는 회차 — 요청이 끝났을 때 회차가 다르면(그 사이 닫았거나 다른 대화상자를 열었으면)
  // 결과로 지금 대화상자를 닫거나 오류를 띄우지 않는다. 같은 회차의 재제출(버튼·Enter 연타)은 ref 로 막는다 — state 는 다음 렌더 전까지 낡았다.
  const nameRoundRef = useRef(0)
  const nameInFlightRef = useRef(false)
  // WP-2956: 오류를 세울 때 초점을 옮길 이름 칸 — 「만들기」 버튼을 눌러 오류가 떠도 초점이 버튼에 남아 바로 고쳐 쓸 수 없었다.
  const nameInputRef = useRef<HTMLInputElement>(null)
  // 라벨(htmlFor)·입력(id)·오류 문단(id)을 잇는 id — 한 화면에 이 다이얼로그가 둘 뜰 일은 없어도 정적 문자열 대신 useId 로 만든다.
  const fieldId = useId()
  const errorId = `${fieldId}-error`
  // 대화상자를 열고 닫을 때마다(nameDialog 가 새 값이 될 때마다) 회차를 바꾸고 재진입 잠금을 푼다 — 진행 중 요청의 결과는 회차 비교로 버려진다.
  // ref 는 렌더 경로에서 만지지 않도록 효과에서만 바꾼다(React 컴파일러 규칙).
  useEffect(() => {
    nameRoundRef.current++
    nameInFlightRef.current = false
  }, [nameDialog])
  // 화면을 떠나도 닫은 것과 같다 — 뒤에 온 실패가 사라진 창에 적히지 않고 onLateError 로 간다.
  useEffect(
    () => () => {
      nameRoundRef.current = -1 // 어느 회차와도 같지 않은 값
    },
    [],
  )
  // 폴더 이름 Enter 저장 — 한글 조합 Enter·macOS Chrome 확정 직후 꼬리 Enter 는 저장으로 보지 않는다(WP-331, WP-335 에서 함께 적용).
  const folderNameEnter = useSingleLineEnter()

  // 대화상자 열기 — 앞 창에서 남은 이름·오류·잠금 표시를 새 값으로 바꾼다.
  function openNameDialog(next: NameDialogState, input: string) {
    setNameSubmitting(false)
    setNameInput(input)
    setNameError('')
    setShownMode(next.mode)
    setNameDialog(next)
  }

  // 대화상자 닫기 — 이름과 오류는 비우지 않는다. 비우면 사라지는 동안 이름이 없어지고 창 높이가 줄어든다(WP-3437). 다음에 열 때 바꾼다.
  function closeNameDialog() {
    setNameSubmitting(false)
    setNameDialog(null)
  }

  // 핸들은 한 번만 만든다(deps []) — open 은 setState 만 쓰므로 낡을 값이 없다. 매 렌더 다시 만들면 페이지의 콜백 ref(state 세터)가 매번 불려 무한 갱신이 된다.
  useImperativeHandle(ref, () => ({ open: (next, input = '') => openNameDialog(next, input) }), [])

  // 폴더 이름 다이얼로그 확인 — 생성/이름변경 API 호출 후 목록 갱신.
  // trim 없이 raw 값을 전송 — 공백만 입력 시 서버 @NotBlank 400 사유를 대화상자 인라인 오류로 보인다(#116).
  // 완전 빈값(empty string)은 요청 없이 인라인 에러로 안내 — 무음 실패 방지 (#360).
  // WP-1389: 요청이 실패하면(이름 거절 400·409, 그 밖의 오류도) 대화상자를 닫지 않고 입력을 유지한 채 인라인 오류로 알린다
  // (새 프로젝트·채널 만들기·파일 이름 변경 RenameDialog 와 같은 동작). 성공했을 때만 닫고 목록을 다시 불러온다.
  // 진행 중에는 nameInFlightRef 로 재진입을 막아 버튼·Enter 연타로 요청이 겹치지 않게 한다.
  async function submitNameDialog() {
    if (!nameDialog || nameInFlightRef.current) return
    if (!nameInput) {
      setNameError('폴더 이름을 입력해 주세요.')
      nameInputRef.current?.focus()
      return
    }
    const dialog = nameDialog
    const round = nameRoundRef.current
    nameInFlightRef.current = true
    setNameSubmitting(true)
    // 앞 시도의 오류를 지운다 — 닫을 때는 비우지 않으므로, 그대로 다시 눌러 성공하면 닫히는 창에 옛 오류가 남는다(WP-3437).
    setNameError('')
    try {
      await submit(dialog, nameInput)
    } catch (e) {
      const message = describeError(e, dialog.mode === 'create' ? '폴더를 만들지 못했습니다.' : '폴더 이름을 변경하지 못했습니다.')
      if (round !== nameRoundRef.current) {
        onLateError?.(message)
        return
      }
      nameInFlightRef.current = false
      setNameSubmitting(false)
      setNameError(message)
      // 잠금을 푼 뒤(입력은 처음부터 disabled 가 아니다) 같은 회차일 때만 — 닫힌 대화상자의 입력에는 초점을 주지 않는다.
      nameInputRef.current?.focus()
      return
    }
    // 만들기·이름 변경은 이미 끝났으니 목록은 늘 다시 불러온다. 대화상자는 같은 회차일 때만 닫는다.
    if (round === nameRoundRef.current) closeNameDialog()
    onDone()
  }

  return (
    <Dialog
      open={nameDialog != null}
      onOpenChange={(open) => {
        if (!open) closeNameDialog()
      }}
    >
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{shownMode === 'create' ? '새 폴더' : '폴더 이름 변경'}</DialogTitle>
          {/* 스크린 리더용 다이얼로그 설명 — Radix UI 접근성 경고 해소 (#361) */}
          <DialogDescription className="sr-only">
            {shownMode === 'create' ? '새 폴더 이름을 입력하세요' : '폴더의 새 이름을 입력하세요'}
          </DialogDescription>
        </DialogHeader>
        {/* 라벨 → 입력 → 오류 순서(WP-2738). 오류 문단은 칸 밖에 그리고 externalErrorId 로 칸의 aria-invalid·aria-describedby 에 잇는다. */}
        <FormField label="폴더 이름" htmlFor={fieldId} externalErrorId={nameError ? errorId : undefined}>
          <Input
            id={fieldId}
            ref={nameInputRef}
            value={nameInput}
            onChange={(e) => {
              setNameInput(e.target.value)
              // 입력 시 에러 메시지 즉시 제거 — 피드백 루프 개선 (#360)
              if (nameError) setNameError('')
            }}
            onCompositionEnd={folderNameEnter.onCompositionEnd}
            onKeyDown={(e) => folderNameEnter.handleEnter(e, () => void submitNameDialog())}
            autoFocus
            data-testid="folder-name-input"
          />
        </FormField>
        {/* 빈값 제출 시 인라인 에러 메시지 — 무음 실패 대신 안내 (#360) */}
        <FormError id={errorId} data-testid="folder-name-error">
          {nameError}
        </FormError>
        <DialogFooter>
          <Button variant="outline" onClick={closeNameDialog} data-testid="folder-name-cancel">
            취소
          </Button>
          <Button onClick={() => void submitNameDialog()} disabled={nameSubmitting} data-testid="folder-name-confirm">
            {/* 동사+명사 버튼 라벨 컨벤션 — 모드별로 실제 동작을 명시 (#635) */}
            {shownMode === 'create' ? '만들기' : '이름 변경'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
