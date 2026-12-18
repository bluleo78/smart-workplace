// 라벨 칩 — 색상 도트 + 이름. small variant 는 보드 카드/리스트 셀용.
// outline variant 는 배경 없이 테두리+도트만 — 이슈 목록 행처럼 소속 칩(채움)보다 약하게 보여야 하는 곳용(WP-505).

import { LABEL_COLORS } from '../../lib/labelColors';
import type { LabelSummary } from '../../types/label';

export function LabelChip({
  label,
  size = 'md',
  variant = 'filled',
  maxNameWidth,
}: {
  label: LabelSummary;
  size?: 'sm' | 'md';
  variant?: 'filled' | 'outline';
  /** 이름 말줄임 상한(예: '8rem') — 줄 폭을 잡아야 하는 곳(보드 카드 등)에서만 지정. 지정 안 하면 깨지지 않고 줄 폭 전체. */
  maxNameWidth?: string;
}) {
  const c = LABEL_COLORS[label.colorToken];
  const padding = size === 'sm' ? 'px-1.5 py-0 text-xs' : 'px-2 py-0.5 text-xs';
  const outline = variant === 'outline';
  const tone = outline
    ? 'rounded-full border border-border font-normal text-muted-foreground'
    : `rounded ${c.bg} ${c.text}`;
  const nameClass = outline ? 'min-w-0 max-w-[6rem] truncate' : 'min-w-6 truncate';
  const nameStyle = maxNameWidth && !outline ? { maxWidth: maxNameWidth } : undefined;
  return (
    <span
      className={`inline-flex max-w-full shrink items-center gap-1 whitespace-nowrap ${padding} ${tone}`}
      title={label.name}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${c.dot}`} />
      <span className={nameClass} style={nameStyle}>{label.name}</span>
    </span>
  );
}
