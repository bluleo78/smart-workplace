import { type Ref, useLayoutEffect, useRef } from 'react'

import { cn } from '@/lib/utils'
import type { WorkflowProblem } from '@/lib/workflows'

import { splitUnderlineSegments } from './workflowYamlSegments'

// leading-6(=1.5rem)는 아래 밑줄 층의 빈 칸 높이(줄 수 × 1.5rem)와 같아야 한다 — 바꾸면 빈 칸 높이도 함께 바꾼다(WP-2546)
// WP-2549: index.css 의 coarse(터치) 규칙은 textarea 만 16px 로 올려, 밑줄 층·gutter 가 14px 로 남아
// 물결 밑줄이 짧고 어긋났다. 세 층이 공용하는 이 클래스에서 같이 올려 글자 폭을 맞춘다. index.css 가 고정 16px 라 rem(text-base)이 아닌 같은 고정값을 써, 브라우저 기본 글자 크기를 바꾼 기기에서도 어긋나지 않게 한다.
const codeClass = 'm-0 px-3 py-2 font-mono text-sm pointer-coarse:text-[16px] leading-6 whitespace-pre [tab-size:2]'

/**
 * 줄 번호와 밑줄은 입력과 같은 줄 높이를 쓰고 textarea 스크롤에 맞춰 움직인다.
 * WP-2202: 고정 줄 수(rows) 대신 부모가 준 높이를 h-full 로 채운다 — 긴 YAML 은 textarea 안에서 스크롤한다.
 * 부모 높이가 정해지지 않은 곳(좁은 폭에서 쌓일 때)에서도 16줄 칸으로 줄지 않게 기본 최소 높이 max(24rem, 60svh) 를 둔다.
 */
export function WorkflowYamlEditor({
  yaml, problems, textareaRef, onChange, readOnly, className,
}: {
  yaml: string
  problems: WorkflowProblem[]
  textareaRef: Ref<HTMLTextAreaElement>
  onChange: (yaml: string) => void
  readOnly: boolean
  /** 바깥에서 주는 크기 클래스 — 루트에 합친다(기본 최소 높이를 넓은 폭에서 덮어쓰는 등) */
  className?: string
}) {
  const gutter = useRef<HTMLDivElement>(null)
  const underlineLayer = useRef<HTMLDivElement>(null)
  const underlinePre = useRef<HTMLPreElement>(null)
  // 긴 줄을 지워 scrollLeft 가 scroll 이벤트 없이 줄어들 수 있다 — 문서가 바뀔 때마다 밑줄 층 이동값을 textarea 의 실제 scrollLeft 에 다시 맞춘다(WP-2546 리뷰 후속)
  useLayoutEffect(() => {
    // textareaRef 는 바깥이 준 것이라 이 층의 형제 textarea 를 DOM 에서 찾는다
    const input = underlineLayer.current?.parentElement?.querySelector('textarea')
    if (underlinePre.current && input) underlinePre.current.style.transform = 'translateX(' + -input.scrollLeft + 'px)'
  }, [yaml])
  const lines = yaml.split('\n')
  const severityByLine = new Map<number, WorkflowProblem['severity']>()
  for (const problem of problems) {
    if (severityByLine.get(problem.line) !== 'ERROR') severityByLine.set(problem.line, problem.severity)
  }

  return (
    <div
      data-testid="workflow-yaml-editor"
      className={cn('grid h-full min-h-[max(24rem,60svh)] min-w-0 grid-cols-[auto_minmax(0,1fr)] overflow-hidden rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring/50', className)}
    >
      <div
        ref={gutter}
        aria-hidden="true"
        data-testid="workflow-yaml-gutter"
        className="relative overflow-hidden border-e bg-muted/50 text-end font-mono text-sm pointer-coarse:text-[16px] text-muted-foreground"
        style={{ width: 'calc(' + String(lines.length).length + 'ch + 1.5rem)' }}
      >
        <div className={cn(codeClass, 'absolute inset-x-0 top-0 pb-8 tabular-nums')}>
          {/* WP-2546: 줄마다 div 를 두면 긴 YAML 에서 노드 수가 줄 수만큼 늘어 탭 진입이 느려진다 — 줄 번호를 개행으로 이은 텍스트 한 덩이로 그린다(whitespace-pre + leading-6 이라 줄 높이 24px 은 그대로). */}
          {lines.map((_, index) => index + 1).join('\n')}
        </div>
      </div>
      <div className="relative min-w-0">
        <div ref={underlineLayer} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <pre ref={underlinePre} className={cn(codeClass, 'min-w-max pb-8 text-transparent')}>
            {/* WP-2546: 이 층의 글자는 투명이라 밑줄이 필요한 줄 말고는 높이만 맞추면 된다. 모든 줄 글자를 다시 배치하면(textarea 와 같은 글자를 두 번 배치) 긴 YAML 에서 탭 진입이 1초 가까이 막힌다.
                문제 줄은 글자와 밑줄을 그리고, 문제 없는 연속 줄은 글자 없이 줄 수 × 1.5rem(leading-6) 높이의 빈 칸으로 채운다. */}
            {splitUnderlineSegments(lines, severityByLine).map(({ start, lines: segmentLines, severity }) => (
              severity ? (
                <span
                  key={start}
                  data-testid={'workflow-yaml-line-' + start}
                  className={cn(
                    'block min-h-6 underline decoration-wavy underline-offset-2',
                    severity === 'ERROR' && 'decoration-destructive',
                    severity === 'WARNING' && 'decoration-warning-text',
                  )}
                >
                  {segmentLines[0] || '\u00a0'}
                </span>
              ) : (
                <span key={start} className="block" style={{ height: segmentLines.length * 1.5 + 'rem' }} />
              )
            ))}
          </pre>
        </div>
        <textarea
          ref={textareaRef}
          aria-label="워크플로우 YAML"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          wrap="off"
          readOnly={readOnly}
          value={yaml}
          onChange={(event) => onChange(event.target.value)}
          onScroll={({ currentTarget }) => {
            if (gutter.current) gutter.current.scrollTop = currentTarget.scrollTop
            // 가로는 scrollLeft 대신 옮겨 그린다 — 글자 없는 빈 칸 때문에 이 층의 가로 폭이 textarea 보다 좁을 수 있어 scrollLeft 는 그 폭에서 잘린다
            if (underlineLayer.current) underlineLayer.current.scrollTop = currentTarget.scrollTop
            if (underlinePre.current) underlinePre.current.style.transform = 'translateX(' + -currentTarget.scrollLeft + 'px)'
          }}
          className={cn(codeClass, 'relative block h-full w-full resize-none overflow-auto bg-transparent outline-none')}
        />
      </div>
    </div>
  )
}
