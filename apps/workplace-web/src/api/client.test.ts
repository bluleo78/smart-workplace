// @vitest-environment jsdom
// api/client 의 테넌트 변경 리로드 대기(reloadPending) 단위 테스트 — WP-341 후속 리뷰 R1.
// 테넌트 변경을 감지해 리로드를 시작한 뒤에는, 무토큰 401·refresh 경로가 다시 /auth/refresh 를 부르거나 토큰을 설치하면 안 된다
// (다른 탭이 공유 localStorage 를 이미 새 테넌트로 바꿔 두면 "변화 없음" 으로 오판해 새 테넌트 토큰으로 이전 화면 요청을 재시도한다).
import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTH_FLAG_KEY } from '@/lib/auth/sessionFlag';
import { gate } from '@/test/loadErrorRetry';

/** 서명 없는 테스트용 JWT — 웹은 tenant 클레임만 판독한다. */
function jwt(payload: Record<string, unknown>): string {
  const b64url = (o: unknown) =>
    btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64url({ alg: 'HS256' })}.${b64url(payload)}.sig`;
}

const ACME = { tenantId: 10, tenantName: 'Acme', tenantSlug: 'acme' };
const GLOBEX = { tenantId: 20, tenantName: 'Globex', tenantSlug: 'globex' };

/** 약속이 짧은 시간 안에 끝나는지 — 리로드 대기 중 요청은 resolve 도 reject 도 하지 않아야 한다(에러 UI 방지). */
async function settleState(p: Promise<unknown>): Promise<'resolved' | 'rejected' | 'pending'> {
  return Promise.race([
    p.then(
      () => 'resolved' as const,
      () => 'rejected' as const,
    ),
    new Promise<'pending'>((r) => setTimeout(() => r('pending'), 30)),
  ]);
}

/** Map 기반 Storage 대역 — 이 Node 런타임에선 jsdom Web Storage 가 노출되지 않는다(Node 내장 localStorage 실험 기능과 충돌). */
function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}

/** 모든 요청에 401 을 돌려주는 어댑터 — 인터셉터의 refresh 경로를 태운다. */
function unauthorizedAdapter(config: InternalAxiosRequestConfig): Promise<AxiosResponse> {
  const response = { status: 401, statusText: 'Unauthorized', data: {}, headers: {}, config } as AxiosResponse;
  return Promise.reject(new AxiosError('401', 'ERR_BAD_REQUEST', config, null, response));
}

const assign = vi.fn();
const originalLocation = window.location;

beforeEach(() => {
  // 모듈 수준 플래그를 테스트마다 새로 — 모듈을 다시 읽는다.
  vi.resetModules();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  assign.mockReset();
  Object.defineProperty(window, 'location', { configurable: true, value: { assign, href: '/', pathname: '/', search: '' } });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
});

describe('api/client — 테넌트 변경 리로드 대기', () => {
  it('refreshAccessTokenOutcome: 변경 감지 후엔 다른 탭이 보관값을 새 테넌트로 바꿔도 refresh·토큰 설치 없이 끝난다', async () => {
    const { refreshAccessTokenOutcome, setAccessToken, getAccessToken } = await import('./client');
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: jwt({ tenant: 20 }) } });
    localStorage.setItem('activeTenant', JSON.stringify(ACME));
    setAccessToken(jwt({ tenant: 10 }));

    expect(await refreshAccessTokenOutcome()).toBe('error');
    expect(assign).toHaveBeenCalledWith('/');
    expect(getAccessToken()).toBeNull();
    // 리로드 후 한 번 보여 줄 안내 표시.
    expect(sessionStorage.getItem('tenantChanged')).not.toBeNull();

    // 다른 탭이 공유 보관값을 Globex 로 기록 — 플래그가 없으면 직전 토큰 null → 보관값 기준 "변화 없음" 으로 설치됐을 상황.
    localStorage.setItem('activeTenant', JSON.stringify(GLOBEX));
    expect(await refreshAccessTokenOutcome()).toBe('error');
    expect(post).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
  });

  it('tenant-less 로 바뀌어도 리로드 안내 표시를 남긴다', async () => {
    const { refreshAccessTokenOutcome, setAccessToken } = await import('./client');
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: jwt({}) } });
    setAccessToken(jwt({ tenant: 10 }));

    expect(await refreshAccessTokenOutcome()).toBe('error');
    expect(sessionStorage.getItem('tenantChanged')).not.toBeNull();
  });

  it('인터셉터: 변경 감지 시 원래 요청은 끝나지 않고(에러 UI 없음), 이후 요청은 나가지도 refresh 하지도 않는다', async () => {
    const { client, setAccessToken, getAccessToken } = await import('./client');
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: jwt({ tenant: 20 }) } });
    const adapter = vi.fn(unauthorizedAdapter);
    client.defaults.adapter = adapter;
    localStorage.setItem('activeTenant', JSON.stringify(ACME));
    setAccessToken(jwt({ tenant: 10 }));

    // 첫 401 → refresh 가 다른 테넌트 토큰 → 재시도 없이 리로드 시작, 원래 요청은 settle 하지 않는다.
    expect(await settleState(client.get('/me/issues'))).toBe('pending');
    expect(post).toHaveBeenCalledTimes(1);
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/');
    expect(getAccessToken()).toBeNull();

    // 다른 탭이 보관값을 Globex 로 바꾼 뒤의 요청 — 보내지도, refresh 하지도, 토큰을 설치하지도, settle 하지도 않는다.
    localStorage.setItem('activeTenant', JSON.stringify(GLOBEX));
    expect(await settleState(client.get('/me/issues'))).toBe('pending');
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
  });

  it('리로드 대기 중 이미 진행 중이던 요청이 401 을 받아도 refresh 하지 않고 끝나지 않는다', async () => {
    const { client, refreshAccessTokenOutcome, setAccessToken } = await import('./client');
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: jwt({ tenant: 20 }) } });
    // 요청이 어댑터에 들어간 뒤(요청 인터셉터 통과 후) 리로드가 시작되는 경합을 흉내 낸다.
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    client.defaults.adapter = async (config) => {
      await gate;
      return unauthorizedAdapter(config);
    };
    localStorage.setItem('activeTenant', JSON.stringify(ACME));
    setAccessToken(jwt({ tenant: 10 }));

    const inFlight = client.get('/me/issues');
    // 다른 경로(SSE)가 먼저 테넌트 변경을 감지해 리로드 시작.
    expect(await refreshAccessTokenOutcome()).toBe('error');
    expect(post).toHaveBeenCalledTimes(1);
    release();

    expect(await settleState(inFlight)).toBe('pending');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('인터셉터: 같은 테넌트로 갱신되면 새 토큰으로 원래 요청을 재시도한다(단일 refresh 경로)', async () => {
    const { client, setAccessToken, getAccessToken } = await import('./client');
    const fresh = jwt({ tenant: 10, n: 2 });
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: fresh } });
    const seen: Array<string | undefined> = [];
    client.defaults.adapter = async (config) => {
      const auth = config.headers.Authorization as string | undefined;
      seen.push(auth);
      if (auth === `Bearer ${fresh}`) {
        return { status: 200, statusText: 'OK', data: { ok: true }, headers: {}, config } as AxiosResponse;
      }
      return unauthorizedAdapter(config);
    };
    setAccessToken(jwt({ tenant: 10 }));

    const res = await client.get('/me/issues');
    expect(res.data).toEqual({ ok: true });
    expect(seen).toHaveLength(2);
    expect(getAccessToken()).toBe(fresh);
    expect(assign).not.toHaveBeenCalled();
  });

  it('인터셉터: refresh 가 거절(401)되면 세션 플래그를 지우고 로그인으로 보낸다', async () => {
    const { client, setAccessToken } = await import('./client');
    vi.spyOn(axios, 'post').mockRejectedValue(
      new AxiosError('401', 'ERR_BAD_REQUEST', undefined, null, { status: 401 } as AxiosResponse),
    );
    client.defaults.adapter = unauthorizedAdapter;
    localStorage.setItem(AUTH_FLAG_KEY, 'true');
    setAccessToken(jwt({ tenant: 10 }));

    expect(await settleState(client.get('/me/issues'))).toBe('rejected');
    expect(localStorage.getItem(AUTH_FLAG_KEY)).toBeNull();
    expect(window.location.href).toBe('/login');
  });

  // WP-859: 배포 중 502·서버 500·네트워크 끊김은 refresh 쿠키가 살아 있을 수 있다 — 세션을 지우거나 로그인으로 보내지 않고 이 요청만 실패한다.
  it.each([
    ['502 응답', new AxiosError('502', 'ERR_BAD_RESPONSE', undefined, null, { status: 502 } as AxiosResponse)],
    ['네트워크 오류(응답 없음)', new AxiosError('Network Error', 'ERR_NETWORK')],
  ])('인터셉터: refresh 가 일시 실패(%s)면 세션을 남기고 요청만 실패한다', async (_label, refreshError) => {
    const { client, setAccessToken } = await import('./client');
    vi.spyOn(axios, 'post').mockRejectedValue(refreshError);
    client.defaults.adapter = unauthorizedAdapter;
    localStorage.setItem(AUTH_FLAG_KEY, 'true');
    setAccessToken(jwt({ tenant: 10 }));

    // 원래 401 이 아니라 refresh 의 오류로 실패한다 — 호출부가 만료(401)로 오판하지 않게.
    const err = await client.get('/me/issues').catch((e: unknown) => e);
    expect(err).toBe(refreshError);
    expect(localStorage.getItem(AUTH_FLAG_KEY)).toBe('true');
    expect(window.location.href).toBe('/');
  });
});

describe('api/client — 끊긴 요청의 401 (WP-3461)', () => {
  const fresh = jwt({ tenant: 10, n: 2 });
  const refreshRejection = new AxiosError('401', 'ERR_BAD_REQUEST', undefined, null, { status: 401 } as AxiosResponse);

  /** 테스트가 시점을 골라 끝내는 refresh. */
  function deferredRefresh() {
    const { promise, release } = gate();
    let rejected = false;
    const post = vi
      .spyOn(axios, 'post')
      .mockReturnValue(promise.then(() => (rejected ? Promise.reject(refreshRejection) : { data: { accessToken: fresh } })));
    return { post, resolve: release, reject: () => ((rejected = true), release()) };
  }

  /** 새 토큰이면 200, 아니면 401 — 신호는 보지 않는다. */
  function tokenAdapter(config: InternalAxiosRequestConfig): Promise<AxiosResponse> {
    if (config.headers.Authorization === `Bearer ${fresh}`) {
      return Promise.resolve({ status: 200, statusText: 'OK', data: { ok: true }, headers: {}, config } as AxiosResponse);
    }
    return unauthorizedAdapter(config);
  }

  /** client 를 새로 읽고 로그인한 상태로 만든다. */
  async function loggedIn() {
    const { client, setAccessToken } = await import('./client');
    const adapter = vi.fn(tokenAdapter);
    client.defaults.adapter = adapter;
    localStorage.setItem(AUTH_FLAG_KEY, 'true');
    setAccessToken(jwt({ tenant: 10 }));
    return { client, adapter };
  }

  /** refresh 를 늦게 끝내므로 시간 제한 없이 결과만 받는다(settleState 는 30ms 제한이라 여기선 못 쓴다). */
  const outcome = (p: Promise<unknown>) =>
    p.then(
      () => 'resolved' as const,
      () => 'rejected' as const,
    );

  /** 어댑터에 도달한 요청의 401 이 인터셉터를 지나 대기열에 설 때까지 흘려보낸다. */
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('이미 끊긴 요청의 401 은 갱신도 로그인 이동도 하지 않는다', async () => {
    const { client } = await loggedIn();
    const post = vi.spyOn(axios, 'post').mockRejectedValue(refreshRejection);
    const controller = new AbortController();

    // 어댑터 결과가 나올 때 이미 끊겨 있으면 axios 가 CanceledError 로 바꾼다. 그 검사 직후·인터셉터 직전에 끊어야
    // 「401 이 끊기와 겹친」 때가 되는데, transformResponse 가 바로 그 자리에서 돈다.
    const request = client.get('/push', {
      signal: controller.signal,
      transformResponse: [
        (data: unknown) => {
          controller.abort();
          return data;
        },
      ],
    });

    expect(await settleState(request)).toBe('rejected');
    expect(post).toHaveBeenCalledTimes(0);
    expect(window.location.href).toBe('/');
    expect(localStorage.getItem(AUTH_FLAG_KEY)).toBe('true');
  });

  it('갱신을 기다리는 중에 끊기고 갱신이 거절되면 로그인으로 보내지 않는다', async () => {
    const { client } = await loggedIn();
    const refresh = deferredRefresh();
    const controller = new AbortController();

    const request = client.get('/push', { signal: controller.signal });
    const state = outcome(request);
    await vi.waitFor(() => expect(refresh.post).toHaveBeenCalledTimes(1));
    controller.abort();
    refresh.reject();

    expect(await state).toBe('rejected');
    expect(window.location.href).toBe('/');
    expect(localStorage.getItem(AUTH_FLAG_KEY)).toBe('true');
  });

  it('갱신을 기다리는 중에 끊기고 갱신이 성공해도 재시도하지 않는다', async () => {
    const { client, adapter } = await loggedIn();
    const refresh = deferredRefresh();
    const controller = new AbortController();

    const request = client.get('/push', { signal: controller.signal });
    const state = outcome(request);
    await vi.waitFor(() => expect(refresh.post).toHaveBeenCalledTimes(1));
    controller.abort();
    refresh.resolve();

    expect(await state).toBe('rejected');
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('대기열에서 끊긴 요청은 재시도하지 않고 다른 요청은 성공한다', async () => {
    const { client, adapter } = await loggedIn();
    const refresh = deferredRefresh();
    const controller = new AbortController();

    const live = client.get('/me/issues');
    await vi.waitFor(() => expect(refresh.post).toHaveBeenCalledTimes(1));
    const queued = client.get('/push', { signal: controller.signal });
    const queuedState = outcome(queued);
    await flush();
    controller.abort();
    refresh.resolve();

    expect((await live).data).toEqual({ ok: true });
    expect(await queuedState).toBe('rejected');
    expect(refresh.post).toHaveBeenCalledTimes(1);
    expect(adapter.mock.calls.filter(([c]) => c.url === '/push')).toHaveLength(1);
  });

  it('시작한 요청이 끊겨도 대기열에 살아 있는 요청이 있으면 거절 시 로그인으로 보낸다', async () => {
    const { client, adapter } = await loggedIn();
    const refresh = deferredRefresh();
    const controller = new AbortController();

    const starter = client.get('/push', { signal: controller.signal });
    const starterState = outcome(starter);
    await vi.waitFor(() => expect(refresh.post).toHaveBeenCalledTimes(1));
    const queuedState = outcome(client.get('/me/issues'));
    await flush();
    expect(adapter).toHaveBeenCalledTimes(2);
    controller.abort();
    refresh.reject();

    expect(await starterState).toBe('rejected');
    expect(await queuedState).toBe('rejected');
    expect(refresh.post).toHaveBeenCalledTimes(1);
    expect(window.location.href).toBe('/login');
    expect(localStorage.getItem(AUTH_FLAG_KEY)).toBeNull();
  });

  it('시작한 요청과 대기 요청이 모두 끊기면 갱신이 거절돼도 로그인으로 보내지 않는다', async () => {
    const { client, adapter } = await loggedIn();
    const refresh = deferredRefresh();
    const controller = new AbortController();

    const starterState = outcome(client.get('/push', { signal: controller.signal }));
    await vi.waitFor(() => expect(refresh.post).toHaveBeenCalledTimes(1));
    const queuedState = outcome(client.get('/push/other', { signal: controller.signal }));
    await flush();
    expect(adapter).toHaveBeenCalledTimes(2);
    controller.abort();
    refresh.reject();

    expect(await starterState).toBe('rejected');
    expect(await queuedState).toBe('rejected');
    expect(window.location.href).toBe('/');
    expect(localStorage.getItem(AUTH_FLAG_KEY)).toBe('true');
  });
});

describe('api/client — 갱신 결과가 다른 사용자 (WP-3461)', () => {
  it('인터셉터: 토큰을 설치하지도 원래 요청을 다시 보내지도 않고 안내 표시 없이 리로드한다', async () => {
    const { client, setAccessToken, getAccessToken } = await import('./client');
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: jwt({ sub: '2', tenant: 20 }) } });
    const adapter = vi.fn(unauthorizedAdapter);
    client.defaults.adapter = adapter;
    localStorage.setItem('activeTenant', JSON.stringify(ACME));
    setAccessToken(jwt({ sub: '1', tenant: 10 }));

    expect(await settleState(client.post('/auth/logout'))).toBe('pending');
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/');
    expect(getAccessToken()).toBeNull();
    // 테넌트까지 달라도 「워크스페이스를 잃었다」는 안내가 아니다.
    expect(sessionStorage.getItem('tenantChanged')).toBeNull();
  });

  it.each([
    { pathname: '/s/abc', search: '?folder=3' },
    { pathname: '/wiki/share/wsh_abc', search: '' },
    { pathname: '/wiki/share/wsh_abc/pages/12', search: '?q=1' },
  ])('공유 링크 화면($pathname)이면 보던 주소를 다시 연다', async ({ pathname, search }) => {
    const { refreshAccessTokenOutcome, setAccessToken } = await import('./client');
    Object.assign(window.location, { pathname, search });
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: jwt({ sub: '2', tenant: 10 }) } });
    setAccessToken(jwt({ sub: '1', tenant: 10 }));
    expect(await refreshAccessTokenOutcome()).toBe('error');
    expect(assign).toHaveBeenCalledWith(pathname + search);
  });

  it('떠나기를 취소해 화면이 남아 있으면 까닭을 안내한다', async () => {
    const { toast } = await import('sonner');
    const error = vi.spyOn(toast, 'error').mockReturnValue(1);
    const { refreshAccessTokenOutcome, setAccessToken } = await import('./client');
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: jwt({ sub: '2', tenant: 10 }) } });
    setAccessToken(jwt({ sub: '1', tenant: 10 }));
    vi.useFakeTimers();
    try {
      await refreshAccessTokenOutcome();
      expect(error).not.toHaveBeenCalled();
      vi.advanceTimersByTime(3000);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('다른 계정으로 로그인'), { duration: Infinity });
    } finally {
      vi.useRealTimers();
    }
  });

  it('갱신이 일시 실패해 토큰이 비었어도 다음 갱신이 다른 사용자면 리로드한다', async () => {
    const { refreshAccessTokenOutcome, setAccessToken, getAccessToken } = await import('./client');
    const post = vi.spyOn(axios, 'post').mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'));
    localStorage.setItem('activeTenant', JSON.stringify(ACME));
    setAccessToken(jwt({ sub: '1', tenant: 10 }));
    expect(await refreshAccessTokenOutcome()).toBe('error');
    expect(assign).not.toHaveBeenCalled();

    post.mockResolvedValueOnce({ data: { accessToken: jwt({ sub: '2', tenant: 10 }) } });
    expect(await refreshAccessTokenOutcome()).toBe('error');
    expect(assign).toHaveBeenCalledWith('/');
    expect(getAccessToken()).toBeNull();
  });

  it('같은 사용자면 새 토큰을 설치한다', async () => {
    const { refreshAccessTokenOutcome, setAccessToken, getAccessToken } = await import('./client');
    const next = jwt({ sub: '1', tenant: 10, iat: 2 });
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: next } });
    setAccessToken(jwt({ sub: '1', tenant: 10 }));
    expect(await refreshAccessTokenOutcome()).toBe('ok');
    expect(assign).not.toHaveBeenCalled();
    expect(getAccessToken()).toBe(next);
  });
});
