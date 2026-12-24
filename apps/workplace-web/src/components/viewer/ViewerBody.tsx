import { FileX } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'

import { blobToText, toVerifiedPdfBlob } from '../../api/blobContent'
import { useObservedBox } from '../../hooks/useObservedBox'
import { useResetOnChange } from '../../hooks/useResetOnChange'
import { useWindowReturn } from '../../hooks/useWindowReturn'
import { formatFileSize } from '../../lib/formatters'
import { SCROLL_REGION_RING_INSET, scrollRegionProps } from '../../lib/scrollRegion'
import { cn } from '../../lib/utils'
import { MarkdownMessage } from '../ai/MarkdownMessage'
import { FileTypeIcon } from '../drive/FileTypeIcon'
import { CsvTablePreview } from '../drive/preview/CsvTablePreview'
import { SheetPreview } from '../drive/preview/SheetPreview'
import { Button } from '../ui/button'
import { ConvertFailedNotice, ConvertingNotice } from './ConvertStateNotice'
import { isStreamableMime } from './drivePlayback'
import { HtmlPreview } from './HtmlPreview'
import { fitImageWidth } from './imageFit'
import { MediaPlayer, type MediaSession } from './MediaPlayer'
import { PdfPages } from './PdfPages'
import type { ViewerItem } from './types'
import { useConvertedSource } from './useConvertedSource'
import { useDrivePlaybackUrl } from './useDrivePlaybackUrl'
import { useHeldSource } from './useHeldSource'
import { type PreviewProgress, usePreviewBlob } from './usePreviewBlob'
import { itemPreviewKind } from './viewerItems'

/** 텍스트 미리보기 최대 길이(과대 파일 보호). */
const TEXT_PREVIEW_LIMIT = 200_000

/**
 * 텍스트는 앞부분만 디코딩한다 — 20만 자는 UTF-8 로 최대 80만 바이트라 1MB 면 충분하다.
 * 큰 로그에 동의해도 전체 문자열을 (인코딩 판정 때문에 최대 두 번) 만들지 않아 탭이 멈추지 않는다.
 */
const TEXT_DECODE_MAX_BYTES = 1024 * 1024

/**
 * HTML 디코딩 상한(WP-1260) — HTML 은 렌더하는 문서라 텍스트처럼 20만 자로 자르지 않는다(base64 이미지가 든 발표 자료는 수백만 자).
 * 크기를 아는 10MB 초과 파일은 받기 전에 묻지만, 크기를 모르는 첨부나 동의한 큰 파일도 있어 상한을 둔다 —
 * 문자열이 디코딩·머리말 주입·srcdoc 으로 여러 벌 생기므로 수백 MB 를 통째로 들이면 탭이 멈춘다.
 */
const HTML_DECODE_MAX_BYTES = 20 * 1024 * 1024

/**
 * blob 을 종류별로 변환한 표시 내용 — 한 번에 하나만 있으므로 상태 하나(판별 유니언)로 든다.
 * url = 이미지 object URL, pdf = WP-203 검증을 통과한 PDF blob, text = 텍스트류(앞부분만), buffer = XLSX 시트 파서 입력(DOCX 는 서버 변환 PDF 로 연다 — WP-1457).
 */
type BodyContent =
  | { k: 'url'; url: string }
  | { k: 'pdf'; blob: Blob }
  | { k: 'text'; text: string }
  | { k: 'buffer'; buffer: ArrayBuffer }

/**
 * 미지원 형식 안내 — 큰 형식 아이콘·이름·크기·문구·다운로드. 재생 불가 코덱(영상·오디오 error 이벤트, WP-281)도 같은 화면을 쓴다.
 */
