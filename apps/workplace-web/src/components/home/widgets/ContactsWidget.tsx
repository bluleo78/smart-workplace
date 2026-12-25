import { Contact } from 'lucide-react'
import { Link } from 'react-router-dom'

import { EmptyState } from '@/components/layout/EmptyState'
import { Skeleton } from '@/components/ui/skeleton'
import { useContacts } from '@/hooks/queries/useContacts'
import { parseContactTypeFilter } from '@/lib/contactTypeFilter'
import type { ContactSummary } from '@/types/contact'

import { useWidgetLoadError } from './useWidgetLoadError'
import { WidgetError } from './WidgetError'
import { WidgetFrame } from './WidgetFrame'

/**
 * #460: 연락처 목록 위젯 — show_contacts 지시를 받아 연락처 목록을 표시한다.
 * params: { search?, type?, org?, title? }
 * org 파라미터는 useContacts 의 organizations 인자(한 곳짜리 목록)로 매핑한다.
 * 무한스크롤 없이 첫 페이지(최대 20개)만 표시.
 */
export default function ContactsWidget({
  params,
  previewData,
}: {
  params?: Record<string, unknown>
  previewData?: ContactSummary[]
}) {
  const search = (params?.search as string) ?? ''
  // type 이 없거나 알려진 값이 아니면 전체 조회 'ALL'(WP-3240).
  const typeFilter = parseContactTypeFilter(params?.type)
  // show_contacts 에서 'org' 로 전달 — useContacts 의 organizations 인자로 매핑.
  const org = (params?.org as string) || undefined
  const title = (params?.title as string) || undefined

  const query = useContacts(search, typeFilter, org ? [org] : [], title, {
    enabled: !previewData,
  })
  const { data, isLoading } = query
  // 실패·끊김 안내 — 조건(params)이 바뀌면 앞 조건의 끊김을 잇지 않는다.
  const loadError = useWidgetLoadError(previewData ? [] : [query], params)

  // 실패 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 그대로 둬야 다시 시도의 초점이 남는다(WP-881).
  if (loadError) {
    return (
      <WidgetFrame title="연락처">
        <WidgetError {...loadError} testId="contacts-error" />
      </WidgetFrame>
    )
  }
  if (!previewData && isLoading) {
    return (
      <WidgetFrame title="연락처">
        <Skeleton className="h-24 w-full" />
      </WidgetFrame>
    )
  }

  // 첫 페이지의 items 배열만 사용(최대 20개, 무한스크롤 없음).
  const items = (previewData ?? data?.pages?.[0]?.items ?? []).slice(0, 20)

  return (
    <WidgetFrame title="연락처">
      {items.length > 0 ? (
        <ul className="divide-y" data-testid="contacts-items">
          {items.map((c) => (
            <li key={`${c.type}-${c.id}`}>
              {/* 연락처 목록 → /contacts 딥링크 */}
              <Link
                to="/contacts"
                aria-label={`연락처: ${c.name}`}
                className="flex items-center gap-2 py-2 text-sm hover:text-ai-accent"
              >
                <Contact className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                {/* 이름 */}
                <span className="w-24 shrink-0 truncate font-medium" title={c.name}>{c.name}</span>
                {/* 조직·직책 — 둘 다 없으면 공백 */}
                {/* 잘린 값은 title 로 읽게 하되, 값이 없으면 빈 title 을 달지 않는다(WP-2754). */}
                <span
                  className="w-28 shrink-0 truncate text-xs text-muted-foreground"
                  title={[c.organization, c.title].filter(Boolean).join(' / ') || undefined}
                >
                  {[c.organization, c.title].filter(Boolean).join(' / ')}
                </span>
                {/* 이메일 */}
                <span className="flex-1 truncate text-xs text-muted-foreground" title={c.email || undefined}>
                  {c.email ?? ''}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={Contact}
          title="연락처가 없습니다"
          description="조건에 맞는 연락처가 없습니다."
          testId="contacts-empty"
          variant="widget"
        />
      )}
    </WidgetFrame>
  )
}
