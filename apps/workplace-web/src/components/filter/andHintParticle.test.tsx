// src/components/filter/andHintParticle.test.tsx
// WP-2676 — AND 결합 facet 안내 문구의 목적격 조사가 facet 이름 받침에 맞는다(이전엔 「을(를)」 고정).
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { FacetValueList } from './FacetValueList';
import type { FacetDef } from './types';

const facetOf = (label: string): FacetDef => ({ key: 'x', label, combineMode: 'and', options: [] });

describe('AND 안내 문구 조사(WP-2676)', () => {
  it.each([
    ['라벨', '라벨을'],
    ['담당자', '담당자를'],
  ])('FacetValueList — %s → %s', (label, expected) => {
    render(<FacetValueList facet={facetOf(label)} selected={[]} onToggle={() => {}} />);
    expect(screen.getByTestId('facet-value-x-and-hint')).toHaveTextContent(`선택한 ${expected} 모두 가진 이슈만 표시됩니다`);
  });
});
