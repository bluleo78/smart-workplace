import dns, { lookup as callbackLookup } from 'node:dns';
import { lookup as namedLookup } from 'node:dns/promises';
import { describe, expect, it } from 'vitest';
import { isLocalName } from './noRealDns.js';

describe('noRealDns — 테스트에서 바깥 이름을 실제로 조회하지 않는다', () => {
  it('promises.lookup 은 바깥 이름을 바로 ENOTFOUND 로 끝낸다', async () => {
    await expect(dns.promises.lookup('api.example.com', { all: true })).rejects.toMatchObject({
      code: 'ENOTFOUND',
      hostname: 'api.example.com',
      message: expect.stringContaining('noRealDns'),
    });
  });

  it.each([
    ['옵션 있음', [{ all: true }]],
    ['옵션 생략', []],
  ])('콜백 lookup 도 막고 콜백은 나중에 부른다: %s', async (_n, opts) => {
    let sync = true;
    let calls = 0;
    let calledSync: boolean | undefined;
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      (dns.lookup as (...a: unknown[]) => void)(
        'api.example.com',
        ...opts,
        (e: NodeJS.ErrnoException | null) => {
          calls += 1;
          calledSync = sync; // 콜백 안에서 단언하면 실패가 시간 초과로 보인다 — 값만 담고 밖에서 본다.
          resolve(e);
        },
      );
      sync = false;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toBe(1);
    expect(calledSync).toBe(false);
    expect(err).toMatchObject({ code: 'ENOTFOUND', hostname: 'api.example.com' });
  });

  // 운영 코드가 객체가 아니라 이름으로 가져와도 막혀야 한다.
  it('이름 있는 import(node:dns/promises 의 lookup)도 막는다', async () => {
    await expect(namedLookup('api.example.com')).rejects.toMatchObject({
      code: 'ENOTFOUND',
      message: expect.stringContaining('noRealDns'),
    });
  });

  it('이름 있는 import(node:dns 의 lookup)도 막는다', async () => {
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      callbackLookup('api.example.com', (e) => resolve(e));
    });
    expect(err).toMatchObject({ code: 'ENOTFOUND', message: expect.stringContaining('noRealDns') });
  });

  it('localhost·IP 리터럴은 그대로 풀린다', async () => {
    expect((await dns.promises.lookup('localhost', { all: true })).length).toBeGreaterThan(0);
    expect(await dns.promises.lookup('127.0.0.1')).toEqual({ address: '127.0.0.1', family: 4 });
    expect(await dns.promises.lookup('::1')).toEqual({ address: '::1', family: 6 });
  });

  it('로컬 이름 판정', () => {
    for (const h of ['localhost', 'LOCALHOST', 'localhost.', '127.0.0.1', '::1', '8.8.8.8'])
      expect(isLocalName(h), h).toBe(true);
    for (const h of ['api.example.com', 'localhost.example.com', '8.8.8.8.', ''])
      expect(isLocalName(h), h).toBe(false);
  });
});
