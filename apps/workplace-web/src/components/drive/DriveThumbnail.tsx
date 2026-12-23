import {
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  FileType,
  Image as ImageIcon,
  Presentation,
  Video,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { useDriveThumbnail } from '../../hooks/queries/useDriveThumbnail'
import { canonicalMime, isVideoFile } from '../../lib/mimeFromFilename'
import { isPresentationMime } from '../../lib/previewKind'

/**
 * 파일 셀 썸네일. IMAGE 는 썸네일 blob(objectURL)을 표시하고, 썸네일이 없거나(생성실패/webp 등)
 * 비이미지면 카테고리 아이콘으로 폴백.
 * blob 조회는 React Query(useDriveThumbnail)가 캐시 — 404(생성 실패)도 negative-cache 되어
 * 목록 재방문(리스트 재마운트)마다 동일 요청을 반복하지 않는다(#615).
 * objectURL 은 캐시된 blob 이 바뀔 때만 새로 생성하고, 이전 objectURL 은 그때/언마운트 시 revoke.
 *
 * #701: 검색결과·폴더선택모달·100행 이하 폴더는 전체 파일을 한 번에 마운트하고(100행을 넘는 폴더만 창 렌더링, WP-3278)
 * 창 안의 덧그림 행도 화면 밖이므로, 뷰포트 밖 항목까지 즉시 썸네일 쿼리를 발사하면 파일 수에 비례해 요청이 폭증(N+1)한다.
 * IntersectionObserver 로 요소가 뷰포트(rootMargin 200px 여유)에 들어올 때만 쿼리를 활성화하고,
 * 최초 진입 후에는 재요청 방지를 위해 즉시 disconnect — 스크롤로 벗어나도 언로드하지 않는다.
 */
export function DriveThumbnail({
  fileId,
  category,
  available = true,
  mimeType,
  name,
}: {
  fileId: number
  category: string
  /** 파일 이름 — 형식이 비었거나 octet-stream 으로 저장된 파일(VIDEO 범주 전 동영상 등)을 확장자로 알아보려고 쓴다(WP-1519). */
  name?: string
  /** 파일 형식(서버 값 그대로 — 여기서 정규화한다) — 카테고리로는 구분되지 않는 발표 자료(pptx·ppt, WP-431)를 슬라이드 아이콘으로 보이려고 쓴다. */
  mimeType?: string
  // #739: 원본 blob 이 유실된 파일 — false 면 썸네일 요청 자체를 보내지 않고 플레이스홀더만 표시.
  available?: boolean
}) {
  const [inView, setInView] = useState(false)
  const elRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const el = elRef.current
    if (!el || inView) return
    // IntersectionObserver 미지원 환경(구형 브라우저)에서는 폴리필 없이 항상 지원된다고 가정 —
    // 현재 타겟 브라우저(Evergreen)에서 100% 지원되므로 폴백 없이 단순화.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const { data: blob } = useDriveThumbnail(fileId, inView && available && category === 'IMAGE')
  const [url, setUrl] = useState<string | null>(null)

  // 페인트 전에 URL 을 만든다(layout effect) — 창 렌더링에서 다시 붙는 행(WP-3278)은 blob 이 이미 캐시에 있어(조회가 꺼진 동안에도 돌려준다)
  // 첫 화면부터 이미지여야 한다. 그린 뒤에 만들면 아이콘이 한 번 깜빡인다.
  useLayoutEffect(() => {
    if (!blob) {
      setUrl(null)
      return
    }
    const objectUrl = URL.createObjectURL(blob)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [blob])

  // 관찰 대상 엘리먼트 — 뷰포트 진입 전에도 자리(h-8 w-8)를 유지해 레이아웃 시프트가 없다.
  if (available && category === 'IMAGE' && url) {
    return (
      <div ref={elRef} className="h-8 w-8 shrink-0">
        {/* 브라우저 기본 이미지 드래그 금지 — 행 끌어 옮기기(WP-364) 포인터를 가로채고 업로드 드롭존 외곽선을 켠다. */}
        <img src={url} alt="" draggable={false} className="h-8 w-8 rounded object-cover" />
      </div>
    )
  }

  // #739: 원본 유실 파일 — 실제 콘텐츠를 반영할 수 없으므로 포맷 무관 제네릭 플레이스홀더.
  if (!available) {
    return (
      <div ref={elRef} className="h-8 w-8 shrink-0">
        <FileIcon className="h-8 w-8 p-1 text-muted-foreground opacity-50" aria-hidden />
      </div>
    )
  }

  // 알려진 포맷은 포맷별 아이콘으로: 문서(PDF/DOCX)→문서, 표(CSV/XLSX)→스프레드시트,
  // 텍스트→텍스트, 이미지→이미지. 미지(UNKNOWN 등)만 제네릭 파일 아이콘.
  // 발표 자료(pptx·ppt)는 카테고리(DOCUMENT)와 무관하게 슬라이드 아이콘으로 먼저 구분한다(WP-431).
  // 동영상은 범주(VIDEO) 또는 형식·이름(attachmentMime 규칙)으로 고른다(WP-1519) — VIDEO 범주 전에 올라온 동영상은 OTHER 범주에
  // 브라우저 형식(video/mp4) 또는 octet-stream 으로 저장돼 있어, 형식이 범용이면 파일 이름 확장자로 본다.
  const Icon =
    mimeType != null && isPresentationMime(canonicalMime(mimeType))
      ? Presentation
      : category === 'VIDEO' || isVideoFile(mimeType, name)
        ? Video
      : category === 'PDF' || category === 'DOCUMENT'
        ? FileText
        : category === 'DATA'
          ? FileSpreadsheet
          : category === 'TEXT'
            ? FileType
            : category === 'IMAGE'
              ? ImageIcon
              : FileIcon
  return (
    <div ref={elRef} className="h-8 w-8 shrink-0">
      <Icon className="h-8 w-8 p-1 text-muted-foreground" aria-hidden />
    </div>
  )
}
