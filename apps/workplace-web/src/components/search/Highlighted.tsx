// 검색어와 맞은 곳 강조 — 통합 검색 결과 줄과 게시판의 맞은 첨부 줄(WP-3451)이 같은 모양을 쓴다.
import { highlightParts } from './searchRules'

/** 글에서 검색어와 맞은 곳을 <mark> 로 강조한다. */
export function Highlighted({ text, q }: { text: string; q: string }) {
  return (
    <>
      {highlightParts(text, q).map((p, i) =>
        p.match ? (
          <mark key={i} className="rounded-sm bg-primary/15 px-0.5 text-foreground">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  )
}
