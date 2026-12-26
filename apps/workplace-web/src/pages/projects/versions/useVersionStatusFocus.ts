// 버전 상세 머리 단추로 상태를 바꾼 뒤의 포커스(WP-3652) — 출시·출시 취소·복원은 끝나면 누른 단추가 사라져 포커스가 body 로 떨어지고,
// 다음 Tab 이 화면 처음부터 시작한다. 상태가 바뀐 뒤 남아 있는 「편집」(접혔으면 ⋯)으로 옮긴다.
import { useEffect, useRef, useState } from 'react';

import { useHeaderDensity } from '@/components/layout/HeaderDensityContext';
import { useRestoreFocusAfterAction } from '@/hooks/useRestoreFocusAfterAction';
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit';
import { findHeaderOpener } from '@/lib/findHeaderOpener';

import type { VersionResponse } from '../../../types/version';

type VersionStatus = VersionResponse['status'];

/** 상태가 바뀌어도 머리 줄에 남는 단추 — 펼쳤으면 「편집」, 접혔으면 ⋯. */
const remainingButton = () => findHeaderOpener(['version-edit', 'mobile-header-more']);

export function useVersionStatusFocus(status: VersionStatus | undefined) {
  // 누를 때의 상태 — 창이 닫히고 나서 재조회가 상태를 바꾸므로, 이 상태에서 벗어난 때를 동작의 끝으로 본다.
  const [pressed, setPressed] = useState<VersionStatus | null>(null);
  const changed = pressed !== null && status !== undefined && status !== pressed;
  const { triggerProps, clear, markPending } = useRestoreFocusAfterAction({
    active: pressed !== null && !changed,
    getTarget: remainingButton,
  });

  // 「출시 취소」는 「출시」보다 넓어, 상태가 바뀐 직후 머리 줄이 접히거나 펴지며 방금 포커스를 받은 단추까지 사라지는 폭이 있다(1280px 창 + 도움말).
  // 그때 한 번만 새로 보이는 단추로 다시 옮긴다. 위 훅의 복원 효과 다음에 돌아야 하므로 아래에 둔다.
  const { folded } = useHeaderDensity();
  const focusedButton = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!changed) return;
    const button = remainingButton();
    focusedButton.current = button !== null && document.activeElement === button ? button : null;
  }, [changed]);
  useEffect(() => {
    const button = focusedButton.current;
    focusedButton.current = null;
    if (button && !button.isConnected && focusLostOrDetached()) remainingButton()?.focus({ preventScroll: true });
  }, [folded]);

  return {
    /** 확인 창을 거치는 단추(출시) — 창을 열 때 지금 상태를 기억한다. 옮기는 것은 released 를 부른 뒤다. */
    remember: () => setPressed(status ?? null),
    /** 출시에 성공했다 — 창을 취소하면 부르지 않으므로 「출시」에 돌아온 포커스를 그대로 둔다. */
    released: markPending,
    /** 바로 실행하는 단추(출시 취소·복원)에 펼쳐 넣는다 — 키보드로 눌렀을 때만 옮기고, 실패하면 onFailed 로 거둔다. */
    actionProps: (run: (onFailed: () => void) => void) =>
      triggerProps(() => {
        setPressed(status ?? null);
        run(clear);
      }),
  };
}
