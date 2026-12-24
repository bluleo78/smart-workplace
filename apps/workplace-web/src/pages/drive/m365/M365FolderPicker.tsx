// Microsoft 365 라이브러리의 폴더 고르기 창(WP-3357) — 보이는 틀은 드라이브 창과 함께 쓰고(FolderPickerView),
// 여기는 고른 라이브러리·폴더 조회·지금 위치 판정과 창 안의 실패 안내만 갖는다. 새 폴더 요청은 쓰는 쪽이 한다.
import { useState } from 'react'

import { type FolderPickerSubject, FolderPickerView } from '@/components/drive/FolderPickerView'
import { useFolderPickerPath } from '@/components/drive/useFolderPickerPath'
import { Button } from '@/components/ui/button'
import { useM365Children } from '@/hooks/queries/useM365Drive'
import { extractApiError, isNotFoundOrForbiddenError } from '@/lib/api-error'
import { type M365LibraryGroup, m365TruncatedNotice } from '@/lib/m365Drive'

import { describeCreateFolderError } from './useM365EditRun'

export function M365FolderPicker({
  title,
  subject,
  action,
  accountId,
  driveId,
  libraryName,
  libraries,
  initialTrail,
  currentFolderId,
  disabledFolderId,
  submitting,
  error,
  onConfirm,
  createFolder,
  onClose,
  onCloseAutoFocus,
}: {
  title: string
  subject: FolderPickerSubject
  /** 'move' 는 지금 위치(currentFolderId)를 고르면 확정이 꺼진다. */
  action: 'move' | 'copy'
  accountId: number
  /** 대상이 놓인 라이브러리 — 처음 여는 곳. */
  driveId: string
  libraryName: string
  /** 고를 수 있는 라이브러리(복사) — 있으면 공간 상자의 이름도 여기서 온다. */
  libraries?: M365LibraryGroup[]
  /** 처음 열 폴더 경로 — 루트면 빈 배열. */
  initialTrail: { id: string; name: string }[]
  /** 대상이 지금 놓인 폴더(null=루트). */
  currentFolderId: string | null
  /** 옮기는 폴더 자신 — 들어갈 수 없어 하위 폴더도 고를 수 없다. */
  disabledFolderId?: string
  submitting: boolean
  /** 확정 요청의 실패 문구 — 창에서 위치를 바꾸면 숨기고 다시 확정하면 보인다. */
  error: string | null
  onConfirm: (target: { driveId: string; itemId: string | null }) => void
  /** 새 폴더 만들기(parentId null=루트) — 동의 안내·목록 갱신·창이 없을 때의 실패 알림은 쓰는 쪽이 한다. */
  createFolder: (driveId: string, parentId: string | null, name: string) => Promise<{ id: string; name: string }>
  onClose: () => void
  onCloseAutoFocus?: (e: Event) => void
}) {
  const [errorHidden, setErrorHidden] = useState(false)
  // 고른 라이브러리는 그때의 이름과 함께 붙잡는다 — 창이 열린 동안 목록에서 빠져도 보이는 이름과 보내는 대상이 같게.
  const [picked, setPicked] = useState<{ driveId: string; name: string } | null>(null)
  const targetDriveId = picked?.driveId ?? driveId
  // 들어갈 수 없는 폴더는 대상이 놓인 라이브러리에만 있다.
  const blockedFolderId = targetDriveId === driveId ? disabledFolderId : undefined
  const picker = useFolderPickerPath<string>({
    initialTrail,
    // 확정을 처리하는 동안 위치를 바꾸면 늦게 온 실패가 가려진다.
    locked: submitting,
    create: (parentId, name) => createFolder(targetDriveId, parentId, name),
    describeError: describeCreateFolderError,
    onNavigate: () => setErrorHidden(true),
  })
  const { current, trail, newBusy } = picker
  const query = useM365Children(targetDriveId, current, accountId)
  const { data } = query
  const folders = (data?.items ?? []).filter((it) => it.folder)

  // 들어간 폴더가 지워졌거나 볼 수 없으면 루트로 돌아간다 — 렌더 중 state 조정(FolderPickerModal 과 같은 방식).
  // 확정을 처리하는 동안에는 그대로 둔다. 앞선 확정의 실패 문구는 그 위치의 것이라 함께 숨긴다.
  if (!submitting && !newBusy && trail.length > 0 && query.isError && isNotFoundOrForbiddenError(query.error)) {
    setErrorHidden(true)
    picker.resetToRoot('폴더가 지워졌거나 볼 수 없어 처음으로 돌아왔습니다')
  }

  const options = libraries?.flatMap((group) => group.libraries)
  /** 라이브러리를 바꾸면 그 루트부터 — 경로를 바꿀 수 없는 동안(go 가 무시한다)에는 라이브러리도 두어 둘이 어긋나지 않게. */
  const changeLibrary = (next: string) => {
    const chosen = options?.find((l) => l.driveId === next)
    if (!chosen || newBusy || submitting) return
    picker.go([])
    setPicked({ driveId: chosen.driveId, name: chosen.name })
  }

  return (
    <FolderPickerView
      title={title}
      subject={subject}
      picker={picker}
      spaceName={picked?.name ?? options?.find((l) => l.driveId === driveId)?.name ?? libraryName}
      spaceGroups={libraries?.map((group) => ({
        label: group.label,
        options: group.libraries.map((l) => ({ value: l.driveId, label: l.name })),
      }))}
      spaceValue={targetDriveId}
      spaceLabel="복사할 공간"
      onSpaceChange={changeLibrary}
      canCreate
      folders={folders}
      disabledFolderIds={blockedFolderId ? [blockedFolderId] : []}
      listStatus={
        !data &&
        (query.isError ? (
          <li className="flex h-full flex-col items-center justify-center gap-2 px-3 text-center text-xs text-muted-foreground">
            <span role="alert">{extractApiError(query.error, '폴더를 불러오지 못했습니다')}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
              다시 시도
            </Button>
          </li>
        ) : (
          <li role="status" className="py-2 text-center text-xs text-muted-foreground">
            불러오는 중…
          </li>
        ))
      }
      emptyText={data && folders.length === 0 ? '폴더 없음' : null}
      notice={
        <>
          {data?.truncated && (
            <p className="text-xs text-muted-foreground" data-testid="folder-picker-truncated">
              {m365TruncatedNotice(data.oneDrive ? 'OneDrive' : 'SharePoint')}
            </p>
          )}
          {error && !errorHidden && (
            <p role="alert" className="text-xs break-words text-destructive" data-testid="folder-picker-error">
              {error}
            </p>
          )}
        </>
      }
      confirm={{
        label: action === 'copy' ? '여기로 복사' : '여기로 이동',
        // 처리 중에는 끄지 않고 busy 로 잠근다 — 방금 누른 초점을 지킨다. 누를 수 없는 사유만 disabled 다(FolderPickerModal 과 같다).
        disabled:
          newBusy ||
          (current != null && current === blockedFolderId) ||
          (action === 'move' && current === currentFolderId),
        busy: submitting,
        submitting,
        focusCancelWhenOff: true,
        onClick: () => {
          setErrorHidden(false)
          onConfirm({ driveId: targetDriveId, itemId: current })
        },
      }}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  )
}
