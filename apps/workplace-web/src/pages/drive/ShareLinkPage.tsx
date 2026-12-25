// 드라이브 공유 링크 화면(/s/:token) — 인증 없이 들어오는 공개 라우트. AppLayout 을 쓰지 않는다(WP-1227).
//
// 흐름:
//   - 먼저 GET 정보로 화면을 고른다 — 바로 파일 카드 / 비밀번호 잠금 / 사내 전용(로그인) 잠금 / 다른 워크스페이스 / 만료·없음.
//   - 비밀번호 잠금은 POST /unlock 으로 열람 토큰을 받아 이 컴포넌트 메모리에만 둔다(비밀번호는 바로 버림).
//     URL·저장소에 남기지 않아 새로고침하면 다시 묻는다. 열람 토큰이 만료돼 401 이 오면 잠금 카드로 돌아간다.
//   - 파일 카드: [미리보기](통합 뷰어 — 공개 경로 + 열람 토큰 출처) [다운로드], 아래에 「드라이브에서 열기」 계열 링크.
//   - 폴더 링크(WP-1538, 정보 kind=FOLDER): 넓은 카드에 FolderShareView(하위 목록·경로·?folder=·뷰어 ‹ ›). 잠금 카드 제목은 target 으로 「…폴더」.
//   - 로그인한 사람이 새 탭으로 열면 액세스 토큰이 아직 없다 — AuthProvider 의 세션 복원(refresh 쿠키)이 끝난 뒤 정보를 묻는다.

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Lock } from 'lucide-react'
import { type ReactNode, type SyntheticEvent, useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'

import {
  downloadShare,
  fetchShareInfo,
  isShareFolderInfo,
  type ShareFileInfo,
  type ShareFolderInfo,
  sharePublicBase,
  type ShareTarget,
  unlockShare,
} from '@/api/drivePublicShare'
import { FileTypeIcon } from '@/components/drive/FileTypeIcon'
import { shareViewerItem } from '@/components/drive/shareViewer'
import { BrandMark } from '@/components/layout/BrandMark'
import { ListPausedStatus } from '@/components/ListPausedStatus'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { PasswordInput } from '@/components/ui/password-input'
import { AttachmentViewer } from '@/components/viewer/AttachmentViewer'
import { driveFileLocatePath } from '@/components/viewer/driveOpen'
import type { ViewerItem } from '@/components/viewer/types'
import { driveKeys } from '@/hooks/queries/driveKeys'
import { useAuth } from '@/hooks/useAuth'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useListUnavailableKind } from '@/hooks/useListUnavailable'
import { SHARE_LINK_TITLE } from '@/lib/documentTitle'
import { formatFileSize } from '@/lib/formatters'
import { savePendingPushTarget } from '@/lib/push/openTarget'

import { FolderShareView } from './share/FolderShareView'
import {
  downloadErrorMessage,
  infoErrorMessage,
  isLocked,
  LOCKED_MESSAGE,
  parseFolderParam,
  shareViewerSource,
  statusOf,
} from './share/shareSupport'

/** 카드 둘째 줄 형식 — 확장자가 있으면 「PDF 파일」, 없으면 mime 그대로. */
function fileTypeLabel(name: string, mimeType: string): string {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1) : ''
  return ext ? `${ext.toUpperCase()} 파일` : mimeType
}

/** 잠금 카드 제목 — 대상 종류(잠금 응답 target, WP-1538)마다 「…파일」/「…폴더」. */
const LOCK_TITLES: Record<ShareTarget, { login: string; password: string }> = {
  FILE: { login: '사내 전용 파일', password: '비밀번호로 보호된 파일' },
  FOLDER: { login: '사내 전용 폴더', password: '비밀번호로 보호된 폴더' },
}

/** 로그인 뒤 이 링크로 돌아오게 대기 목적지를 남긴다 — from=login 표시로 「공간 접근 권한 없음」 안내를 고른다. 드라이브로 자동 이동은 하지 않는다. */
function rememberReturn(token: string, folder: string | null = null) {
  // 폴더 링크(WP-1538)는 보던 하위 폴더(?folder=)도 함께 남겨 로그인 뒤 같은 폴더로 돌아온다 — 폴더 보기와 같은 해석(그 밖은 공유 폴더로).
  const folderId = parseFolderParam(folder)
  const folderQuery = folderId != null ? `&folder=${folderId}` : ''
  savePendingPushTarget({ tenantId: null, url: `/s/${token}?from=login${folderQuery}` })
}

