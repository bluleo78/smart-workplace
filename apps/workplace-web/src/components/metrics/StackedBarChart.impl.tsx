/**
 * StackedBarChart 의 Recharts 구현 (WP-1822). 껍데기(StackedBarChart.tsx)가 lazy import 한다.
 * 규격(설계 §7-1): 한 stackId 로 쌓고, 막대 사이 2px 는 표면색 stroke 로, 맨 위 계열만 위 끝을 둥글게,
 * 가로 점선 격자, 12px muted 축 글자, 계열 2개 이상이면 범례, limit 은 점선+라벨.
 */
import { type ReactElement, useCallback, useMemo } from 'react'
import { Bar, BarChart, type BarShapeProps, CartesianGrid, ReferenceLine, XAxis, YAxis } from 'recharts'

import { ChartContainer, ChartTooltip } from '@/components/ui/chart'

import { barPath, type BarRadius, roundCoord } from './barPath'
import { buildChartConfig, seriesColorVar } from './chartColors'
import { asChartRows, isTopSegment } from './chartData'
import { HtmlChartLegend } from './chartLegend'
import { buildTooltipContent } from './chartTooltip'
import { DEFAULT_CHART_HEIGHT, DEFAULT_CHART_WIDTH, type StackedBarChartProps } from './chartTypes'
import { CHART_MARGIN, useHtmlLegend } from './useHtmlLegend'

/** 축 눈금 글자(12px muted) */
const AXIS_TICK = { className: 'text-xs fill-muted-foreground' }
/** 맨 위 막대의 위 끝 둥글게(왼위·오른위 4px) */
const TOP_RADIUS: BarRadius = [4, 4, 0, 0]

/** Recharts 가 shape 함수에 넘기는 막대 속성(BarShapeProps) 중 쓰는 부분 */
type BarSliceProps = Pick<
  BarShapeProps,
  'x' | 'y' | 'width' | 'height' | 'name' | 'fill' | 'stroke' | 'strokeWidth' | 'cursor' | 'className' | 'payload'
>

/**
 * 막대 한 조각의 path (WP-2808) — Recharts `<Rectangle>`(애니메이션 끔)이 그리던 것과 같은 요소·속성·순서로 직접 그린다.
 * `<Rectangle>` 은 막대마다 훅·길이 측정 effect(막대마다 한 번 더 렌더)·속성 거르기를 돌아 막대 125개짜리 처리량 차트의
 * 첫 렌더를 수백 ms 로 늘렸다. 크기가 0 이거나 숫자가 아니면 `<Rectangle>` 처럼 아무것도 그리지 않는다.
 * 넘기는 속성은 name·fill·stroke·strokeWidth·cursor·className 여섯 개뿐이다(`<Rectangle>` 은 SVG 속성을 모두 넘겼다).
 * 지금 호출자는 이 여섯 개만 쓴다 — fillOpacity·strokeDasharray 같은 속성을 막대에 주려면 여기와 BarSliceProps(Pick 목록)에 함께 추가해야 한다(barPath.test 가 지원 집합을 고정한다).
 */
function renderBarPath(p: BarSliceProps, radius: BarRadius): ReactElement | null {
  const { x, y, width, height } = p
  if (x !== +x || y !== +y || width !== +width || height !== +height || width === 0 || height === 0) return null
  return (
    <path
      name={p.name}
      fill={p.fill}
      stroke={p.stroke}
      strokeWidth={p.strokeWidth}
      cursor={p.cursor}
      x={roundCoord(x)}
      y={roundCoord(y)}
      width={roundCoord(width)}
      height={roundCoord(height)}
      // `<Rectangle>` 은 반지름이 숫자일 때만 radius 속성을 남긴다.
      // 객체 스프레드는 타입 검사 우회용이다 — path 에 radius 속성이 없어 직접 쓰면 오류지만, Recharts 출력(DOM 속성)은 그대로 맞춰야 한다.
      {...{ radius: typeof radius === 'number' ? radius : undefined }}
      className={p.className ? `recharts-rectangle ${p.className}` : 'recharts-rectangle'}
      d={barPath(x, y, width, height, radius)}
    />
  )
}

