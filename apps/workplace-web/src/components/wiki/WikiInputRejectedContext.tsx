// 노트 동기화 서버가 내 입력을 버렸는지 묻는 컨텍스트(WP-3588) — 노트 편집기(WikiEditor)가 HTML 블록 NodeView 에 내려 준다.
// NodeView 는 판 미리보기·공개 공유에서도 함께 쓰여 props 로 세션을 받을 수 없다(WikiHtmlEmbedAiContext 와 같은 방식).
import { createContext, type ReactNode, useContext } from 'react'

const Ctx = createContext<() => boolean>(() => false)

/** 동기화 세션이 있는 편집 화면에서 감싼다 — isRejected 는 부를 때의 세션 상태로 답한다(입력마다 블록을 다시 그리지 않게 값이 아니라 함수로 준다). */
export function WikiInputRejectedProvider({ isRejected, children }: { isRejected: () => boolean; children: ReactNode }) {
  return <Ctx.Provider value={isRejected}>{children}</Ctx.Provider>
}

/** 서버가 읽기 전용이라 버려진 내 입력이 지금 있는지 묻는 함수 — 감싸지 않은 화면에서는 늘 false. */
// eslint-disable-next-line react-refresh/only-export-components
export function useWikiInputRejected(): () => boolean {
  return useContext(Ctx)
}
