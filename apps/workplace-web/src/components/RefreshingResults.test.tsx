// RefreshingResults 초점 복귀(WP-3149) — 새로 고침 중 inert 로 body 에 떨어진 초점을 끝난 뒤 되돌린다.
// jsdom 은 inert 로 초점을 옮기지 않으므로, refreshing=true 로 바꾼 뒤 blur() 로 body 이동을 흉내 낸다.
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { RefreshingResults } from './RefreshingResults';

// 상자 밖 단추와 함께 그린다 — 밖으로 초점을 옮기는 경우를 보려고.
const ui = (refreshing: boolean, children: React.ReactNode) => (
  <>
    <button>밖</button>
    <RefreshingResults refreshing={refreshing}>{children}</RefreshingResults>
  </>
);

// jsdom 은 inert 로 초점을 옮기지 않으므로 지금 초점을 직접 떼어 body 로 보낸다.
const blurActive = () => (document.activeElement as HTMLElement).blur();

function setup(children: React.ReactNode = <button>마감</button>) {
  const view = render(ui(false, children));
  const rerender = (refreshing: boolean, next: React.ReactNode = children) => view.rerender(ui(refreshing, next));
  return { ...view, rerender };
}

describe('RefreshingResults 초점 복귀', () => {
  it('새로 고침이 끝나면 눌렀던 단추로 초점이 돌아온다', () => {
    const { getByText, rerender } = setup();
    const target = getByText('마감');
    target.focus();
    rerender(true);
    blurActive();
    expect(document.activeElement).toBe(document.body);
    rerender(false);
    expect(document.activeElement).toBe(target);
  });

  it('새로 고침 중 밖으로 초점을 옮겼으면 되돌리지 않는다', () => {
    const { getByText, rerender } = setup();
    getByText('마감').focus();
    rerender(true);
    getByText('밖').focus();
    rerender(false);
    expect(document.activeElement).toBe(getByText('밖'));
  });

  it('기억한 요소가 사라졌으면 초점을 옮기지 않는다', () => {
    const { getByText, rerender } = setup();
    getByText('마감').focus();
    rerender(true);
    blurActive();
    // 같은 태그면 React 가 DOM 을 재사용하므로 key 로 새 요소를 만든다.
    rerender(false, <button key="other">다른</button>);
    expect(document.activeElement).toBe(document.body);
  });

  it('상자 밖으로 나간 뒤에는 기억을 비워 body 로 떨어져도 되돌리지 않는다', () => {
    const { getByText, rerender } = setup();
    getByText('마감').focus();
    // relatedTarget 이 상자 밖인 blur — onBlurCapture 가 기억을 비운다.
    getByText('밖').focus();
    rerender(true);
    blurActive();
    expect(document.activeElement).toBe(document.body);
    rerender(false);
    expect(document.activeElement).toBe(document.body);
  });

  it('새로 고침 전에 빈 곳을 눌러 초점을 잃었으면 끝난 뒤에도 되돌리지 않는다', () => {
    const { getByText, rerender } = setup();
    getByText('마감').focus();
    // relatedTarget 이 없는 blur(빈 곳 클릭) — 아직 inert 가 아니므로 기억을 비운다.
    blurActive();
    rerender(true);
    rerender(false);
    expect(document.activeElement).toBe(document.body);
  });

  it('새로 고침이 없으면 초점을 건드리지 않는다', () => {
    const { getByText, rerender } = setup();
    getByText('마감').focus();
    blurActive();
    rerender(false);
    expect(document.activeElement).toBe(document.body);
  });
});
