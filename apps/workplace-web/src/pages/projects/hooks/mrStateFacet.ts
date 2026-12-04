// 이슈 필터 바의 「MR 상태」 facet(WP-2342) — 이슈 목록과 타임라인 필터가 같은 선택지(열림·머지됨·닫힘 + 「MR 없음」)를 쓰게 한 곳에 둔다.

import type { FacetDef } from '@/components/filter';

import { MR_FILTER_OPTIONS } from '../../../lib/mrState';

/** MR 상태 facet — 이슈의 대표 MR 상태 기준 OR. 선택지는 고정이라 인자가 없다. */
export function buildMrStateFacet(): FacetDef {
  return { key: 'mrState', label: 'MR 상태', options: [...MR_FILTER_OPTIONS] };
}
