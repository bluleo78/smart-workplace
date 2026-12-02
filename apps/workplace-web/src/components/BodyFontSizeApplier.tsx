// WP-2269 본문 글자 크기를 <html> CSS 변수로 둔다 — 화면에 한 번만 마운트한다(App).
// 변수: --body-font-size(px) · --body-font-scale(크기/14). 본문 영역은 index.css 의 .body-text / .body-text-scaled 로 읽는다.
import { useEffect } from 'react';

import { useDisplayPreferences } from '../hooks/queries/useDisplayPreferences';
import { bodyFontPx, bodyFontScale } from '../lib/bodyFontSize';

export function BodyFontSizeApplier() {
  const { data } = useDisplayPreferences();
  const size = data?.bodyFontSize;

  useEffect(() => {
    // 값이 아직 없거나(로딩·로그아웃) 비로그인이면 변수를 두지 않는다 — CSS 폴백(14px)이 기본이다.
    if (!size) return;
    const style = document.documentElement.style;
    style.setProperty('--body-font-size', `${bodyFontPx(size)}px`);
    style.setProperty('--body-font-scale', String(bodyFontScale(size)));
    // 값이 바뀌거나 unmount·로그아웃(캐시 키 변경으로 size 가 사라짐) 때 지운다.
    return () => {
      style.removeProperty('--body-font-size');
      style.removeProperty('--body-font-scale');
    };
  }, [size]);

  return null;
}
