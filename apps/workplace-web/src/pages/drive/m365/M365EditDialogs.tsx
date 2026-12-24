// 라이브러리 화면의 정리 창(WP-3356) — 새 폴더·이름 변경·삭제. 창 상태·요청·실패 처리를 여기 모으고 화면은 핸들만 부른다.
// 창은 여는 순간의 자리(라이브러리·폴더·계정)와 항목을 붙잡는다 — 그 사이 화면이 다른 폴더로 옮겨 가도 대상이 바뀌지 않는다.
// 이름 변경·삭제는 열 때마다 늘어나는 회차(round)를 갖는다 — 늦게 끝난 앞 요청이 뒤에 연 창을 닫거나 건드리지 않게.
import { type Ref, useImperativeHandle, useRef, useState } from 'react'
import { toast } from 'sonner'

import { m365DriveApi } from '@/api/m365Drive'
import { DriveFolderNameDialog, type DriveFolderNameDialogHandle } from '@/components/drive/DriveFolderNameDialog'
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog'
import { RenameDialog } from '@/components/ui/rename-dialog'
import { extractApiError, handleApiError } from '@/lib/api-error'
import { fileStemLength } from '@/lib/fileName'
import { eulReul } from '@/lib/utils'
import type { M365UploadPlace, SharePointItem } from '@/types/m365Drive'

import { isUnknownOutcome, unknownMessage, useM365EditRun } from './useM365EditRun'

type Service = 'OneDrive' | 'SharePoint'

/** 화면이 정리 창을 여는 핸들. */
export interface M365EditDialogsHandle {
  createFolder(place: M365UploadPlace): void
  rename(place: M365UploadPlace, item: SharePointItem): void
  /** service 는 원본 서비스 — 삭제 문구의 「되살리기는 … 에서」. */
  remove(place: M365UploadPlace, item: SharePointItem, service: Service): void
}

/** 항목 창의 상태 — 닫을 때는 open 만 내려 닫히는 동안에도 내용이 그대로다. */
interface ItemDialog {
  round: number
  open: boolean
  place: M365UploadPlace
  item: SharePointItem
}

const CREATE_UNKNOWN = unknownMessage('만들지 못했습니다')
const RENAME_UNKNOWN = unknownMessage('이름을 변경하지 못했습니다')
const DELETE_UNKNOWN = unknownMessage('삭제하지 못했습니다')