function UnsupportedNotice({ item, onDownload }: { item: ViewerItem; onDownload: () => void }) {
  return (
    // m-auto·w-full — 이미지·영상·오디오 본문은 flex 라 이것이 없으면 내용 폭만큼 왼쪽 위에 붙는다.
    <div className="m-auto flex w-full flex-col items-center gap-3 px-4 py-12 text-center" data-testid="preview-unsupported">
      <FileTypeIcon mimeType={item.mimeType} className="h-16 w-16" />
      <p className="text-sm font-medium break-keep wrap-break-word">{item.name}</p>
      {item.sizeBytes != null && <p className="text-xs text-muted-foreground">{formatFileSize(item.sizeBytes)}</p>}
      <p className="text-sm text-muted-foreground">이 형식은 미리 볼 수 없습니다</p>
      <Button variant="outline" onClick={onDownload}>
        다운로드
      </Button>
    </div>
  )
}

/**
 * 영상·오디오 받는 중 — 통째로 받아야 재생되므로 스켈레톤 대신 % 진행률(스펙 §4.3·§5.3 #4, 시안 "영상 받는 중… 62%").
 * 분모를 모르면 % 없이 "받는 중"과 받은 크기만, 진행 막대는 맥박 애니메이션.
 */
function MediaProgress({ item, video, progress }: { item: ViewerItem; video: boolean; progress: PreviewProgress | null }) {
  const percent = progress?.percent ?? null
  return (
    <div className="m-auto flex w-full max-w-xs flex-col items-center gap-3 text-center" data-testid="preview-loading">
      <FileTypeIcon mimeType={item.mimeType} className="h-12 w-12" />
      <p className="text-sm" data-testid="media-progress-label">
        {video ? '영상' : '오디오'} 받는 중…{percent != null && ` ${percent}%`}
      </p>
      <div
        role="progressbar"
        aria-label={`${item.name} 받는 중`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        data-testid="media-progress"
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn('h-full rounded-full bg-primary transition-[width]', percent == null && 'w-full animate-pulse')}
          style={percent != null ? { width: `${percent}%` } : undefined}
        />
      </div>
      {progress != null && progress.loaded > 0 && (
        <p className="text-xs text-muted-foreground">
          {formatFileSize(progress.loaded)}
          {progress.total != null && ` / ${formatFileSize(progress.total)}`}
        </p>
      )}
    </div>
  )
}

