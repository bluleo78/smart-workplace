// 「라벨: 글」 한 줄 — 통합 검색 결과의 둘째 줄과 게시판의 맞은 첨부 줄(WP-3451)이 같은 줄임 규칙을 쓴다.
import { Highlighted } from './Highlighted'

interface Props {
  /** 없으면 글만 그린다. */
  label?: string
  text: string
  q: string
  /** 잘린 글을 마저 보여 줄 툴팁. */
  textTitle?: string
}

/** 부모가 flex 줄이어야 한다. 긴 라벨(첨부 파일 이름 등)이 글을 밀어내지 않게 라벨만 40% 에서 줄이고 「: 」는 남긴다. 강조는 글에만 건다. */
export function LabeledSnippet({ label, text, q, textTitle }: Props) {
  return (
    <>
      {label && (
        <>
          <span className="max-w-[40%] shrink-0 truncate" title={label}>
            {label}
          </span>
          <span className="shrink-0 whitespace-pre">: </span>
        </>
      )}
      <span className="min-w-0 truncate" title={textTitle}>
        <Highlighted text={text} q={q} />
      </span>
    </>
  )
}