export function M365EditDialogs({
  ref,
  onConsentRequired,
  onConsentOk,
  onDeleted,
  returnFocus,
  returnFolderFocus,
}: {
  ref: Ref<M365EditDialogsHandle>
  onConsentRequired: (accountId: number) => void
  /** 이 계정의 정리 요청이 통과했다 — 쓰기 동의가 있다. */
  onConsentOk: (accountId: number) => void
  onDeleted: (itemId: string) => void
  /** 행이 사라질 때 초점을 받을 곳(목록 영역). */
  returnFocus: () => void
  /** 새 폴더 창을 닫은 뒤의 초점. */
  returnFolderFocus: () => void
}) {
  const { run, left } = useM365EditRun({ onConsentRequired, onConsentOk })
  const folderDialog = useRef<DriveFolderNameDialogHandle>(null)
  const [folderPlace, setFolderPlace] = useState<M365UploadPlace | null>(null)
  const [renaming, setRenaming] = useState<ItemDialog | null>(null)
  const [removing, setRemoving] = useState<(ItemDialog & { pending: boolean; service: Service }) | null>(null)
  // 항목 창(이름 변경·삭제)의 회차 — 열 때마다, 이름 변경 창은 닫을 때도 늘어난다. 늦게 온 결과가 제 창의 것인지 가린다.
  const round = useRef(0)
  // 삭제 요청을 보낸 회차 — 렌더 전 연타로 DELETE 가 두 번 나가지 않게.
  const sentRound = useRef(0)
  // 이 이름 변경 창에서 결과를 모르는 요청이 있었는지.
  const renameUnknown = useRef(false)
  // 항목 창이 닫히며 초점을 목록 영역으로 보낼지 — 행이 사라질 때만.
  const focusList = useRef(false)

  // 핸들은 한 번만 만든다 — setState 와 ref 만 써서 낡을 값이 없다.
  useImperativeHandle(
    ref,
    () => ({
      createFolder: (place) => {
        setFolderPlace(place)
        folderDialog.current?.open({ mode: 'create' })
      },
      rename: (place, item) => {
        focusList.current = false
        renameUnknown.current = false
        setRenaming({ round: ++round.current, open: true, place, item })
      },
      remove: (place, item, service) => {
        focusList.current = false
        setRemoving({ round: ++round.current, open: true, pending: false, place, item, service })
      },
    }),
    [],
  )

  /** 새 폴더 — 앞뒤 공백은 떼고 보낸다(남는 것이 없으면 서버가 이유를 답한다). */
  const submitFolder = async (_: unknown, name: string) => {
    const place = folderPlace
    if (!place) return
    await run(place, () =>
      m365DriveApi.createFolder(place.driveId, {
        accountId: place.accountId,
        ...(place.itemId != null ? { itemId: place.itemId } : {}),
        name: name.trim(),
      }),
    )
  }

  const confirmRemove = async () => {
    if (!removing || sentRound.current === removing.round) return
    const { round: own, place, item } = removing
    sentRound.current = own
    setRemoving({ ...removing, pending: true })
    const close = () => setRemoving((d) => (d?.round === own ? { ...d, open: false, pending: false } : d))
    try {
      const outcome = await run(place, () => m365DriveApi.deleteItem(place.driveId, item.id, place.accountId))
      if (outcome !== 'consent') {
        onDeleted(item.id)
        if (round.current === own) focusList.current = true
      }
    } catch (err) {
      if (isUnknownOutcome(err)) {
        toast.error(DELETE_UNKNOWN)
        // 이미 지워졌으면 다시 읽은 목록에서 행이 사라진다.
        if (round.current === own) focusList.current = true
      } else handleApiError(err, '삭제하지 못했습니다')
    }
    close()
  }

  /** 이름 변경 실패 문구. */
  const renameError = (e: unknown) => (isUnknownOutcome(e) ? RENAME_UNKNOWN : extractApiError(e, '이름을 변경하지 못했습니다.'))

  /** 이름 변경 — 창을 닫거나 화면을 떠난 뒤에 온 실패는 보일 창이 없으니 토스트로 알린다. */
  const submitRename = async ({ round: own, place, item }: ItemDialog, name: string) => {
    // 결과를 모르는 요청이 있었으면 이름이 이미 바뀌었을 수 있어, 처음 이름으로 되돌리는 것도 보낸다.
    if (name === item.name && !renameUnknown.current) return
    try {
      const outcome = await run(place, () => m365DriveApi.renameItem(place.driveId, item.id, { accountId: place.accountId, name }))
      if (outcome === 'gone' && round.current === own) focusList.current = true
    } catch (err) {
      if (left.current || round.current !== own) {
        toast.error(renameError(err))
        return
      }
      if (isUnknownOutcome(err)) renameUnknown.current = true
      throw err
    }
  }

  /** 항목 창이 닫힌 뒤 초점 — 행이 사라지면 목록 영역, 아니면 기본대로 메뉴 단추. */
  const focusAfterItemDialog = (e: Event) => {
    if (!focusList.current) return
    focusList.current = false
    e.preventDefault()
    returnFocus()
  }

  const kind = removing?.item.folder ? '폴더' : '파일'

  return (
    <>
      <DriveFolderNameDialog
        ref={folderDialog}
        submit={submitFolder}
        onDone={() => {}}
        describeError={(e, fallback) => (isUnknownOutcome(e) ? CREATE_UNKNOWN : extractApiError(e, fallback))}
        onLateError={(message) => toast.error(message)}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          returnFolderFocus()
        }}
      />
      {renaming && (
        <RenameDialog
          key={renaming.round}
          open={renaming.open}
          title={renaming.item.folder ? '폴더 이름 변경' : '파일 이름 변경'}
          inputLabel={renaming.item.folder ? '폴더 이름' : '파일 이름'}
          description={renaming.item.folder ? '폴더의 새 이름을 입력하세요' : '파일의 새 이름을 입력하세요'}
          initialValue={renaming.item.name}
          confirmLabel="이름 변경"
          maxLength={255}
          // 파일은 확장자 앞까지만, 폴더는 점이 있어도 전체.
          initialSelection={(v) => [0, renaming.item.folder ? v.length : fileStemLength(v)]}
          onConfirm={(name) => submitRename(renaming, name)}
          onClose={() => {
            if (round.current === renaming.round) round.current++
            setRenaming((d) => (d?.round === renaming.round ? { ...d, open: false } : d))
          }}
          extractError={renameError}
          onCloseAutoFocus={focusAfterItemDialog}
        />
      )}
      {removing && (
        <DeleteConfirmDialog
          open={removing.open}
          onOpenChange={(open) => {
            if (open) return
            // 처리 중에 닫으면 그 행은 곧 사라진다 — 처리 전 취소는 기본대로 메뉴 단추로.
            if (removing.pending) focusList.current = true
            setRemoving((d) => (d ? { ...d, open: false } : d))
          }}
          entityName={kind}
          itemName={removing.item.name}
          description={`"${removing.item.name}" ${kind}${eulReul(kind)} Microsoft 휴지통으로 보낼까요? 되살리기는 ${removing.service} 에서 합니다`}
          pending={removing.pending}
          onConfirm={() => void confirmRemove()}
          contentTestId="drive-m365-delete-dialog"
          confirmTestId="drive-m365-delete-confirm"
          onCloseAutoFocus={focusAfterItemDialog}
        />
      )}
    </>
  )
}
