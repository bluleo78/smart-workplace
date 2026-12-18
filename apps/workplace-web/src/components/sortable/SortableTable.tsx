// 공용 정렬 표 틀(WP-2915) — DndContext(센서·충돌 감지·한국어 낭독)와 SortableContext 를 한 곳에 묶는다.
// 표(Table)와 줄(useSortableItem)은 호출 측이 children 으로 그린다. 순서 계산은 order.ts.
// 센서: 포인터는 8px 움직여야 끌기 시작(클릭과 구분), 키보드는 Space 집기 → 방향키 → Space 놓기.
// 재렌더 회귀(WP-1693) — 낭독 문구는 끌기 중에 만들어지므로 props 를 ref 로 읽어, 목록이 바뀔 때마다 DndContext 설정이 새로 만들어지지 않게 한다.

import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  type KeyboardCoordinateGetter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { type ReactNode, useCallback, useMemo } from 'react';

import { useLatest } from '@/hooks/useLatest';

import { createSkippingKeyboardCoordinates, isKeyboardDrag } from './keyboardCoordinates';

/** 낭독 문구 생성 함수 모음 — name 은 줄 이름, position 은 1부터 센 자리. 없으면 기본 문구. */
export interface SortableAnnouncementTexts {
  /** 줄 이름(id → 이름). 기본 「항목」. */
  nameOf?: (id: string) => string;
  /** 줄 자리(id → 1 시작 번호, 모르면 0). 기본은 rowIds 순서. */
  positionOf?: (id: string) => number;
  /** 줄 자리 문구(id → 「개발 그룹 2번째 자리」). 주면 positionOf 번호 대신 쓴다 — 머리줄이 낀 목록용(WP-2916). 빈 문자열이면 번호 문구로 되돌린다. */
  positionTextOf?: (id: string) => string;
  /** 스크린리더 사용 안내(집기·놓기 키). */
  instructions?: string;
}

const DEFAULT_INSTRUCTIONS = 'Space 키로 항목을 집고, 위아래 방향키로 자리를 고른 뒤 Space 키로 놓으세요. Esc 키를 누르면 취소됩니다.';

/**
 * 끌어 옮길 수 있는 줄들을 감싸는 틀. rowIds 는 끌 수 있는 줄 id 와 놓을 자리 머리줄·빈 그룹 줄 id(WP-2916)를 화면 순서대로.
 * 놓으면 onMove(activeId, overId, viaKeyboard) 를 부른다 — 자기 자리·자리 밖이면 부르지 않는다.
 * viaKeyboard 는 키보드(Space 집기)로 끈 놓기인지다 — 키보드 정지 지점에서만 다른 규칙을 쓰는 화면이 가른다(WP-2961).
 * onDragStart/onDragEnd 는 끌기 시작과 끝(놓기·취소 모두)을 알린다 — 끄는 동안만 보일 놓을 자리(그룹 없음)를 켜고 끄는 데 쓴다.
 */
export function SortableTable({
  rowIds,
  onMove,
  announcements: texts,
  onDragStart,
  onDragEnd,
  keyboardSkipId,
  children,
}: {
  rowIds: string[];
  onMove: (activeId: string, overId: string, viaKeyboard: boolean) => void;
  announcements?: SortableAnnouncementTexts;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  /** 키보드 방향키가 멈추지 않을 놓을 자리 id 판정(그룹 머리줄, WP-2916). 마우스로는 그대로 놓을 수 있다. 없으면 기본 동작. */
  keyboardSkipId?: (id: string) => boolean;
  children: ReactNode;
}) {
  // 사용 안내는 문구 값(문자열)이라 ref 가 아니라 바로 쓴다 — 렌더 중 ref 읽기를 피한다.
  const instructions = texts?.instructions ?? DEFAULT_INSTRUCTIONS;
  const textsRef = useLatest(texts);
  const rowIdsRef = useLatest(rowIds);
  const onMoveRef = useLatest(onMove);
  const onDragStartRef = useLatest(onDragStart);
  const onDragEndRef = useLatest(onDragEnd);
  const keyboardSkipRef = useLatest(keyboardSkipId);
  // 좌표 계산기는 센서 설정에 들어가므로 한 번만 만든다(판정은 ref 로 최신을 읽는다).
  const coordinateGetter = useCallback<KeyboardCoordinateGetter>(
    (event, args) => createSkippingKeyboardCoordinates((id) => keyboardSkipRef.current?.(id) ?? false)(event, args),
    [keyboardSkipRef],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter }),
  );

  const handleDragEnd = useCallback(
    ({ active, over, activatorEvent }: DragEndEvent) => {
      onDragEndRef.current?.();
      if (!over || over.id === active.id) return;
      onMoveRef.current(String(active.id), String(over.id), isKeyboardDrag(activatorEvent));
    },
    [onMoveRef, onDragEndRef],
  );
  const handleDragStart = useCallback(() => onDragStartRef.current?.(), [onDragStartRef]);
  const handleDragCancel = useCallback(() => onDragEndRef.current?.(), [onDragEndRef]);

  const accessibility = useMemo(() => {
    const nameOf = (id: string | number) => textsRef.current?.nameOf?.(String(id)) ?? '항목';
    const positionOf = (id: string | number) =>
      textsRef.current?.positionOf?.(String(id)) ?? rowIdsRef.current.indexOf(String(id)) + 1;
    // 자리 문구 — positionTextOf 가 있고 비어 있지 않으면 그것, 아니면 「N번째 자리」.
    const placeOf = (id: string | number) => textsRef.current?.positionTextOf?.(String(id)) || `${positionOf(id)}번째 자리`;
    const announcements: Announcements = {
      onDragStart: ({ active }) => `${nameOf(active.id)}을(를) 집었습니다. 지금 ${placeOf(active.id)}입니다.`,
      onDragOver: ({ active, over }) => {
        if (over?.id === active.id) return undefined;
        return over
          ? `${nameOf(active.id)}이(가) ${placeOf(over.id)} 위에 있습니다.`
          : `${nameOf(active.id)}이(가) 놓을 자리 밖에 있습니다.`;
      },
      onDragEnd: ({ active, over }) =>
        over && over.id !== active.id
          ? `${nameOf(active.id)}을(를) 놓았습니다.`
          : `${nameOf(active.id)}을(를) 놓았습니다. 순서는 그대로입니다.`,
      onDragCancel: ({ active }) => `${nameOf(active.id)} 이동을 취소했습니다.`,
    };
    return { announcements, screenReaderInstructions: { draggable: instructions } };
  }, [textsRef, rowIdsRef, instructions]);

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragCancel={handleDragCancel} accessibility={accessibility}>
      <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}
