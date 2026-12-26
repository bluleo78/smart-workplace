// 데스크톱 편집 모드 위젯 카드(WP-161 에서 Dashboard.tsx 로부터 분리).
import { CSS } from '@dnd-kit/utilities'
import { ArrowDown, ArrowUp, GripVertical, PanelTop, PanelTopClose } from 'lucide-react'
import type { ReactNode } from 'react'

import { HOME_FOCUS_RING } from '@/components/home/focusRing'
import { bodySectionTitleClass } from '@/components/layout/sidebar-link'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useSortableItem } from '@/lib/dnd/useSortableItem'
import { DROP_TARGET_CLASS } from '@/lib/dndDropClass'

import { type CatalogConfigPatch, entryTitle, isWideEntry, type ResolvedEntry } from './resolvedEntry'
import { WidgetControlTooltip, WidgetCountSelect, WidgetEditControls } from './WidgetEditControls'

/** 편집 모드 위젯 카드 — 본문 + 표시/숨김·이동·(시스템)항목수/(카탈로그)설정·삭제 컨트롤. 숨김은 dimmed 로 잔류(재표시 경로). */
export function EditableWidgetCard({
  entry,
  body,
  index,
  total,
  onMove,
  onToggleHidden,
  onToggleChromeless,
  onCount,
  onApplyCatalogConfig,
  onRemove,
  onSettingsPresenceChange,
  cardRef,
  upRef,
  downRef,
  highlighted,
}: {
  entry: ResolvedEntry
  /** 위젯 본문 자리 — 호스트가 그린 본문 DOM 을 붙이는 OutPortal(WP-2077). */
  body: ReactNode
  index: number
  total: number
  onMove: (dir: -1 | 1) => void
  onToggleHidden: () => void
  onToggleChromeless: () => void
  onCount: (count: number) => void
  onApplyCatalogConfig: (patch: CatalogConfigPatch) => void
  onRemove: () => void
  /** 설정 팝오버가 뜨고 사라질 때 — 그동안 목록이 열 수를 붙잡는다. */
  onSettingsPresenceChange: (present: boolean) => void
  // 포커스 복원용 ref(I2: 경계 이동 후 포커스 유지) — 카드/위·아래 버튼.
  cardRef: (el: HTMLDivElement | null) => void
  upRef: (el: HTMLButtonElement | null) => void
  downRef: (el: HTMLButtonElement | null) => void
  /** 방금 추가된 위젯이면 true — 테두리 강조 표시(4초 후 자동 해제, 타이밍은 useDashboardEditDraft 가 관리). */
  highlighted: boolean
}) {
  const Icon = entry.def.icon
  const title = entryTitle(entry)
  const { cfg } = entry
  // 드래그앤드랍 재배치 — 핸들(GripVertical)에서만 드래그 시작(카드 내 다른 버튼과 제스처 분리).
  // data.wide — 충돌 판정(dashboardCollision)이 전체 폭 카드로 위아래 묶음을 가른다.
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging, isOver } =
    useSortableItem({ id: cfg.id, data: { wide: isWideEntry(entry) } })
  // 놓을 자리 표시(WP-3327) — 다른 카드를 밀지 않으므로 올라가 있는 카드를 표시해 알린다.
  const isDropTarget = isOver && !isDragging
  const dragStyle = { transform: CSS.Translate.toString(transform), transition }
  return (
    <Card
      ref={(el) => {
        setNodeRef(el)
        cardRef(el)
      }}
      style={dragStyle}
      tabIndex={-1}
      // transition-shadow duration-700 은 강조 표시(ring-ai-accent) 페이드 인/아웃용. 다만 이 상태로는
      // 키보드 포커스 링(focus-visible:ring-2)도 같이 700ms 페이드 되어 포커스 이동이 굼떠 보이는 접근성
      // 회귀가 생긴다 — focus-visible:transition-none 으로 포커스 시에만 트랜지션을 무효화해 포커스 링은
      // 즉시 나타나게 하고, 강조 표시의 페이드 인/아웃(비-포커스 상태)은 그대로 유지한다.
      className={`gap-3 py-4 transition-shadow duration-700 ${HOME_FOCUS_RING} focus-visible:transition-none${cfg.hidden ? ' opacity-50' : ''}${highlighted ? ' ring-2 ring-ai-accent' : ''}${isDragging ? ' relative z-10 opacity-50' : ''}${isDropTarget ? ` ${DROP_TARGET_CLASS.over}` : ''}`}
      data-testid="dashboard-widget"
      data-widget={cfg.type}
      data-widget-id={cfg.id}
      data-hidden={cfg.hidden}
      data-just-added={highlighted ? 'true' : undefined}
      data-drop-over={isDropTarget ? 'true' : undefined}
    >
      <CardHeader className="px-4">
        {/* WP-3529: 제목과 단추가 한 줄에 안 들어가면 단추 묶음이 아랫줄로 내려간다(flex-wrap) —
            전에는 긴 표시 이름이 단추를 카드 밖으로 밀어 누를 수 없었다. */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* min-w-0: 제목 묶음이 카드 폭까지 줄 수 있어야 안의 제목이 줄바꿈된다. */}
          <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
            {/* WP-2735: 아이콘은 16px 그대로, 단추 박스만 24×24 로 — 최소 타겟(디자인 시스템 §I, WCAG 2.5.8). */}
            {/* 핸들을 activator 로 등록 — 놓은 뒤 dnd-kit 이 초점을 카드가 아니라 핸들로 돌려준다(열을 옮겨 새로 만들어져도, WP-3327). */}
            <button
              ref={setActivatorNodeRef}
              type="button"
              className={`inline-flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground hover:text-foreground ${HOME_FOCUS_RING}`}
              data-testid="widget-drag-handle"
              aria-label={`드래그 핸들: ${title}`}
              {...attributes}
              {...listeners}
            >
              <GripVertical className="h-4 w-4" />
            </button>
            <Icon className="h-4 w-4 shrink-0" />
            {/* WP-1885: 위젯 제목을 h2 로(CardTitle 과 같은 data-slot). 핸들·이동 단추는 헤딩 밖.
                WP-1941: 일반 모드(WidgetCard)와 같은 섹션 제목 토큰(14px/20px/600)으로 맞춘다 — 이전 font-medium(500) 불일치 해소.
                WP-3529: 한글은 낱말 단위로 줄을 바꾸고(break-keep), 띄어쓰기 없는 긴 이름만 어디서든 끊어 카드를 넘지 않게(wrap-anywhere). */}
            <h2 data-slot="card-title" className={`${bodySectionTitleClass} wrap-anywhere break-keep`}>
              {title}
            </h2>
          </div>
          <TooltipProvider delayDuration={300}>
            {/* ml-auto: 아랫줄로 내려가도 오른쪽 끝에 남는다.
                flex-wrap·min-w-0: 레일을 펼치고 옆 패널을 끝까지 넓힌 1024px 의 한 열처럼 카드가 단추 한 줄보다 좁으면 단추끼리도 줄을 바꾼다 —
                줄지 않으면 뒤쪽 단추가 카드 밖으로 나간다(WP-3529). */}
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
              <WidgetControlTooltip label={`위로 이동: ${title}`}>
                <Button
                  ref={upRef}
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  data-testid="widget-move-up"
                  aria-label={`위로 이동: ${title}`}
                  disabled={index === 0}
                  onClick={() => onMove(-1)}
                >
                  <ArrowUp className="h-4 w-4" />
                </Button>
              </WidgetControlTooltip>
              <WidgetControlTooltip label={`아래로 이동: ${title}`}>
                <Button
                  ref={downRef}
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  data-testid="widget-move-down"
                  aria-label={`아래로 이동: ${title}`}
                  disabled={index === total - 1}
                  onClick={() => onMove(1)}
                >
                  <ArrowDown className="h-4 w-4" />
                </Button>
              </WidgetControlTooltip>
              <WidgetEditControls
                entry={entry}
                title={title}
                buttonClassName="size-8"
                onToggleHidden={onToggleHidden}
                onApplyCatalogConfig={onApplyCatalogConfig}
                onRemove={onRemove}
                onSettingsPresenceChange={onSettingsPresenceChange}
                afterHide={
                  <WidgetControlTooltip
                    label={cfg.chromeless ? `테두리·제목 표시: ${title}` : `테두리·제목 숨김: ${title}`}
                  >
                    <Button
                      type="button"
                      variant={cfg.chromeless ? 'default' : 'ghost'}
                      size="icon"
                      className="size-8"
                      data-testid="widget-chromeless-toggle"
                      aria-label={cfg.chromeless ? `테두리·제목 표시: ${title}` : `테두리·제목 숨김: ${title}`}
                      aria-pressed={Boolean(cfg.chromeless)}
                      onClick={onToggleChromeless}
                    >
                      {/* Eye/EyeOff 와 동일 관례 — 아이콘이 "현재 상태"를 나타낸다(테두리 있음/없음). */}
                      {cfg.chromeless ? (
                        <PanelTopClose className="h-4 w-4" />
                      ) : (
                        <PanelTop className="h-4 w-4" />
                      )}
                    </Button>
                  </WidgetControlTooltip>
                }
              />
            </div>
          </TooltipProvider>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 px-4">
        <WidgetCountSelect entry={entry} title={title} onCount={onCount} />
        {body}
      </CardContent>
    </Card>
  )
}
