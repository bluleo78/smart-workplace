// 글쓰기 화면이 폼을 열기 전에 보이는 상태(WP-3158) — 글쓰기·고치기와 AI 초안 화면(WP-3169)이 함께 쓴다.
import { ShieldAlert } from 'lucide-react'
import { useNavigate } from 'react-router-dom'

import { Page } from '@/components/layout/Page'
import { ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { Skeleton } from '@/components/ui/skeleton'

/** 폼을 열기 전 — 불러오는 중. */
export function BoardEditorLoading() {
  return (
    <Page width="reading">
      <Page.Header />
      <Page.Body>
        <div role="status" aria-label="불러오는 중">
          <Skeleton className="h-64 w-full" />
        </div>
      </Page.Body>
    </Page>
  )
}

/** 쓰거나 고칠 권한이 없음. */
export function BoardEditorForbidden({ title, to, label }: { title: string; to: string; label: string }) {
  const navigate = useNavigate()
  return (
    <ResourceErrorState
      icon={ShieldAlert}
      title={title}
      description="게시판 관리자에게 요청하세요."
      actionLabel={label}
      onAction={() => navigate(to)}
      titleAs="h1"
    />
  )
}