export default function StackedBarChartImpl<D>({
  data,
  xKey,
  series,
  limit,
  valueFormatter,
  xFormatter,
  height,
  width,
  onBarClick,
  'aria-label': ariaLabel,
}: StackedBarChartProps<D>) {
  const config = useMemo(() => buildChartConfig(series), [series])
  // XAxis 의 dataKey 는 행 레코드(Record<string, unknown>) 기준이라 제네릭 keyof D 대신 string 으로 넓혀 넘긴다
  const xDataKey: string = xKey
  const h = height ?? DEFAULT_CHART_HEIGHT
  // 고정 크기 처리는 TrendChart.impl 과 같다(바깥 div 고정 + initialDimension).
  // 막대를 누를 수 있으면 root 를 img 로 두지 않는다(img 는 안쪽 상호작용 요소를 보조기기에서 숨긴다)
  const fixed = width !== undefined
  // 범례는 차트 밖 HTML 로 그리고 그 높이만큼 아래 여백을 준다(chartLegend.tsx — Recharts 범례 측정이 막대 전체를 다시 그리던 것을 없앤다)
  const { hasLegend, legendRef, margin } = useHtmlLegend(series, CHART_MARGIN)
  // 계열별 막대 shape 함수 — 렌더마다 새 함수를 만들지 않게 메모한다(WP-2808: 같은 props 의 재렌더에서 막대 전부를 다시 그리던 원인)
  const shapes = useMemo(
    () =>
      series.map((s, i) => (p: BarSliceProps) => {
        // 열마다 실제로 맨 위에 보이는 막대(위 계열이 0/null 이면 그 아래 계열)만 위 끝을 둥글게
        const rect = renderBarPath(p, isTopSegment(p.payload, series, i) ? TOP_RADIUS : 0)
        const value = (p.payload as Record<string, unknown> | undefined)?.[s.key]
        // 누를 수 없거나 값이 없는(0/null) 조각은 초점을 만들지 않는다
        if (!onBarClick || !value) return rect
        const row = p.payload as Record<string, unknown>
        const x = row[xKey]
        const xLabel = xFormatter ? xFormatter(x) : String(x)
        const valueText = valueFormatter ? valueFormatter(Number(value)) : String(value)
        // 마우스 클릭은 Bar.onClick 이 받고, 키보드는 조각마다 button 역할의 초점 요소로 받는다(Enter·Space)
        return (
          <g
            role="button"
            tabIndex={0}
            aria-label={`${xLabel} ${s.label} ${valueText}`}
            // 초점 표시는 안쪽 막대 path 의 테두리 색으로 — SVG <g> 의 outline 은 Safari 등에서 그려지지 않을 수 있다
            className="cursor-pointer outline-none focus-visible:[&>path]:stroke-ring"
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onBarClick(p.payload as D)
              }
            }}
          >
            {rect}
          </g>
        )
      }),
    [series, onBarClick, xKey, xFormatter, valueFormatter],
  )
  // Recharts 가 넘기는 막대 항목의 payload 가 원래 데이터 행이다
  const handleBarClick = useCallback(
    (item: { payload?: unknown }) => onBarClick?.(item.payload as D),
    [onBarClick],
  )
  const tooltipContent = useMemo(
    () => buildTooltipContent(config, xKey, xFormatter, valueFormatter),
    [config, xKey, xFormatter, valueFormatter],
  )
  return (
    <ChartContainer
      config={config}
      role={onBarClick ? 'group' : 'img'}
      aria-label={ariaLabel}
      className="relative aspect-auto w-full"
      style={fixed ? { width, height: h } : { height: h }}
      initialDimension={{ width: width ?? DEFAULT_CHART_WIDTH, height: h }}
    >
      <>
        <BarChart data={asChartRows(data)} margin={margin}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" strokeOpacity={0.5} />
          <XAxis
            dataKey={xDataKey}
            tickLine={false}
            axisLine={false}
            tickFormatter={xFormatter}
            tick={AXIS_TICK}
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={40}
            tickFormatter={valueFormatter}
            tick={AXIS_TICK}
          />
          <ChartTooltip
            content={tooltipContent}
          />
          {limit && (
            <ReferenceLine
              y={limit.value}
              // 한도가 데이터 최댓값보다 커도 선이 버려지지 않게 Y 축 범위를 늘린다(기본값 discard 는 범위 밖 선을 지운다)
              ifOverflow="extendDomain"
              strokeDasharray="4 4"
              stroke="var(--muted-foreground)"
              label={{ value: limit.label, position: 'insideTopRight', className: 'text-xs fill-muted-foreground' }}
            />
          )}
          {series.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              stackId="stack"
              fill={seriesColorVar(s.key)}
              // 막대 사이 2px 간격: 표면색 테두리로 만든다
              // --card 로 바꾸지 않는다: 다크 --card 는 반투명(oklch(1 0 0 / 4.5%))이라 틈에 아래 막대가 비친다(14장 참고)
              stroke="var(--background)"
              strokeWidth={2}
              // 열마다 실제로 맨 위에 보이는 막대(위 계열이 0/null 이면 그 아래 계열)만 위 끝을 둥글게
              shape={shapes[i]}
              isAnimationActive={false}
              onClick={onBarClick ? handleBarClick : undefined}
              cursor={onBarClick ? 'pointer' : undefined}
            />
          ))}
        </BarChart>
        {hasLegend && <HtmlChartLegend series={series} margin={CHART_MARGIN} legendRef={legendRef} />}
      </>
    </ChartContainer>
  )
}
