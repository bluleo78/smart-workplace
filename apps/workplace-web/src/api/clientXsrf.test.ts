// @vitest-environment jsdom
// api/client 가 XSRF 쿠키를 비동기로 읽지 않는지 — WP-3247.
// axios 1.21 xhr 어댑터는 withXSRFToken 이 null 이면 window.cookieStore.get 으로 쿠키를 읽은 뒤 send 해서 요청이 한 작업 늦게 나간다.
// 그러면 첫 진입 users/me 가 setTimeout(0) 으로 미룬 청크 미리 받기보다 뒤로 밀려 WP-2087 순서가 깨진다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { memoryStorage } from '@/test/memoryStorage';

describe('api/client — XSRF 쿠키 읽기 끄기', () => {
  let order: string[];
  let headers: string[];
  const cookieGet = vi.fn(() => new Promise((r) => setTimeout(() => r(null), 20)));

  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('sessionStorage', memoryStorage());
    order = [];
    headers = [];
    cookieGet.mockClear();
    Object.defineProperty(window, 'cookieStore', { configurable: true, value: { get: cookieGet } });
    // 요청은 실제로 나가지 않게 send 를 빈 구현으로 두고, open·send·헤더 설정을 기록한다.
    let url = '';
    const origOpen = XMLHttpRequest.prototype.open;
    vi.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation(function (this: XMLHttpRequest, ...args: unknown[]) {
      url = String(args[1]);
      return (origOpen as (...a: unknown[]) => void).apply(this, args);
    });
    const origSet = XMLHttpRequest.prototype.setRequestHeader;
    vi.spyOn(XMLHttpRequest.prototype, 'setRequestHeader').mockImplementation(function (this: XMLHttpRequest, k: string, v: string) {
      headers.push(k);
      return origSet.call(this, k, v);
    });
    vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {
      order.push('send ' + url);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, 'cookieStore');
    document.cookie = 'XSRF-TOKEN=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  it('client 요청은 XSRF 쿠키를 읽지 않고 같은 작업에서 보낸다', async () => {
    const { client } = await import('./client');
    setTimeout(() => order.push('timer'), 0);
    client.get('/users/me').catch(() => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['send /api/v1/users/me', 'timer']);
    expect(cookieGet).not.toHaveBeenCalled();
  });

  // cookieStore 가 없는 브라우저(동기 경로)에서는 axios 가 document.cookie 의 XSRF-TOKEN 을 헤더로 실어 보낸다 — 옵션을 끄면 보내지 않는다.
  it('cookieStore 가 없는 브라우저에서 XSRF-TOKEN 쿠키가 있어도 X-XSRF-TOKEN 헤더를 보내지 않는다', async () => {
    Reflect.deleteProperty(window, 'cookieStore');
    document.cookie = 'XSRF-TOKEN=abc';
    const { client } = await import('./client');
    client.get('/users/me').catch(() => {});
    await new Promise((r) => setTimeout(r, 30));
    expect(order).toContain('send /api/v1/users/me');
    expect(headers).not.toContain('X-XSRF-TOKEN');
  });

  it('refresh 도 같은 작업에서 보낸다', async () => {
    const { refreshAccessTokenOutcome } = await import('./client');
    setTimeout(() => order.push('timer'), 0);
    void refreshAccessTokenOutcome();
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['send /api/v1/auth/refresh', 'timer']);
    expect(cookieGet).not.toHaveBeenCalled();
  });

  it('client 기본값은 withXSRFToken false', async () => {
    const { client } = await import('./client');
    expect(client.defaults.withXSRFToken).toBe(false);
  });
});
