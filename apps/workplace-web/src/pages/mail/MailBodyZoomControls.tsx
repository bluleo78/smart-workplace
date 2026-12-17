import { Minus, Plus } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { canZoomIn, canZoomOut, MAIL_ZOOM_DEFAULT, zoomIn, zoomOut } from '@/lib/mailZoom'

/**
 * 메일 본문 확대·축소 단추 묶음(WP-2276) — 「− 120% +」.
 * 가운데 비율 단추를 누르면 100% 로 돌아간다. 80/200% 끝에서는 해당 쪽이 disabled.
 * 비율 상태는 부모(MessageDetailPanel)가 메일별로 들고 있고, 여기는 표시·변경 요청만 맡는다.
 */
export function MailBodyZoomControls({ pct, onChange }: { pct: number; onChange: (pct: number) => void }) {
  return (
    <div role="group" aria-label="본문 확대·축소" className="flex items-center">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="mail-zoom-out"
        aria-label="본문 축소"
        disabled={!canZoomOut(pct)}
        onClick={() => onChange(zoomOut(pct))}
      >
        <Minus aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="mail-zoom-reset"
        aria-label={`본문 확대 비율 ${pct}% — 눌러서 100%로`}
        className="min-w-12 tabular-nums"
        onClick={() => onChange(MAIL_ZOOM_DEFAULT)}
      >
        {pct}%
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="mail-zoom-in"
        aria-label="본문 확대"
        disabled={!canZoomIn(pct)}
        onClick={() => onChange(zoomIn(pct))}
      >
        <Plus aria-hidden />
      </Button>
    </div>
  )
}