export default function ShareLinkPage() {
  const { token = '' } = useParams<{ token: string }>()
  const [searchParams] = useSearchParams()
  const fromLogin = searchParams.get('from') === 'login'
  const { isLoading: authLoading, isAuthenticated } = useAuth()
  // 열람 토큰 — 이 탭·이 컴포넌트 메모리에만 둔다(URL·저장소 금지).
  const [viewToken, setViewToken] = useState<string | null>(null)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)

  // 세션 복원(refresh 쿠키)이 끝난 뒤에 묻는다 — 새 탭의 로그인 사용자도 Bearer 를 실어 사내 판정·드라이브에서 열기가 맞게 나온다.
  // 로그인 상태·열람 토큰이 바뀌면 다시 묻는다. 열람 토큰이 든 응답은 오래 들고 있지 않게 바로 버린다(gcTime 0).
  const info = useQuery({
    queryKey: ['drive-public-share', token, viewToken, isAuthenticated],
    queryFn: () => fetchShareInfo(token, viewToken),
    enabled: !authLoading && token !== '',
    retry: false,
    staleTime: 0,
    gcTime: 0,
    // 탭 포커스마다 다시 묻지 않는다 — 비밀번호 입력 중 카드가 바뀌거나 요청이 쌓이지 않게.
    refetchOnWindowFocus: false,
  })
  const refetchInfo = info.refetch
  // 끊겨 멈추면 「불러오는 중…」이 아니라 끊김을 알리고, 다시 부르는 동안에도 안내와 단추의 초점을 남긴다(WP-3565).
  const scope = `${token}|${viewToken ?? ''}|${isAuthenticated}`
  const { paused, errorProps, kind: status } = useListUnavailableKind(info, scope, '링크를 열지 못했습니다', statusOf)
  // 열 수 없는 링크(403·404·410)는 받아 둔 정보가 있어도 안내로 바꾸고,
  // 일시 실패는 보던 카드(입력 중인 비밀번호)를 지우지 않는다.
  const blockedStatus = status === 403 || status === 404 || status === 410 ? status : null

  // 열람 토큰 만료(401) — 메모리의 열람 토큰을 먼저 버리고 뷰어를 닫는다. 토큰이 있었으면 정보 키가 바뀌어 잠금 카드로 다시 묻고,
  // 없었으면(사내 링크 세션 만료 등) 같은 키로 다시 물어 서버가 고른 잠금 화면을 보인다. 실패한 요청을 다시 보내지는 않는다.
  const onUnauthorized = useCallback(() => {
    setViewerOpen(false)
    setViewToken(null)
    if (!viewToken) void refetchInfo()
  }, [viewToken, refetchInfo])

  // 잠금 풀기가 401 일 때 — 사내 링크에서 세션이 풀려도 401 이라 정보부터 다시 묻는다. 로그인 잠금이면 true(화면은 정보 응답으로 바뀐다).
  const recheckLogin = useCallback(async () => {
    const res = await refetchInfo()
    return res.data?.loginRequired === true
  }, [refetchInfo])

  // 뷰어 출처 — 공개 경로를 열람 토큰 헤더로 받는다. 열람 토큰은 뷰어가 닫힌 동안에만 바뀐다(잠금 풀기·만료) — 다시 열면 새 출처를 쓴다.
  const source = useMemo(() => shareViewerSource(viewToken, onUnauthorized), [viewToken, onUnauthorized])

  // WP-1538: kind 가 FOLDER 면 폴더 보기, 그 밖(kind 없음·FILE)의 이름 있는 응답은 지금 파일 카드.
  const folderInfo: ShareFolderInfo | null = info.data && isShareFolderInfo(info.data) ? info.data : null
  const file: ShareFileInfo | null = info.data && !isShareFolderInfo(info.data) && 'name' in info.data ? info.data : null
  // 잠금 카드 제목의 대상 — 잠금 응답의 target 만 본다(이름·수는 숨김, P9). 없으면(이전 응답) 파일.
  const lockTitles = LOCK_TITLES[info.data != null && 'target' in info.data && info.data.target === 'FOLDER' ? 'FOLDER' : 'FILE']
  // 파일·폴더 정보가 열리면 서버가 「공유받은 항목」에 기록했을 수 있다(WP-1539 파일, WP-1540 폴더) — 드라이브로 돌아갔을 때
  // 사이드바 개수·목록이 1분 캐시에 머물지 않게 그 쿼리를 낡은 것으로 표시한다. 비로그인은 목록이 없어 건너뛴다.
  const queryClient = useQueryClient()
  const recordedLoaded = file != null || folderInfo != null
  useEffect(() => {
    if (recordedLoaded && isAuthenticated) void queryClient.invalidateQueries({ queryKey: driveKeys.sharedWithMe() })
  }, [recordedLoaded, isAuthenticated, queryClient])
  // 탭 제목 — 파일을 알면 「{파일 이름} · 공유 링크 · Gen:iA Works」로 덮는다. 모르는 상태(로딩·잠금·오류)는 덮지 않아
  // 주소 기본값 「공유 링크 · Gen:iA Works」(routeTitleParts)가 보인다(WP-1429).
  useDocumentTitle(file ? [file.name, SHARE_LINK_TITLE] : [])

  // 뷰어 항목 — 요약·참조된 곳·가져오기·드라이브에서 열기 같은 부가 필드는 두지 않는다(공개 화면).
  const items = useMemo<ViewerItem[]>(() => {
    if (!file) return []
    return [shareViewerItem(token, file, source)]
  }, [file, token, source])

  async function handleDownload() {
    if (!file || downloading) return
    setDownloading(true)
    setDownloadError(null)
    try {
      await downloadShare(`${sharePublicBase(token)}/download`, viewToken, file.name)
    } catch (e) {
      const status = statusOf(e)
      if (status === 401) onUnauthorized()
      else setDownloadError(downloadErrorMessage(status))
    } finally {
      setDownloading(false)
    }
  }

  let body: ReactNode
  // 카드 아래 줄 — 카드와 따로 두어 안내 카드가 파일 카드로 바뀌어도 같은 카드가 남는다(LoadErrorState 가 초점을 그 안으로 옮긴다).
  let footer: ReactNode = null
  if (!token) {
    // 토큰 없는 주소 — 정보 조회가 꺼져 로딩에 머물지 않게 없는 링크로 안내한다.
    body = <ShareErrorCard status={404} />
  } else if (blockedStatus !== null) {
    body = <ShareErrorCard status={blockedStatus} />
  } else if (errorProps) {
    body = (
      <ShareCard>
        <h1 className="sr-only">{SHARE_LINK_TITLE}</h1>
        <LoadErrorState {...errorProps} className="py-0" testId="share-load-error" />
      </ShareCard>
    )
  } else if (authLoading || !info.data) {
    body = (
      <ShareCard>
        {/* WP-1429: 로딩 상태도 h1 하나 — 눈에 보이는 문구는 그대로 두고 화면 이름을 sr-only 제목으로. */}
        <h1 className="sr-only">{SHARE_LINK_TITLE}</h1>
        <p className="text-center text-sm text-muted-foreground" role="status" data-testid="share-loading">
          불러오는 중…
        </p>
      </ShareCard>
    )
  } else if (info.data.loginRequired) {
    body = (
      <ShareCard>
        <LockHeader title={lockTitles.login} description="로그인한 같은 워크스페이스 사람만 볼 수 있습니다." />
        <Button asChild className="w-full">
          <Link to="/login" onClick={() => rememberReturn(token, searchParams.get('folder'))} data-testid="share-login-btn">
            로그인
          </Link>
        </Button>
      </ShareCard>
    )
  } else if (info.data.passwordRequired) {
    body = (
      <ShareCard>
        <PasswordLock token={token} title={lockTitles.password} onUnlocked={setViewToken} recheckLogin={recheckLogin} />
      </ShareCard>
    )
  } else if (folderInfo) {
    // 폴더 링크(WP-1538) — 목록 표가 들어가게 넓은 카드. 머리·목록·드라이브에서 열기·뷰어는 FolderShareView 가 그린다.
    body = (
      <ShareCard wide>
        <FolderShareView token={token} info={folderInfo} viewToken={viewToken} onUnauthorized={onUnauthorized} />
      </ShareCard>
    )
  } else if (file) {
    body = (
      <ShareCard>
        <div className="flex items-start gap-3" data-testid="share-file-card">
          <FileTypeIcon mimeType={file.mimeType} className="size-10 text-muted-foreground" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <h1 className="break-all text-base font-semibold" data-testid="share-file-name">
              {file.name}
            </h1>
            <p className="text-sm text-muted-foreground" data-testid="share-file-meta">
              {fileTypeLabel(file.name, file.mimeType)} · {formatFileSize(file.sizeBytes)}
            </p>
            {file.sharedBy && (
              <p className="text-sm text-muted-foreground" data-testid="share-file-shared-by">
                공유한 사람 {file.sharedBy}
              </p>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" onClick={() => setViewerOpen(true)} data-testid="share-preview-btn">
            미리보기
          </Button>
          <Button onClick={() => void handleDownload()} disabled={downloading} data-testid="share-download-btn">
            {downloading ? '다운로드 중...' : '다운로드'}
          </Button>
        </div>
        {downloadError && (
          <p className="text-sm text-destructive" role="alert" data-testid="share-download-error">
            {downloadError}
          </p>
        )}
      </ShareCard>
    )
    footer = <DriveOpenLine token={token} file={file} isAuthenticated={isAuthenticated} fromLogin={fromLogin} />
  } else {
    // 예상 밖 응답 모양(이름도 잠금 표시도 없음) — main 이 비지 않게 일시 실패 카드(h1 포함)로 다시 시도를 안내한다(WP-1429).
    body = <ShareErrorCard status={0} onRetry={() => void refetchInfo()} />
  }

  return (
    // 전체 화면 중앙 정렬 — AppLayout 없이 최소 UI. 좁은 폰(360px)에서도 카드가 좌우 16px 여백 안에 들어간다.
    // WP-1429: AppLayout 밖이라 main 을 주는 곳이 없어 바깥 틀을 main 으로(랜드마크 탐색). 제목(h1)은 상태마다 카드 안에 하나.
    <main className="flex min-h-dvh flex-col items-center justify-center bg-background px-4 py-8">
      {/* 브랜드/홈 링크 — AppLayout 밖 독립 페이지라 대체 내비게이션 수단이 없어 둔다(#677). */}
      <Link to="/" className="mb-6 inline-flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground">
        {/* WP-1364: 로고 마크 — BrandMark 의 안쪽 아이콘이 고정 크기(h-5)라 작은 칸에서는 [&>svg] 로 줄인다. */}
        <span data-testid="share-brand-mark" className="inline-flex">
          <BrandMark className="h-5 w-5" iconClassName="h-3 w-3" />
        </span>
        Gen:iA Works
      </Link>
      {body}
      {footer}
      {/* 끊김 안내 읽기 — 본문이 바뀌어도 남는 자리(WP-3565). */}
      <ListPausedStatus paused={paused} />
      {viewerOpen && items.length > 0 && (
        <AttachmentViewer items={items} index={0} onIndexChange={() => {}} onClose={() => setViewerOpen(false)} shareable={false} />
      )}
    </main>
  )
}

/** 정보 조회 실패 카드 — 열 수 없는 링크의 원인 + 다음 행동(만료·없음은 새 링크 요청, 다른 워크스페이스(403)는 안내만). onRetry 는 예상 밖 응답에만 준다. */
function ShareErrorCard({ status, onRetry }: { status: number; onRetry?: () => void }) {
  const gone = status === 410 || status === 404
  return (
    <ShareCard>
      <div className="space-y-2 text-center">
        {/* WP-1429: 오류 상태도 h1 하나 — 화면 이름을 보이지 않게(sr-only) 두고 원인 문구는 알림(role=alert) 그대로. */}
        <h1 className="sr-only">{SHARE_LINK_TITLE}</h1>
        <p className="text-sm text-destructive" role="alert" data-testid="share-error-msg">
          {infoErrorMessage(status)}
        </p>
        {gone && (
          <p className="text-sm text-muted-foreground" data-testid="share-error-action">
            링크를 공유한 사람에게 새 링크를 요청하세요.
          </p>
        )}
        {onRetry && (
          <Button variant="outline" size="sm" onClick={onRetry}>
            다시 시도
          </Button>
        )}
      </div>
    </ShareCard>
  )
}

/** 공용 카드 틀 — 모든 상태가 같은 여백을 쓴다. wide 는 폴더 목록(WP-1538, 640px), 그 밖(파일·잠금·오류)은 지금 폭. */
function ShareCard({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className={`w-full ${wide ? 'max-w-[640px]' : 'max-w-sm'} space-y-5 rounded-xl border border-border bg-card p-6 shadow-sm`}>
      {children}
    </div>
  )
}

/** 잠금 카드 머리 — 자물쇠 아이콘 + 제목 + 설명. */
function LockHeader({ title, description }: { title: string; description: string }) {
  return (
    <div className="space-y-2 text-center">
      <Lock className="mx-auto size-8 text-muted-foreground" aria-hidden="true" />
      <h1 className="text-lg font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
  )
}

/**
 * 비밀번호 잠금 카드 — [확인]이 POST /unlock 으로 열람 토큰을 받아 부모에 넘기고 입력값은 지운다.
 * 틀림(401)·잠김(429)은 칸 아래 인라인으로 알린다. 401 은 사내 링크의 세션 만료일 수도 있어 recheckLogin 으로 정보를 다시 묻고,
 * 로그인 잠금이면(부모가 사내 잠금 카드로 바꾼다) 틀림 안내를 띄우지 않는다.
 */
function PasswordLock({
  token,
  title,
  onUnlocked,
  recheckLogin,
}: {
  token: string
  /** 카드 제목 — 대상 종류(WP-1538, 잠금 응답 target)에 따라 「…파일」/「…폴더」({@link LOCK_TITLES}). */
  title: string
  onUnlocked: (viewToken: string) => void
  recheckLogin: () => Promise<boolean>
}) {
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: SyntheticEvent) {
    e.preventDefault()
    if (!password || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const { viewToken } = await unlockShare(token, password)
      // 비밀번호는 더 들고 있지 않는다 — 열람 토큰만 남긴다.
      setPassword('')
      onUnlocked(viewToken)
    } catch (err) {
      const status = statusOf(err)
      if (status === 401 && (await recheckLogin().catch(() => false))) return
      setError(
        isLocked(status)
          ? LOCKED_MESSAGE
          : status === 401
            ? '비밀번호가 맞지 않습니다.'
            : status === 410 || status === 404
              ? infoErrorMessage(status)
              : '확인하지 못했습니다. 잠시 후 다시 시도하세요.',
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form className="space-y-4" onSubmit={(e) => void submit(e)}>
      <LockHeader title={title} description="공유한 사람에게 받은 비밀번호를 넣으세요." />
      <div className="space-y-2">
        <Label htmlFor="share-password" className="sr-only">
          공유 링크 비밀번호
        </Label>
        <PasswordInput
          id="share-password"
          fieldLabel="비밀번호"
          autoComplete="off"
          placeholder="비밀번호"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'share-password-error' : undefined}
          data-testid="share-password-input"
        />
        {error && (
          <p id="share-password-error" className="text-sm text-destructive" role="alert" data-testid="share-unlock-error">
            {error}
          </p>
        )}
      </div>
      <Button type="submit" className="w-full" disabled={!password || submitting} data-testid="share-unlock-btn">
        확인
      </Button>
    </form>
  )
}

/**
 * 카드 아래 작은 링크 — 공간 권한이 있으면 같은 창에서 드라이브로, 비로그인이면 로그인 뒤 이 링크로 돌아오게.
 * 로그인했는데 권한이 없으면 링크를 두지 않고, 로그인하고 막 돌아온 경우(from=login)만 이유를 알린다.
 */
function DriveOpenLine({
  token,
  file,
  isAuthenticated,
  fromLogin,
}: {
  token: string
  file: ShareFileInfo
  isAuthenticated: boolean
  fromLogin: boolean
}) {
  const linkClass = 'mt-4 text-sm font-medium text-primary underline-offset-4 hover:underline'
  if (file.driveOpen) {
    const { spaceId, folderId, driveFileId } = file.driveOpen
    // 뷰어가 아니라 그 폴더 목록에서 파일 행을 강조한다(WP-1732) — 이 페이지에서 이미 파일을 봤고, 드라이브 어디에 있는지가 궁금한 것이다.
    return (
      <Link to={driveFileLocatePath(spaceId, folderId, driveFileId)} className={linkClass} data-testid="share-drive-open-link">
        드라이브에서 열기 →
      </Link>
    )
  }
  if (file.loginAvailable) {
    return (
      <Link to="/login" onClick={() => rememberReturn(token)} className={linkClass} data-testid="share-login-open-link">
        로그인하고 드라이브에서 열기 →
      </Link>
    )
  }
  if (isAuthenticated && fromLogin) {
    return (
      <p className="mt-4 text-sm text-muted-foreground" data-testid="share-no-access-msg">
        이 파일이 있는 공간에 접근 권한이 없습니다
      </p>
    )
  }
  return null
}
