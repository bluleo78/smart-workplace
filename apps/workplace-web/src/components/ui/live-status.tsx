// 화면에는 보이지 않고 읽기 도구에만 알리는 polite live region(WP-1862, WP-3401) — 목록 끝의 실패·연결 끊김 안내가 함께 쓴다.
// 내용 변화가 읽히려면 처음부터 붙어 있어야 하므로, 부르는 쪽은 알릴 것이 없어도 떼지 말고 빈 채로 둔다.
// fixed top-0 left-0 으로 스크롤 범위에서 뺀다 — sr-only(absolute)만이면 칸 안 정적 위치에 놓인 채 담는 블록(앱 셸 main)의
// 숨은 스크롤 범위를 늘린다. relative 감싸개는 flex·grid 부모에 빈 항목을 더해 gap 이 생길 수 있어 쓰지 않는다.
import type { ReactNode } from 'react';

export function LiveStatus({ children }: { children: ReactNode }) {
  return (
    <span role="status" className="sr-only fixed top-0 left-0">
      {children}
    </span>
  );
}