/** 문서형(종이 카드 안에 그리는) 형식 — 다크 캔버스 위에서 읽기 편하도록 밝은 카드에 둔다. */
function PaperCard({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-4xl rounded-md bg-card p-6 text-card-foreground">{children}</div>
}

/**
 * 뷰어 본문 — 종류별 렌더와 상태 화면(로딩·오류·10MB 확인·미지원·사용 불가).
 * 항목이나 형식이 바뀌면 호출부의 key 로 새로 붙어 앞 결과가 남지 않는다. 같은 파일의 내용만 바뀌면 새 내용이 올 때까지 앞 결과를 보인다.
 * 기존 드라이브 미리보기 모달의 본문 변환 로직을 이식한 것이며, PDF 는 검증된 blob 을 pdf.js(PdfPages)로 전 페이지 그린다.
 * memo — 뷰어는 끌기 끝·바 토글·시트·blob 보고마다 다시 그려지는데 본문 props(항목·배율·고정 콜백)는 그대로인 경우가 많다.
 * 콜백 props(onPage·onSource)는 호출부가 항목 key 동안 고정된 참조로 넘긴다.
 */
export const ViewerBody = memo(function ViewerBody({
  item,
  zoom,
  onPage,
  chromeInset,
  barsHidden,
  onSource,
  media: mediaSession,
  sideInset,
  onOpenPanel,
  toolbarSlot,
  scriptsAllowedHtml,
  onScriptsAllowedHtmlChange,
}: {
  item: ViewerItem
  /** 이미지·PDF 확대 배율(1 = 폭 맞춤). */
  zoom: number
  /** PDF 현재 페이지 보고 — 호출부가 useCallback 으로 고정해 넘긴다(PdfPages 이펙트 의존성). */
  onPage: (current: number, total: number) => void
  /**
   * 모바일 바가 본문 위에 겹쳐 뜰 때(WP-278) — 문서형(이미지 외)은 첫·끝 줄이 바에 가리지 않게 위·아래 여백을 둔다.
   * 이미지는 사진 앱처럼 화면 전체에 맞추고 반투명 바가 위에 겹친다.
   */
  chromeInset?: boolean
  /** 모바일 바가 숨겨진 상태 — 본문 밖 스크롤러를 가진 형식(PDF·변환 PDF·HTML)은 여백을 거둬 전체 높이를 쓴다. */
  barsHidden?: boolean
  /**
   * 원본 blob 상태 보고(WP-278) — 모바일 ⤴ 공유는 제스처 직후 동기 호출이 필요해 뷰어가 blob 을 미리 들고 있어야 한다.
   * fetches = 이 항목이 지금 blob 을 받는(받을) 상태인가 — 미지원·사용 불가·10MB 동의 대기·오류면 거짓.
   * 항목 구분은 호출부 몫 — 이 컴포넌트는 key 로 항목마다 새로 붙으므로 보고는 늘 지금 항목의 것이다.
   */
  onSource?: (s: { blob: Blob | null; fetches: boolean; unplayable?: boolean }) => void
  /** 영상·오디오 재생 세션(WP-281) — 자동재생 대상·위치 기억·재생 상태 보고. 뷰어가 열린 동안 고정된 객체. */
  media?: MediaSession
  /** 모바일에서 ‹ › 가 있을 때 영상 좌우를 그 폭만큼 비운다(화살표가 영상·컨트롤을 덮지 않게). */
  sideInset?: boolean
  /** HTML 보안 점검 칩을 누르면 AI 패널을 연다(WP-1262). */
  onOpenPanel?: () => void
  /** 뷰어 머리줄의 컨트롤 자리(데스크톱만) — HTML 스크립트 컨트롤이 그리로 옮겨 간다(WP-1282). */
  toolbarSlot?: HTMLElement | null
  /**
   * HTML 스크립트 허용 상태(WP-1321) — 뷰어가 항목별로 들고 내려 준다. 이 본문은 AI 사이드 패널을 열 때(대화상자 modal 전환)
   * 다시 붙으므로 여기서 들면 켠 스위치가 꺼짐으로 돌아간다. 호출부가 고정 setter 를 넘긴다(memo).
   */
  scriptsAllowedHtml?: string | null
  onScriptsAllowedHtmlChange?: (html: string | null) => void
}) {
  const kind = itemPreviewKind(item)
  // 서버 변환 PDF(WP-431, DOCX 는 WP-1457) — 원본 대신 변환 결과를 받아 PDF 경로로 그린다. 원본은 받지 않으므로 10MB 확인도 건너뛴다.
  const converted = kind === 'CONVERTED_PDF'
  const textLike = kind === 'MARKDOWN' || kind === 'HTML' || kind === 'TEXT' || kind === 'CSV'
  const parsed = kind === 'XLSX'
  const isMedia = kind === 'VIDEO' || kind === 'AUDIO'
  const renderable = kind === 'IMAGE' || kind === 'PDF' || converted || textLike || parsed || isMedia
  // 그릴 내용의 출처 — 형식으로 하나를 고르고, 아래는 출처를 몰라도 같은 방식으로 그린다. 훅 규칙상 둘 다 부르되 고르지 않은 쪽은 꺼 둔다
  // (항목(key) 동안 형식·사용 가능 여부는 바뀌지 않아 enabled 도 고정이다). 원본 blob 받기·10MB 초과 확인은 원본 출처가, 변환 폴링은
  // 변환 출처가 맡는다. 영상·오디오는 받는 중 % 를 보여 주려고 진행도 든다.
  // WP-1532: 드라이브 화면의 영상·오디오(playback)는 blob 을 받지 않고 봉인 재생 주소를 미디어 요소에 바로 넣는다 —
  // Range 로 받으며 재생하므로 받는 중 %·10MB 확인이 없다(원본 출처를 꺼 두면 확인도 생기지 않는다). 다운로드는 원본 출처의 감사 경로 그대로.
  // 서버가 발급하는 형식(isStreamableMime)만 — 그 밖의 영상(avi 등)은 지금처럼 받아서 재생을 시도한다.
  const streams = isMedia && item.playback != null && isStreamableMime(item.mimeType) && !item.unavailable
  const originalSource = usePreviewBlob(item, renderable && !converted && !streams, { trackProgress: isMedia })
  const convertedSource = useConvertedSource(item, converted)
  const playback = useDrivePlaybackUrl(streams ? (item.playback ?? null) : null)
  // 같은 파일의 원본이 바뀌어 다시 받을 때는 새 내용이 올 때까지, 실패하면 그대로 보던 내용을 둔다(WP-3355 리뷰 후속).
  const source = useHeldSource(converted ? convertedSource : originalSource)
  const { blob, confirmSize } = source
  const retry = streams ? playback.retry : source.retry
  const download = () => void source.download()
  // 변환 결과(없으면 아직 변환 전). WP-203: pdf 는 toVerifiedPdfBlob 을 통과한 blob 만 담아 pdf.js 로 넘긴다.
  const [content, setContent] = useState<BodyContent | null>(null)
  const [convertError, setConvertError] = useState(false)
  // 재생 불가(코덱 미지원 등 플레이어 error 이벤트)·브라우저가 못 그리는 이미지(img error) — 실패 화면이 아니라 미지원 화면 + 다운로드로 바꾼다(스펙 §5.3).
  // 그 내용(object URL)에 묶는다 — 새 내용으로 바뀌면 되돌아가고, 새 내용을 그릴 수 없어 옛 것이 남으면 그대로다.
  const contentUrl = content?.k === 'url' ? content.url : null
  const [unplayable, setUnplayable] = useResetOnChange(contentUrl, false)
  // 재생 주소로 연 항목의 미디어 오류 때 주소를 한 번 다시 받았는가 — 만료·새 버전으로 주소가 404 가 된 경우를 살리고,
  // 다시 받은 주소로도 안 되면(코덱 미지원 등) 미지원 화면. 한 번뿐이라 되풀이하지 않는다.
  const [reissued, setReissued] = useState(false)
  const onMediaError = () => {
    if (streams && !reissued) {
      setReissued(true)
      playback.reissue()
    } else {
      setUnplayable(true)
    }
  }
  // 받은 PDF 를 pdf.js 가 열지 못함 — 앞 문서가 남아 있으면(kept) 그대로 보이고, 아니면 비워서 실패 화면으로.
  const onPdfError = (kept: boolean) => {
    if (!kept) setContent(null)
    setConvertError(true)
  }
  // 이미지 확대 계산용 — 본문 내용 영역 크기(패딩 제외)와 이미지 원본 크기.
  const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null)
  const [natural, setNatural] = useResetOnChange<{ w: number; h: number } | null>(contentUrl, null)
  const box = useObservedBox(bodyEl, kind === 'IMAGE')
  const fitWidth = natural && box ? fitImageWidth(natural.w, natural.h, box.w, box.h) : null
  // 새로 받은 것을 그릴 수 없어도 보던 내용이 있으면 실패 화면으로 덮지 않는다.
  const error = source.error || (convertError && content == null) || playback.error
  // 새 내용을 받지 못했으면 창으로 돌아올 때마다 다시 받는다 — 수정 시각이 그대로라 경로만으로는 다시 받지 않는다.
  const stale = source.stale || (convertError && content != null && !source.held)
  useWindowReturn(() => {
    if (!stale) return
    // 다시 받는 중에는 stale 이 아니게 한다 — 복귀 이벤트가 겹치거나 창을 자주 오가도 받던 것을 끊고 처음부터 받지 않게.
    setConvertError(false)
    // 보일 옛 내용이 없으면(처음부터 그릴 수 없던 파일) 비우고 받는다 — 또 실패했을 때 오류 화면과 [다시 시도]가 나오게.
    if (content == null) source.retry()
    else source.refresh()
  })
  // 부모(뷰어)에 blob 상태를 알린다 — 콜백은 최신값 ref 로 읽어 이펙트가 콜백 정체성에 흔들리지 않게.
  const onSourceRef = useRef(onSource)
  useEffect(() => {
    onSourceRef.current = onSource
  })
  // 원본이 아닌 blob(변환 PDF)은 보고하지 않는다 — 모바일 ⤴ 공유·저장이 변환 PDF 를 원본(.hwp) 이름으로 내보내지 않게.
  // 재생 주소로 여는 항목은 blob 을 받지 않으므로 거짓 — 모바일 ⤴ 공유가 오지 않을 blob 을 기다리지 않게(저장은 /download 로 받는다).
  const fetches = source.isOriginal && renderable && !item.unavailable && confirmSize == null && !error && !stale && !streams
  // 대신 보이는 옛 내용(held)도 넘기지 않는다 — 고치기 전 파일이 공유·저장되지 않게.
  const reportedBlob = source.isOriginal && !source.held ? blob : null
  // unplayable — 재생 불가로 미지원 화면이 된 영상·오디오. 뷰어가 이 항목을 미디어로 다루지 않게(키·터치 규칙) 함께 알린다.
  useEffect(() => {
    onSourceRef.current?.({ blob: reportedBlob, fetches, unplayable })
  }, [item.key, reportedBlob, fetches, unplayable])
  // 영상·오디오에 넣을 주소 — 재생 주소(스트리밍) 또는 받은 blob 의 object URL.
  const mediaUrl = streams ? playback.url : content?.k === 'url' ? content.url : null
  // #775: 에러도 아니고 콘텐츠도 아직 없는 렌더 가능 상태 = 비동기 페치 진행 중 — 빈 화면 대신 스켈레톤.
  // 재생 주소 항목은 주소를 받기 전까지가 로딩이다(content 는 늘 비어 있다).
  const loading =
    !item.unavailable &&
    !error &&
    renderable &&
    (streams ? mediaUrl == null : content == null) &&
    confirmSize == null
  // 변환 항목의 로딩(변환 중 + 받은 PDF 검증 중)은 스켈레톤 대신 변환 중 안내. 실패·미지원 응답이면 각자의 화면으로.
  const { failed: convertFailed, unsupported: convertUnsupported } = source
  const converting = converted && loading && !convertFailed && !convertUnsupported
  // PDF(변환 PDF 포함)·HTML iframe 은 캔버스를 가득 채우고, 그 외(텍스트·표·안내 문구)는 안쪽 여백을 둔다.
  const fillsFrame =
    !error && (((kind === 'PDF' || converted) && content?.k === 'pdf') || (kind === 'HTML' && content?.k === 'text'))

  // 받은 blob → 종류별 표시 형태. 같은 파일의 새 blob 이면 변환이 끝날 때까지 앞 결과를 그대로 보인다(파일 전환은 key 로 새로 붙는다).
  useEffect(() => {
    let alive = true
    setConvertError(false)
    if (!blob) {
      setContent(null)
      return
    }
    const convert = async () => {
      // 0 바이트: 텍스트류는 빈 문서(오류 아님), 그 외 형식은 그릴 수 없으므로 실패 화면.
      if (blob.size === 0) {
        if (textLike) {
          if (alive) setContent({ k: 'text', text: '' })
          return
        }
        throw new Error('empty blob')
      }
      // 이미지·영상·오디오는 object URL 로 그린다(해제는 아래 contentUrl 이펙트).
      if (kind === 'IMAGE' || isMedia) setContent({ k: 'url', url: URL.createObjectURL(blob) })
      // PDF(변환 PDF 포함)는 시그니처 검증 + application/pdf 재래핑을 통과해야만 뷰어로 넘긴다.
      else if (kind === 'PDF' || kind === 'CONVERTED_PDF') {
        const verified = await toVerifiedPdfBlob(blob)
        if (alive) setContent({ k: 'pdf', blob: verified })
      }
      else if (textLike) {
        // HTML 은 렌더하는 문서라 글자 수로 자르지 않는다(WP-1260) — 앞부분만 넣으면 뒤쪽 내용과 끝의 스크립트가 빠져 모양이 무너진다.
        // 소스를 그대로 보이는 텍스트류는 앞부분만 — 큰 로그로 탭이 멈추지 않게.
        const isHtml = kind === 'HTML'
        const t = await blobToText(blob, { maxBytes: isHtml ? HTML_DECODE_MAX_BYTES : TEXT_DECODE_MAX_BYTES })
        if (alive) setContent({ k: 'text', text: isHtml ? t : t.slice(0, TEXT_PREVIEW_LIMIT) })
      } else {
        // 바이너리 파서(XLSX 시트)는 arrayBuffer 가 필요.
        const buf = await blob.arrayBuffer()
        if (alive) setContent({ k: 'buffer', buffer: buf })
      }
    }
    void convert().catch(() => alive && setConvertError(true))
    return () => {
      alive = false
    }
  }, [blob, kind, textLike, isMedia])
  // object URL 은 그 내용이 화면에서 물러날 때(새 내용으로 바뀜·언마운트) 푼다 — 새 blob 의 변환이 실패해 옛 내용이 남아도 주소가 살아 있게.
  useEffect(() => {
    if (contentUrl) return () => URL.revokeObjectURL(contentUrl)
  }, [contentUrl])

  // 이미지는 확대하면 본문 자체가 가로로 넘친다 — 표와 같은 규칙으로 포커스 가능한 스크롤 영역이 되어,
  // 클릭·Tab 으로 들어온 채 실제로 넘치면 ←/→ 가 파일 넘김 대신 스크롤에 쓰인다.
  // 확대 배율과 무관하게 항상 단다: 확대 중에만 tabIndex 를 달면, 그 안에 포커스가 있는 채로 맞춤(0·−)으로 돌아갈 때
  // 포커스가 body 로 빠져 뷰어 키(←/→·+/−)가 먹히지 않는다. 넘김 양보는 뷰어가 "실제로 가로로 넘칠 때만" 하므로
  // 맞춤 상태에서는 그 안에서도 ←/→ 가 그대로 파일을 넘긴다(PdfPages 도 같은 규칙).
  const zoomScroll = kind === 'IMAGE'
  // 텍스트류 화면이 공유하는 변환 결과(없으면 null).
  const text = content?.k === 'text' ? content.text : null
  return (
    <div
      ref={setBodyEl}
      {...(zoomScroll ? scrollRegionProps('미리보기 스크롤 영역') : {})}
      // 이미지는 flex + 자식 m-auto 로 가운데 둔다 — 넘치면 auto 여백이 0 이 되어(안전한 가운데 정렬) 위·왼쪽까지 스크롤된다.
      // (items-center/justify-center 는 넘친 부분을 위·왼쪽 바깥으로 밀어내 스크롤로 닿을 수 없게 만든다.)
      className={cn(
        'min-h-0 flex-1 overflow-auto',
        !fillsFrame && 'p-4',
        // 영상·오디오도 flex — 플레이어가 내용 영역 높이를 가득 받아(영상 맞춤) 가운데 선다.
        (kind === 'IMAGE' || isMedia) && 'flex',
        zoomScroll && SCROLL_REGION_RING_INSET,
        // 상단 바(3.5rem=min-h-14 + 노치)·하단 겹침 바 높이 + 여유 1rem 만큼 비켜선다.
        // 하단은 AttachmentViewer 가 잰 실제 높이(--viewer-bottom-chrome — "참조된 곳" 띠·홈 인디케이터 포함), 재기 전엔 4칸 바(3.5rem)+안전영역.
        // 단 바를 숨기면(가로 기본·탭) PDF·HTML 처럼 본문 밖에 스크롤러를 가진(fillsFrame) 형식은 여백을 거둔다 —
        // 여백이 스크롤 영역 밖 고정 띠가 되어 가로 화면의 4할 가까이를 비우기 때문. 텍스트류는 여백이 내용과 함께 스크롤되므로
        // 그대로 둔다(토글 때 글이 들썩이지 않게).
        chromeInset &&
          kind !== 'IMAGE' &&
          !(fillsFrame && barsHidden) &&
          'pt-[calc(3.5rem+env(safe-area-inset-top))] pb-[calc(var(--viewer-bottom-chrome,calc(3.5rem+env(safe-area-inset-bottom)))+1rem)]',
      )}
      data-testid="preview-body"
    >
      {/* 드라이브 링크 원본이 휴지통·삭제 — 받지 않고 안내만(다운로드 없음).
          미지원 형식 화면과 같은 배치(가운데 큰 아이콘·이름·문구)로 맞춰 상태 화면끼리 생김새가 같게 한다. */}
      {item.unavailable && (
        <div className="m-auto flex w-full flex-col items-center gap-3 px-4 py-12 text-center" data-testid="preview-unavailable">
          <FileX className="h-16 w-16 text-muted-foreground" aria-hidden />
          <p className="text-sm font-medium break-keep wrap-break-word">{item.name}</p>
          <p className="text-sm text-muted-foreground">원본 파일을 사용할 수 없습니다.</p>
        </div>
      )}
      {!item.unavailable && error && (
        <div className="m-auto flex w-full flex-col items-center gap-3 px-4 py-12 text-center" data-testid="preview-error">
          <p className="text-sm text-destructive">미리보기를 불러오지 못했습니다.</p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={retry}>
              다시 시도
            </Button>
            <Button variant="outline" onClick={download}>
              다운로드
            </Button>
          </div>
        </div>
      )}
      {!item.unavailable && !error && (!renderable || unplayable || convertUnsupported) && (
        <UnsupportedNotice item={item} onDownload={download} />
      )}
      {/* 변환 PDF(WP-431) — 변환 중은 불확정 막대 안내, 실패는 영구(다운로드만)·일시(다시 시도 + 다운로드). */}
      {converting && <ConvertingNotice item={item} />}
      {!error && convertFailed && (
        <ConvertFailedNotice item={item} transient={convertFailed.transient} onRetry={retry} onDownload={download} />
      )}
      {/* #775: 콘텐츠 페치 중(로딩) — AI 요약 카드와 같은 animate-pulse 스켈레톤 패턴 재사용. */}
      {/* 영상·오디오 상태 알림 — 받는 중(재생 주소는 여는 중) → 재생 준비(매 % 가 아니라 전환 때만, polite). 재생 불가는 미지원 화면이 그대로 읽힌다. */}
      {isMedia && (
        <p className="sr-only" aria-live="polite" data-testid="media-status-live">
          {loading
            ? `${item.name} ${streams ? '여는 중' : '받는 중'}`
            : !error && !unplayable && mediaUrl != null
              ? `${item.name} 재생 준비됨`
              : ''}
        </p>
      )}
      {/* 통째로 받는 영상·오디오만 % 진행률 — 재생 주소는 받으며 재생하므로 주소를 받는 짧은 동안 일반 스켈레톤만. */}
      {loading && isMedia && !streams && <MediaProgress item={item} video={kind === 'VIDEO'} progress={source.progress} />}
      {loading && (!isMedia || streams) && !converted && (
        <div className="m-auto w-full max-w-md space-y-2" data-testid="preview-loading">
          <div className="h-3 w-full animate-pulse rounded bg-muted" />
          <div className="h-3 w-5/6 animate-pulse rounded bg-muted" />
          <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
        </div>
      )}
      {!error && kind === 'IMAGE' && !unplayable && content?.k === 'url' && (
        // 맞춤(확대 1)은 본문 안에 전체가 보이게, 확대는 맞춤 폭 × 배율을 명시 폭으로 준다(레이아웃 크기가 커져 스크롤 영역도 늘어난다).
        // 크기를 재기 전에는 max-w/max-h 로 화면 안에 둔다.
        <img
          src={content.url}
          alt={item.name}
          onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          // 브라우저가 못 그리는 이미지(크롬·파이어폭스의 HEIC·TIFF 등 — WP-250 부터 이미지로 분류)는 빈 그림 대신 미지원 화면 + 다운로드로.
          onError={() => setUnplayable(true)}
          // 확대 기준 요소 표식 — 핀치·두 번 탭 기준점을 이 요소 안 비율로 잡는다(여백·가운데 정렬 여백은 배율을 따르지 않으므로).
          data-zoom-content=""
          className={cn('m-auto shrink-0', fitWidth == null ? 'max-h-full max-w-full object-contain' : 'h-auto max-h-none max-w-none')}
          style={fitWidth == null ? undefined : { width: fitWidth * zoom }}
        />
      )}
      {!error && isMedia && !unplayable && mediaUrl != null && (
        <MediaPlayer
          kind={kind}
          url={mediaUrl}
          itemKey={item.key}
          name={item.name}
          session={mediaSession}
          onError={onMediaError}
          sideInset={sideInset}
        />
      )}
      {!error && (kind === 'PDF' || converted) && content?.k === 'pdf' && (
        <PdfPages blob={content.blob} zoom={zoom} onPage={onPage} onError={onPdfError} />
      )}
      {!error && kind === 'MARKDOWN' && text != null && (
        <PaperCard>
          <MarkdownMessage>{text}</MarkdownMessage>
        </PaperCard>
      )}
      {/* HTML 은 격리 iframe 으로 렌더 — 기본 스크립트 차단(#486, #732), 스크립트가 든 문서는 사용자가 허용할 수 있다(WP-1260). */}
      {!error && kind === 'HTML' && text != null && (
        <HtmlPreview
          html={text}
          title={item.name}
          securityCheckPath={item.securityCheckPath}
          onOpenPanel={onOpenPanel}
          toolbarSlot={toolbarSlot}
          allowedHtml={scriptsAllowedHtml}
          onAllowedHtmlChange={onScriptsAllowedHtmlChange}
        />
      )}
      {!error && kind === 'TEXT' && text != null && (
        <PaperCard>
          <pre className="whitespace-pre-wrap break-words text-xs">{text}</pre>
        </PaperCard>
      )}
      {!error && kind === 'CSV' && text != null && (
        <PaperCard>
          <CsvTablePreview csv={text} />
        </PaperCard>
      )}
      {/* WP-203 후속: 10MB 초과 — 크기를 보여주고 미리볼지 묻는다(동의 전엔 받지 않음). */}
      {!error && confirmSize != null && (
        <div
          className="m-auto flex w-full flex-col items-center gap-3 px-4 py-12 text-center break-keep"
          data-testid="preview-size-confirm"
        >
          <p className="text-sm">
            이 파일은 <span className="font-semibold">{formatFileSize(confirmSize)}</span> 입니다.
          </p>
          <p className="text-sm text-muted-foreground">
            미리보려면 파일 전체를 내려받아야 해서 시간이 걸릴 수 있습니다.
          </p>
          <div className="flex gap-2">
            <Button onClick={source.confirm}>미리보기</Button>
            <Button variant="outline" onClick={download}>
              다운로드
            </Button>
          </div>
        </div>
      )}
      {!error && kind === 'XLSX' && content?.k === 'buffer' && (
        <PaperCard>
          <SheetPreview buffer={content.buffer} />
        </PaperCard>
      )}
    </div>
  )
})
