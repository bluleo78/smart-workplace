import { Contact } from 'lucide-react'
import { Link } from 'react-router-dom'

import { EmptyState } from '@/components/layout/EmptyState'
import { Skeleton } from '@/components/ui/skeleton'
import { useContacts } from '@/hooks/queries/useContacts'
import { contactRowKey } from '@/lib/contactRows'
import { parseContactTypeFilter } from '@/lib/contactTypeFilter'
import { cn } from '@/lib/utils'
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
          {items.map((c) => {
            // 조직·직책 문자열 — 둘 다 없으면 빈 문자열이라 칸을 그리지 않는다.
            const orgTitle = [c.organization, c.title].filter(Boolean).join(' / ')
            return (
              <li key={contactRowKey(c)}>
                {/* 연락처 목록 → /contacts 딥링크 */}
                <Link
                  to="/contacts"
                  aria-label={`연락처: ${c.name}`}
                  className="flex items-center gap-2 py-2 text-sm hover:text-ai-accent"
                >
                  <Contact className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  {/* 세 칸은 9:7:10 비율로 폭을 나눠 좁은 위젯에서도 이메일 자리가 남는다. 이메일이 가장 길어 몫도 가장 크다. 넓은 위젯에서는 이름·조직 칸을 상한에서 멈춰 남는 폭을 뒤의 이메일이 쓴다(조직이 없는 행의 이름은 막지 않는다). 빈 칸은 그리지 않아 남은 칸이 폭을 쓴다(WP-3528). */}
                  {/* 잘린 값은 title 로 읽게 한다(WP-2754). */}
                  <span
                    className={cn('flex-9 truncate font-medium', orgTitle && c.email && 'max-w-24')}
                    title={c.name}
                    data-testid="contacts-item-name"
                  >
                    {c.name}
                  </span>
                  {orgTitle && (
                    <span
                      className={cn('flex-7 truncate text-xs text-muted-foreground', c.email && 'max-w-28')}
                      title={orgTitle}
                      data-testid="contacts-item-org"
                    >
                      {orgTitle}
                    </span>
                  )}
                  {c.email && (
                    <span
                      className="flex-10 truncate text-xs text-muted-foreground"
                      title={c.email}
                      data-testid="contacts-item-email"
                    >
                      {c.email}
                    </span>
                  )}
                </Link>
              </li>
            )
          })}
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
