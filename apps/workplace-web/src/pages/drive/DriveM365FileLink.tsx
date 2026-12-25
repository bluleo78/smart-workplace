// 파일 링크 이동 화면(WP-2992) — /drive/m365/drives/:driveId/files/:itemId 로 들어오면 부모 폴더 + ?preview 로 replace 이동한다.
// 링크에는 계정이 없으므로 서버가 고른 계정으로 항목을 조회하고, 이동 주소에도 account 를 붙이지 않는다.

import { Navigate, useParams, useSearchParams } from 'react-router-dom'

import { useM365Item } from '@/hooks/queries/useM365Drive'
import { m365FolderPath, m365LibraryPath, m365ParentFolderId, parseAccount } from '@/lib/m365Drive'

import { M365QueryState } from './m365/M365QueryState'

/** 파일 링크 → 부모 폴더 화면의 보기 창으로 보내는 화면. 폴더 항목이면 보기 창 없이 그 폴더로 간다. */
export function DriveM365FileLink() {
  const { driveId = '', itemId = '' } = useParams<{ driveId: string; itemId: string }>()
  const [searchParams] = useSearchParams()
  const account = parseAccount(searchParams.get('account'))
  const query = useM365Item(driveId, itemId, account)

  const data = query.data
  // 실패·끊김·로딩은 라이브러리 화면과 같은 안내로.
  if (!data) return <M365QueryState query={query} scope={`${driveId}|${itemId}|${account ?? ''}`} failedTitle="파일을 불러오지 못했습니다" />
  // 항목이 폴더면 그 폴더로 — 보기 창은 파일에만 있다.
  if (data.item.folder) return <Navigate replace to={m365FolderPath(driveId, data.item.id)} />
  // path 는 항목 자신을 포함하므로 부모는 끝에서 두 번째(없으면 라이브러리 루트).
  const parent = m365ParentFolderId(data.path)
  const base = parent ? m365FolderPath(driveId, parent) : m365LibraryPath(driveId)
  return <Navigate replace to={`${base}?preview=${encodeURIComponent(itemId)}`} />
}
