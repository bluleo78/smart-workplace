// 초안 복구 안내 줄 — 본문 편집(InlineEditableBody, WP-3480)과 코멘트 수정칸(WP-3472)이 함께 쓴다.
import type { KeyboardEvent, MouseEvent } from 'react';

import { Button } from '@/components/ui/button';

/** Enter 를 누르고 있을 때의 되풀이 누름을 막는다 — 단추는 누를 때마다 다음 초안을 가리켜, 보지 못한 초안까지 처리한다(WP-3480). */
const ignoreKeyRepeat = (e: KeyboardEvent) => {
  if (e.repeat) e.preventDefault();
};

/**
 * 같은 까닭으로 더블클릭의 둘째 클릭은 무시하고 동작을 부른다. 키보드로 누르면 detail 이 0 이라 걸리지 않는다.
 */
const once = (action: () => void) => (e: MouseEvent) => {
  if (e.detail <= 1) action();
};

/**
 * 「작성 중이던 내용」 안내 줄 — [불러오기]·[버리기]. 무엇을 되살리고 버릴지는 부르는 쪽이 정한다.
 * testid 는 `${testIdPrefix}-banner|-restore|-discard`. 좁은 화면(390px)에서도 단추가 잘리지 않게 단추 묶음은 줄지 않는다.
 */
export function DraftRestoreBanner({
  message,
  onRestore,
  onDiscard,
  restoreDisabled,
  testIdPrefix,
}: {
  message: string;
  onRestore: () => void;
  onDiscard: () => void;
  restoreDisabled?: boolean;
  testIdPrefix: string;
}) {
  return (
    <div
      data-testid={`${testIdPrefix}-banner`}
      className="flex items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
    >
      <span className="min-w-0">{message}</span>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={once(onRestore)}
          onKeyDown={ignoreKeyRepeat}
          disabled={restoreDisabled}
          data-testid={`${testIdPrefix}-restore`}
        >
          불러오기
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={once(onDiscard)}
          onKeyDown={ignoreKeyRepeat}
          data-testid={`${testIdPrefix}-discard`}
        >
          버리기
        </Button>
      </div>
    </div>
  );
}
