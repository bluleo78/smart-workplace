// 공용 정렬 표 틀(WP-2915) — DndContext(센서·충돌 감지·한국어 낭독)와 SortableContext 를 한 곳에 묶는다.
// 표(Table)와 줄(useSortableItem)은 호출 측이 children 으로 그린다. 순서 계산은 order.ts.
// 센서: 포인터는 8px 움직여야 끌기 시작(클릭과 구분), 키보드는 Space 집기 → 방향키 → Space 놓기.
// 재렌더 회귀(WP-1693) — 낭독 문구는 끌기 중에 만들어지므로 props 를 ref 로 읽어, 목록이 바뀔 때마다 DndContext 설정이 새로 만들어지지 않게 한다.

import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { type ReactNode, useCallback, useMemo } from 'react';

import { useLatest } from '@/hooks/useLatest';

/** 낭독 문구 생성 함수 모음 — name 은 줄 이름, position 은 1부터 센 자리. 없으면 기본 문구. */
export interface SortableAnnouncementTexts {
  /** 줄 이름(id → 이름). 기본 「항목」. */
  nameOf?: (id: string) => string;
  /** 줄 자리(id → 1 시작 번호, 모르면 0). 기본은 rowIds 순서. */
  positionOf?: (id: string) => number;
  /** 스크린리더 사용 안내(집기·놓기 키). */
  instructions?: string;
}

const DEFAULT_INSTRUCTIONS = 'Space 키로 항목을 집고, 위아래 방향키로 자리를 고른 뒤 Space 키로 놓으세요. Esc 키를 누르면 취소됩니다.';

/**
 * 끌어 옮길 수 있는 줄들을 감싸는 틀. rowIds 는 끌 수 있는 줄 id(머리줄 제외)를 화면 순서대로.
 * 놓으면 onMove(activeId, overId) 를 부른다 — 자기 자리·자리 밖이면 부르지 않는다.
 */
export function SortableTable({
  rowIds,
  onMove,
  announcements: texts,
  children,
}: {
  rowIds: string[];
  onMove: (activeId: string, overId: string) => void;
  announcements?: SortableAnnouncementTexts;
  children: ReactNode;
}) {
  // 사용 안내는 문구 값(문자열)이라 ref 가 아니라 바로 쓴다 — 렌더 중 ref 읽기를 피한다.
  const instructions = texts?.instructions ?? DEFAULT_INSTRUCTIONS;
  const textsRef = useLatest(texts);
  const rowIdsRef = useLatest(rowIds);
  const onMoveRef = useLatest(onMove);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      if (!over || over.id === active.id) return;
      onMoveRef.current(String(active.id), String(over.id));
    },
    [onMoveRef],
  );

  const accessibility = useMemo(() => {
    const nameOf = (id: string | number) => textsRef.current?.nameOf?.(String(id)) ?? '항목';
    const positionOf = (id: string | number) =>
      textsRef.current?.positionOf?.(String(id)) ?? rowIdsRef.current.indexOf(String(id)) + 1;
    const announcements: Announcements = {
      onDragStart: ({ active }) => `${nameOf(active.id)}을(를) 집었습니다. 지금 ${positionOf(active.id)}번째 자리입니다.`,
      onDragOver: ({ active, over }) => {
        if (over?.id === active.id) return undefined;
        return over
          ? `${nameOf(active.id)}이(가) ${positionOf(over.id)}번째 자리 위에 있습니다.`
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
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd} accessibility={accessibility}>
      <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}
