// 기본 정보·연결된 저장소처럼 저장 뒤에도 화면에 남는 설정 폼의 값 맞추기와 제출(WP-3590).
// 저장이 끝나면 프로젝트를 다시 받는데, 그 응답이 올 때 폼을 또 맞추면 그사이 새로 쓴 글이 지워진다.
// 그래서 폼에 마지막으로 넣은 값을 기억해 두고, 다시 받은 값이 그것과 같으면 그대로 둔다.

import { type FormEvent, useEffect, useRef } from 'react';
import type { FieldValues, UseFormReturn } from 'react-hook-form';

import { useLatest } from '@/hooks/useLatest';

/**
 * 폼을 서버 값으로 맞추고, form 의 onSubmit 에 걸 함수를 돌려준다.
 * 폼은 프로젝트마다 새로 띄운다(key) — 값이 같은 다른 프로젝트로 옮긴 것은 여기서 알 수 없다.
 * @param values 서버에 저장된 값 — 내용이 바뀔 때만 폼을 맞춘다.
 * @param save 저장하고 서버에 저장된 값을 돌려준다. 실패하면 알리고 undefined 를 돌려준다.
 */
export function useSavedSettingsForm<T extends FieldValues>(
  { reset, handleSubmit }: Pick<UseFormReturn<T>, 'reset' | 'handleSubmit'>,
  values: T,
  save: (data: T) => Promise<T | undefined>,
) {
  // 객체는 그릴 때마다 새로 생기므로 내용으로 견준다.
  const received = JSON.stringify(values);
  const appliedRef = useRef<string | undefined>(undefined);
  const valuesRef = useLatest(values);

  useEffect(() => {
    if (appliedRef.current === received) return;
    appliedRef.current = received;
    reset(valuesRef.current);
  }, [received, reset, valuesRef]);

  // 저장 중의 두 번째 제출을 막는다(WP-3552) — 저장 단추를 disabled 로 끄면 초점이 body 로 떨어져 끄지 않는다.
  // ref 인 이유: 같은 틱의 두 번째 제출은 다시 그리기 전이라 mutation 의 isPending 이 아직 false 다.
  const savingRef = useRef(false);

  return async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      const result: { saved?: T } = {};
      await handleSubmit(async (data) => { result.saved = await save(data); })(e);
      // 저장된 값(다듬은 값)으로 바로 맞춘다 — 공백만 달라 서버 값이 그대로면 다시 받아도 맞추지 않아 폼이 「바뀜」으로 남는다.
      // handleSubmit 이 끝나며 「제출함」을 다시 켜므로 그 뒤에 맞춘다 — 다음에 칸을 지우는 순간 오류가 뜨지 않게.
      if (result.saved) {
        appliedRef.current = JSON.stringify(result.saved);
        reset(result.saved);
      }
    } finally {
      // 저장 뒤에도 남는 폼이라 성공·실패·검증 실패 모두 막기를 푼다.
      savingRef.current = false;
    }
  };
}
