// 결재 문서 목록(WP-3194) — 데스크톱은 표, 모바일은 두 줄 목록. 제목 링크가 키보드·낭독기 진입점이고 행 전체도 누를 수 있다.
import { Link, useNavigate } from 'react-router-dom'

import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useIsMobile } from '@/hooks/useIsMobile'
import { documentPath } from '@/lib/approval/boxes'
import { displayTitle, progressText } from '@/lib/approval/display'
import { EMPTY_GLYPH, formatDateMonthDayPadded } from '@/lib/formatters'
import { ROW_ENTRY_LINK_CLASS } from '@/lib/rowEntryLink'
import { cn } from '@/lib/utils'
import type { ApprovalDocumentSummary } from '@/types/approval'

/** 기안일 — 상신 전 임시 저장은 submittedAt 이 없어 마지막 고친 시각으로 대신한다. */
const draftedAt = (d: ApprovalDocumentSummary) => formatDateMonthDayPadded(d.submittedAt ?? d.updatedAt)

/** 긴급 표시 — 색만으로 알리지 않고 글자를 단다. 목록과 문서 화면 머리가 함께 쓴다. */
export function UrgentMark({ className }: { className?: string }) {
  return (
    <Badge variant="destructive" className={cn('shrink-0', className)}>
      긴급
    </Badge>
  )
}

/**
 * slug — 어느 함의 목록인지. 문서 화면이 돌아갈 함을 알도록 주소(?box=)에 싣는다.
 */
export function ApprovalDocumentTable({ documents, slug }: { documents: ApprovalDocumentSummary[]; slug: string }) {
  const isMobile = useIsMobile()
  const navigate = useNavigate()

  if (isMobile) {
    return (
      <ul aria-label="결재 문서 목록" className="divide-y rounded-md border">
        {documents.map((doc) => (
          <li key={doc.id}>
            <Link to={documentPath(doc.id, slug)} className="block space-y-0.5 px-3 py-2.5 hover:bg-muted/50">
              <span className="flex items-center gap-1.5">
                {doc.urgent && <UrgentMark />}
                <span className="truncate text-sm">{displayTitle(doc.title)}</span>
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {doc.docNumber ?? EMPTY_GLYPH} · {doc.drafterName} · {draftedAt(doc)} · {progressText(doc)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    )
  }

  return (
    <div className="rounded-md border">
      <Table aria-label="결재 문서 목록" className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="w-40">문서 번호</TableHead>
            <TableHead className="w-32">양식</TableHead>
            <TableHead>제목</TableHead>
            <TableHead className="w-32">기안자</TableHead>
            <TableHead className="w-24">기안일</TableHead>
            <TableHead className="w-28">진행</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {documents.map((doc) => (
            <TableRow key={doc.id} className="cursor-pointer" onClick={() => navigate(documentPath(doc.id, slug))}>
              <TableCell className="truncate text-muted-foreground">{doc.docNumber ?? EMPTY_GLYPH}</TableCell>
              <TableCell className="truncate">{doc.formName}</TableCell>
              <TableCell>
                <span className="flex min-w-0 items-center gap-1.5">
                  {doc.urgent && <UrgentMark />}
                  <Link
                    to={documentPath(doc.id, slug)}
                    onClick={(e) => e.stopPropagation()}
                    className={cn(ROW_ENTRY_LINK_CLASS, 'truncate')}
                    title={displayTitle(doc.title)}
                  >
                    {displayTitle(doc.title)}
                  </Link>
                </span>
              </TableCell>
              <TableCell className="truncate">{doc.drafterName}</TableCell>
              <TableCell className="text-muted-foreground">{draftedAt(doc)}</TableCell>
              <TableCell>{progressText(doc)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
