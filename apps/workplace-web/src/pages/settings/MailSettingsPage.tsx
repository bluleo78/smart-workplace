// apps/workplace-web/src/pages/settings/MailSettingsPage.tsx
// 설정 > 개인 > 메일 계정 — 개인 IMAP/SMTP 계정 추가/수정/삭제.
// 리스트/스캔 목적 화면이라 풀폭(#674) — TokenSettingsPage(#655)를 참조 구현으로 삼는다.
// 추가/수정 다이얼로그는 여기서 소유해 "계정 추가" 버튼을 헤더 actions 에 올린다.
// 계정 목록 아래에 사용자당 하나인 메일 서명 카드(WP-1517)를 둔다 — 서명은 계정별이 아니라 사람별이다.
// 서명 다음에 작성 방식 카드(WP-1744) — 새 작성을 열 곳(읽기 창·우측 하단·새 창)도 사람별 설정이다.
// 그 아래 목록 보기 카드(WP-2982) — 한 통씩 / 대화로 묶기도 사람별 설정이다.
import { useState } from 'react'

import { SettingsPage } from '@/components/layout/SettingsPage'
import { Button } from '@/components/ui/button'
import { useMailAccounts } from '@/hooks/queries/useMailAccounts'
import { MailAccountDialog } from '@/pages/profile/components/MailAccountDialog'
import { MailAccountsSection } from '@/pages/profile/MailAccountsSection'
import { MailComposeModeCard } from '@/pages/settings/MailComposeModeCard'
import { MailListViewCard } from '@/pages/settings/MailListViewCard'
import { MailSignatureCard } from '@/pages/settings/MailSignatureCard'
import type { MailAccountResponse } from '@/types/mailAccount'

export default function MailSettingsPage() {
  const { data: accounts } = useMailAccounts()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<MailAccountResponse | null>(null)

  const globalAiEnabled = accounts?.some((a) => a.aiEnabled) ?? false

  const openAdd = () => {
    setEditing(null)
    setDialogOpen(true)
  }
  const openEdit = (acc: MailAccountResponse) => {
    setEditing(acc)
    setDialogOpen(true)
  }

  return (
    <SettingsPage
      title="메일 계정"
      width="full"
      actions={
        <Button onClick={openAdd} data-testid="mail-add-trigger">
          계정 추가
        </Button>
      }
    >
      <MailAccountsSection onEdit={openEdit} />
      <MailSignatureCard />
      <MailComposeModeCard />
      <MailListViewCard />
      <MailAccountDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        account={editing}
        defaultAiEnabled={globalAiEnabled}
      />
    </SettingsPage>
  )
}
