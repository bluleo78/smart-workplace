// 답 아래 「웹 출처」 링크 목록(WP-3188) — 웹 검색 결과의 URL 을 모아 보인다.
// 제목이 없으면 호스트를 보이고, 링크는 새 탭으로 연다(noopener noreferrer). http(s) 가 아닌 주소는 호출부(webSourcesOf)가 이미 걸렀다.
import { webSourcesOf } from '@/lib/ai/chatTurns';
import type { MessageTurn, WebSource } from '@/types/home';

/** 링크 글자 — 제목, 없으면 호스트, 그것도 못 구하면 주소 그대로. */
function sourceText(s: WebSource): string {
  const title = s.title?.trim();
  if (title) return title;
  try {
    return new URL(s.url).hostname || s.url;
  } catch {
    return s.url;
  }
}

export function WebSourceList({ sources }: { sources: WebSource[] }) {
  if (sources.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground" data-testid="web-source-list">
      <span className="font-medium">웹 출처</span>
      <ul className="flex flex-col gap-0.5">
        {sources.map((s) => (
          <li key={s.url} className="min-w-0">
            <a href={s.url} target="_blank" rel="noopener noreferrer" className="block truncate text-foreground/80 underline-offset-2 hover:underline">
              {sourceText(s)}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * 한 턴의 「웹 출처」 줄(<li>) — 단계에 webSources 가 하나도 없으면 목록을 모으지 않고 바로 null(턴마다 그려지는 곳이라 값싼 검사를 먼저),
 * 모은 결과가 비면 null. 보이는 때의 조건(마지막 턴 첫 토큰 전 미루기 등)은 호출부가 정한다.
 */
export function TurnWebSources({ turn }: { turn: MessageTurn }) {
  if (!turn.steps?.some((s) => s.webSources?.length)) return null;
  const sources = webSourcesOf(turn);
  if (sources.length === 0) return null;
  return (
    <li data-testid="chat-web-sources">
      <WebSourceList sources={sources} />
    </li>
  );
}
