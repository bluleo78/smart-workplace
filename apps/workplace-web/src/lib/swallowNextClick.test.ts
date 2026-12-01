// @vitest-environment jsdom
// 바깥 클릭 삼키기(WP-2072) — modal 아닌 메뉴를 바깥 클릭으로 닫을 때 그 클릭이 아래 요소로 가지 않게.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { swallowNextClick } from './swallowNextClick';

/** 포인터 누름이 만든 click — 누름의 click 은 detail 이 1 이상이다(element.click() 은 0). */
function pointerClick(): MouseEvent {
  return new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
}

/** 마우스 pointerup — jsdom 에 PointerEvent 가 없어 pointerType·button 을 붙인 Event 로 만든다. */
function mouseUp(button: number): Event {
  const up = new Event('pointerup', { bubbles: true });
  Object.defineProperties(up, { pointerType: { value: 'mouse' }, button: { value: button } });
  return up;
}

describe('swallowNextClick', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('이어지는 click 한 번만 막고 그다음 click 은 그대로 간다', () => {
    const btn = document.createElement('button');
    const onClick = vi.fn();
    btn.addEventListener('click', onClick);
    document.body.append(btn);

    swallowNextClick();
    btn.dispatchEvent(pointerClick());
    expect(onClick).not.toHaveBeenCalled();
    btn.dispatchEvent(pointerClick());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('click 없이 다음 pointerdown 이 오면 풀려 그 뒤 click 을 막지 않는다', () => {
    const btn = document.createElement('button');
    const onClick = vi.fn();
    btn.addEventListener('click', onClick);
    document.body.append(btn);

    swallowNextClick();
    btn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    btn.dispatchEvent(pointerClick());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('pointerup 뒤 click 이 오지 않으면 풀려, 나중의 키보드 click 을 막지 않는다', () => {
    vi.useFakeTimers();
    try {
      const btn = document.createElement('button');
      const onClick = vi.fn();
      btn.addEventListener('click', onClick);
      document.body.append(btn);

      swallowNextClick();
      document.body.dispatchEvent(new Event('pointerup', { bubbles: true }));
      vi.runAllTimers();
      btn.dispatchEvent(pointerClick());
      expect(onClick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // 스크롤 등으로 브라우저가 누름을 취소하면 click 이 오지 않는다 — 그 뒤 프로그램 click 을 삼키지 않아야 한다(리뷰 지적).
  it('pointercancel 로 끝난 누름이면 풀려, 그 뒤 click 을 막지 않는다', () => {
    const btn = document.createElement('button');
    const onClick = vi.fn();
    btn.addEventListener('click', onClick);
    document.body.append(btn);

    swallowNextClick();
    document.body.dispatchEvent(new Event('pointercancel', { bubbles: true }));
    btn.dispatchEvent(pointerClick());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('터치 pointerup 뒤 늦게 오는 탭 click 도 삼키고, 기다림이 지나면 풀린다', () => {
    vi.useFakeTimers();
    try {
      const btn = document.createElement('button');
      const onClick = vi.fn();
      btn.addEventListener('click', onClick);
      document.body.append(btn);

      swallowNextClick();
      const up = new Event('pointerup', { bubbles: true }) as Event & { pointerType: string };
      Object.defineProperty(up, 'pointerType', { value: 'touch' });
      document.body.dispatchEvent(up);
      vi.advanceTimersByTime(50);
      btn.dispatchEvent(pointerClick());
      expect(onClick).not.toHaveBeenCalled();

      swallowNextClick();
      document.body.dispatchEvent(up);
      vi.advanceTimersByTime(600);
      btn.dispatchEvent(pointerClick());
      expect(onClick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // 스크롤바를 누르면 pointerup·click·pointercancel 이 오지 않는다 — 삼키기가 남아 나중의 element.click() 을 삼켰다(리뷰 후속).
  it('누름이 만들지 않은 click(element.click()·키보드)은 삼키지 않고, 그 뒤로는 풀린다', () => {
    const btn = document.createElement('button');
    const onClick = vi.fn();
    btn.addEventListener('click', onClick);
    document.body.append(btn);

    swallowNextClick();
    btn.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    btn.dispatchEvent(pointerClick());
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('1초 넘게 쥐었다 뗀 클릭도 삼킨다(시간으로 풀지 않는다)', () => {
    vi.useFakeTimers();
    try {
      const btn = document.createElement('button');
      const onClick = vi.fn();
      btn.addEventListener('click', onClick);
      document.body.append(btn);

      swallowNextClick();
      vi.advanceTimersByTime(1500);
      btn.dispatchEvent(pointerClick());
      expect(onClick).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('창이 포커스를 잃으면 풀린다', () => {
    const btn = document.createElement('button');
    const onClick = vi.fn();
    btn.addEventListener('click', onClick);
    document.body.append(btn);

    swallowNextClick();
    window.dispatchEvent(new Event('blur'));
    btn.dispatchEvent(pointerClick());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('keydown 이 오면 풀린다', () => {
    const btn = document.createElement('button');
    const onClick = vi.fn();
    btn.addEventListener('click', onClick);
    document.body.append(btn);

    swallowNextClick();
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    btn.dispatchEvent(pointerClick());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('막은 click 은 기본 동작(체크박스 토글)도 하지 않는다', () => {
    const box = document.createElement('input');
    box.type = 'checkbox';
    document.body.append(box);

    swallowNextClick();
    box.dispatchEvent(pointerClick());
    expect(box.checked).toBe(false);
  });

  // 메뉴를 연 채 바깥을 우클릭·가운데 클릭하면 이어지는 contextmenu·auxclick 이 행의 우클릭 메뉴·새 탭 열기를 일으켰다(리뷰 지적 2회차).
  it('이어지는 contextmenu 도 막는다(기본 동작 포함) — 다음 누름 뒤의 것은 그대로 간다', () => {
    const row = document.createElement('div');
    const onMenu = vi.fn();
    row.addEventListener('contextmenu', onMenu);
    document.body.append(row);

    swallowNextClick();
    const first = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    row.dispatchEvent(first);
    expect(onMenu).not.toHaveBeenCalled();
    expect(first.defaultPrevented).toBe(true);
    row.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(onMenu).toHaveBeenCalledTimes(1);
  });

  it('이어지는 auxclick(가운데 클릭)도 막는다 — 링크를 새 탭으로 열지 않게', () => {
    const link = document.createElement('a');
    link.href = '#x';
    const onAux = vi.fn();
    link.addEventListener('auxclick', onAux);
    document.body.append(link);

    swallowNextClick();
    const first = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
    link.dispatchEvent(first);
    expect(onAux).not.toHaveBeenCalled();
    expect(first.defaultPrevented).toBe(true);
    link.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    link.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    expect(onAux).toHaveBeenCalledTimes(1);
  });

  // 윈도 크롬의 우클릭은 뗀 뒤 auxclick → contextmenu 순으로 따로 온다 — 바로 풀거나 auxclick 에서 풀면 contextmenu 가 행 메뉴를 연다(자체 리뷰).
  it('한 우클릭이 만든 auxclick 과 contextmenu 를 모두 막고, 기다림이 지나면 풀린다', () => {
    vi.useFakeTimers();
    try {
      const row = document.createElement('div');
      const onMenu = vi.fn();
      const onAux = vi.fn();
      row.addEventListener('contextmenu', onMenu);
      row.addEventListener('auxclick', onAux);
      document.body.append(row);

      swallowNextClick();
      row.dispatchEvent(mouseUp(2));
      row.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 2 }));
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      expect(onAux).not.toHaveBeenCalled();
      expect(onMenu).not.toHaveBeenCalled();

      vi.advanceTimersByTime(600);
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      expect(onMenu).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // 윈도는 쥔 Ctrl 의 keydown 을 반복해 보낸다 — 그 반복·수정 키에 풀리면 Ctrl+클릭이 아래 행까지 간다(자체 리뷰).
  it('수정 키·자동 반복 keydown 으로는 풀리지 않는다', () => {
    const btn = document.createElement('button');
    const onClick = vi.fn();
    btn.addEventListener('click', onClick);
    document.body.append(btn);

    swallowNextClick();
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', bubbles: true }));
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', repeat: true, bubbles: true }));
    btn.dispatchEvent(pointerClick());
    expect(onClick).not.toHaveBeenCalled();
  });
});
