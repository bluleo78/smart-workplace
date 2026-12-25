// 「HTML 문서」를 고치다 화면을 떠났는데 마지막 입력이 서버에 남았는지 확인하지 못했을 때의 알림(WP-3523) — 화면이 이미 없어 이 알림이 내용의 마지막 자리다.
import { toast } from 'sonner'

import { onIdentityChange } from '@/lib/auth/identityChange'
import { hasSessionFlag } from '@/lib/auth/sessionFlag'
import { copyToClipboard } from '@/lib/copyToClipboard'

/**
 * 남지 않았을 수 있다고 알린다 — 닫을 때까지 남고 「소스 복사」로 html 을 챙길 수 있다. token 은 편집 세션 표지(알림을 세션마다 하나로).
 * 로그아웃한 뒤에는 띄우지 않고, 띄운 것도 계정이 바뀌면 닫는다 — 공용 PC 에서 다음 사람이 문서 내용을 복사하지 못하게.
 * onClosed 는 알림이 닫히면(띄우지 않으면 바로) 불린다 — 두 번 불릴 수 있다.
 */
export function notifyHtmlLeftUnsent({
  token,
  title,
  html,
  onClosed,
}: {
  token: string
  title: string | undefined
  html: string
  onClosed: () => void
}): void {
  if (!hasSessionFlag()) {
    onClosed()
    return
  }
  const id = `html-left-unsent-${token}`
  const close = () => {
    stopWatching()
    onClosed()
  }
  // 계정이 바뀔 때는 바로 이어 새로고침할 수 있어, 알림이 사라지기를 기다리지 않고 닫은 것으로 친다.
  const stopWatching = onIdentityChange(() => {
    toast.dismiss(id)
    close()
  })
  toast.warning(`「${title || 'HTML 문서'}」에서 마지막으로 고친 내용이 서버에 남지 않았을 수 있습니다. 필요하면 소스를 복사해 두세요`, {
    id,
    duration: Infinity,
    closeButton: true,
    action: {
      label: '소스 복사',
      onClick: (e) => {
        // 복사에 실패하면 내용을 잃지 않게 알림을 남긴다.
        e.preventDefault()
        void copyToClipboard(html, { success: '고치던 소스를 복사했습니다' }).then((ok) => {
          if (ok) toast.dismiss(id)
        })
      },
    },
    onDismiss: close,
  })
}
