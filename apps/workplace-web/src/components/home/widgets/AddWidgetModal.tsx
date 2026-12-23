// 위젯 추가 모달 — 좌: 카테고리, 중: 카드 목록, 우: 선택한 위젯의 라이브 프리뷰(목데이터).
// 카드 클릭은 선택(하이라이트)만 하고, 프리뷰 패널의 "+ 위젯 추가" 버튼을 눌러야 실제로 추가된다
// (예전엔 카드 클릭 = 즉시 추가였으나, 어떤 위젯인지 모르고 고르는 문제를 해결하기 위해 변경).
import { createElement, Suspense, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { SELECTED_ROW_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import { CATALOG_CATEGORIES, type CatalogWidget } from './catalogRegistry'
import { getChatWidget } from './chatWidgetRegistry'
import { type DashboardWidget,getDashboardWidget } from './registry'
import { WidgetHeadingLevelProvider } from './WidgetFrame'
import { widgetPreviewFixtures } from './widgetPreviewFixtures'

const ALL_CATEGORY = '전체'
const SYSTEM_CATEGORY = '기본'

// 시스템 위젯 크기 라벨 — tall(행 2칸)·wide(그리드 전체 폭 3칸) 조합에 따라 실제 그리드 점유 크기를 표시.
function systemSizeLabel(w: DashboardWidget): string {
  const cols = w.wide ? 3 : 1
  const rows = w.tall ? 2 : 1
  return `${cols}×${rows}`
}

type CardEntry =
  | { kind: 'system'; widget: DashboardWidget }
  | { kind: 'catalog'; widget: CatalogWidget }

export function AddWidgetModal({
  open,
  onOpenChange,
  systemWidgets,
  catalogWidgets,
  disabled,
  onAdd,
  mobile = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** draft 에 아직 없는 시스템 위젯만(싱글턴 재추가 경로). */
  systemWidgets: DashboardWidget[]
  /** 카탈로그 위젯 전체(항상 노출, 다중 추가 허용). */
  catalogWidgets: CatalogWidget[]
  /** 총 인스턴스 상한 도달 시 카드 클릭 비활성화. */
  disabled: boolean
  onAdd: (type: string) => void
  /** 모바일 레이아웃 편집 중인지 — 타일형 위젯에 "한 줄 타일" 안내를 붙인다(데스크톱은 안내 없음, WP-142). */
  mobile?: boolean
}) {
  const [category, setCategory] = useState<string>(ALL_CATEGORY)
  const [selectedType, setSelectedType] = useState<string | null>(null)
  const categories = [ALL_CATEGORY, SYSTEM_CATEGORY, ...CATALOG_CATEGORIES]

  const visibleSystem: CardEntry[] =
    (category === ALL_CATEGORY || category === SYSTEM_CATEGORY ? systemWidgets : []).map((widget) => ({
      kind: 'system',
      widget,
    }))
  const visibleCatalog: CardEntry[] = (
    category === ALL_CATEGORY ? catalogWidgets : catalogWidgets.filter((w) => w.category === category)
  ).map((widget) => ({ kind: 'catalog', widget }))
  const visible = [...visibleSystem, ...visibleCatalog]

  // 카테고리를 바꾸면(또는 모달을 열면) 해당 목록의 첫 카드를 자동 선택 — 빈 프리뷰 상태 없음.
  useEffect(() => {
    if (!open) return
    setSelectedType(visible.length > 0 ? visible[0].widget.type : null)
    // category/open 변경 시에만 재선택. visible 은 category 에서 파생되므로 의존성에서 제외.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, category])

  const selectedEntry = visible.find((e) => e.widget.type === selectedType) ?? null

  // 확인 버튼 재진입 가드(WP-1954). 상태(useState)는 비동기 반영이라 같은 틱의 두 번째 클릭을 못 막고,
  // Radix Dialog 는 종료 애니메이션(Presence) 동안 내용을 남겨 더블 클릭의 두 번째 클릭이 버튼에 닿는다 → ref 로 즉시 막는다.
  const addingRef = useRef(false)

  // 가드는 모달이 열릴 때만 푼다 — 카테고리 전환 때 첫 카드를 다시 고르는 자동 선택 effect 에 합치면
  // 카테고리 전환만으로도 가드가 풀리므로, 그와 분리된 effect 로 따로 둔다.
  useEffect(() => {
    if (open) addingRef.current = false
  }, [open])

  function handleAdd() {
    if (addingRef.current || disabled || !selectedType) return
    addingRef.current = true
    onAdd(selectedType)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* DialogContent 기본 클래스가 sm:max-w-lg 라 breakpoint 없는 max-w-6xl 은 tailwind-merge 가
          다른 variant 그룹으로 취급해 덮어쓰지 못한다(512px 로 눌린 채 lg:flex-row 만 켜져 3단이
          찌그러지는 원인) — 반드시 동일 variant(sm:)로 지정해야 실제로 덮어써진다.
          max-h + overflow-y-auto: 좁은 화면에선 카테고리·카드·미리보기가 세로로 쌓여 모달이 화면보다 길어지는데,
          기본 DialogContent 는 높이 상한이 없어 위아래가 잘리고 「+ 위젯 추가」에 닿을 수 없었다(WP-648). */}
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-6xl lg:flex lg:flex-col" data-testid="add-widget-modal">
        <DialogHeader>
          <DialogTitle>위젯 추가</DialogTitle>
        </DialogHeader>
        {/* lg 이상에서 행 높이를 고정(70vh)해 카테고리 전환 시 카드 개수에 따라 모달 크기가
            요동치지 않게 한다 — 각 컬럼은 내부 overflow-y-auto 로만 스크롤.
            lg:min-h-0: 낮은 화면에서는 창(세로 flex)에 남는 높이만큼 줄어 창 바깥 스크롤이 겹치지 않는다(WP-3334).
            min-w-0: DialogContent 는 grid 라 자식 최소 폭이 내용(가로 스크롤 카테고리 탭)만큼 커져 좁은 화면에서
            오른쪽 여백이 사라진다(WP-142, 375px). lg 이상은 기존 렌더 그대로(min-w-auto). */}
        <div className="flex min-w-0 flex-col gap-4 lg:h-[70vh] lg:min-h-0 lg:min-w-auto lg:flex-row">
          <div className="flex shrink-0 gap-1 overflow-x-auto lg:h-full lg:w-32 lg:flex-col lg:overflow-y-auto lg:space-y-1" data-testid="add-widget-categories">
            {categories.map((c) => (
              <button
                key={c}
                type="button"
                className={cn(
                  'shrink-0 rounded-md px-2 py-1.5 text-left text-sm',
                  category === c ? SELECTED_ROW_CLASS : 'text-muted-foreground hover:bg-accent/50',
                )}
                data-testid="add-widget-category"
                data-category={c}
                aria-pressed={category === c}
                onClick={() => setCategory(c)}
              >
                {c}
              </button>
            ))}
          </div>
          <div
            className="flex w-full max-h-56 shrink-0 flex-col gap-2 overflow-y-auto lg:h-full lg:max-h-none lg:w-56"
            data-testid="add-widget-grid"
          >
            {visible.map(({ kind, widget }) => {
              const Icon = widget.icon
              const selected = widget.type === selectedType
              return (
                <button
                  key={widget.type}
                  type="button"
                  className={`flex flex-col items-start gap-1 rounded-md border p-3 text-left disabled:cursor-not-allowed disabled:opacity-50 ${
                    selected ? 'border-ai-accent bg-ai-accent/5' : 'hover:border-ai-accent'
                  }`}
                  data-testid="add-widget-card"
                  data-widget-type={widget.type}
                  disabled={disabled}
                  aria-pressed={selected}
                  onClick={() => setSelectedType(widget.type)}
                >
                  <Icon className="h-5 w-5 text-muted-foreground" />
                  <span className="text-sm font-medium">{widget.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {kind === 'system' ? `기본 위젯 · ${systemSizeLabel(widget)}` : `${widget.category} · ${widget.size}`}
                  </span>
                  {/* 모바일에선 본문 대신 한 줄 타일로 보이는 위젯 — 고르기 전에 알 수 있게 카드에 바로 표시. */}
                  {mobile && !widget.mobile.body && (
                    <span className="text-xs text-ai-accent" data-testid="add-widget-mobile-tile-note">
                      모바일에서는 한 줄 타일로 표시
                    </span>
                  )}
                </button>
              )
            })}
            {visible.length === 0 && (
              <p className="text-sm text-muted-foreground">이 카테고리에 추가할 수 있는 위젯이 없습니다.</p>
            )}
          </div>
          <div className="flex min-h-[24rem] flex-1 flex-col lg:h-full lg:min-h-0" data-testid="add-widget-preview">
            {selectedEntry ? (
              <>
                <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">미리보기</div>
                <div className="mb-1 text-base font-bold">{selectedEntry.widget.title}</div>
                <p className="mb-3 text-xs text-muted-foreground">{selectedEntry.widget.description}</p>
                <div className="flex-1 overflow-y-auto rounded-md border p-3">
                  <Suspense fallback={<Skeleton className="h-24 w-full" />}>
                    <PreviewBody entry={selectedEntry} />
                  </Suspense>
                </div>
                <Button className="mt-3 self-end" disabled={disabled} onClick={handleAdd} data-testid="add-widget-confirm">
                  + 위젯 추가
                </Button>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">왼쪽 목록에서 위젯을 선택하세요.</p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// 선택된 위젯을 실제 컴포넌트로 렌더 — 카탈로그는 chatWidgetRegistry, 시스템은 registry 를 그대로 재사용.
// previewData 를 주입해 실제 API 호출 없이 목데이터로 즉시 렌더한다(각 위젯 컴포넌트가 자체 지원).
function PreviewBody({ entry }: { entry: CardEntry }) {
  const previewData = widgetPreviewFixtures[entry.widget.type]
  // JSX(`<Component .../>`)로 렌더하면 react-hooks/static-components 가 "렌더 중 컴포넌트 생성"으로 오탐(false
  // positive)한다 — 레지스트리 조회는 매 호출 동일 lazy 참조를 반환할 뿐 신규 생성이 아니다.
  // createElement 로 우회(Dashboard.tsx CatalogWidgetBody 의 동일 패턴과 동등한 동작).
  if (entry.kind === 'catalog') {
    const Component = getChatWidget(entry.widget.type)
    if (!Component) return null
    // 위젯 제목은 대화상자 제목(h2 「위젯 추가」) 아래이므로 h3 로 그린다(WP-1888).
    return (
      <WidgetHeadingLevelProvider level={3}>
        {createElement(Component, { params: entry.widget.defaultParams, previewData })}
      </WidgetHeadingLevelProvider>
    )
  }
  const def = getDashboardWidget(entry.widget.type)
  if (!def) return null
  return createElement(def.Component, { count: 5, previewData })
}
