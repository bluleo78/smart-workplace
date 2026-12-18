// KubeCluster — 설치한 @kubernetes/client-node 가 실제로 보내는 요청(경로·쿼리·Content-Type)을 가짜 API 서버로 확인한다.
// server-side apply 가 merge patch 로 나가거나 네임스페이스·라벨 셀렉터가 빠지면 운영에서만 깨지므로 선으로 본다.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { KubeConfig } from '@kubernetes/client-node';
import { ClusterError, isAbortCause, KubeCluster } from './cluster.js';
import { buildAgentSecret } from './manifest.js';

interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  contentType: string | undefined;
  body: string;
}

const seen: Seen[] = [];
/** 요청 경로가 이 조각을 포함하면 응답하지 않고 그냥 둔다 — 응답 없는 k8s API 서버를 흉내(WP-2368). */
const hangOn = new Set<string>();
/** 요청 경로가 이 조각을 포함하면 응답 없이 소켓을 끊는다 — 서버가 연결을 끊어 나는 비-ApiException 오류를 흉내(WP-2368 후속). */
const destroyOn = new Set<string>();
/** 소켓을 끊은 직후 서버가 부르는 훅 — 시험이 같은 때에 signal 을 끊게 한다. */
let afterDestroy: (() => void) | undefined;
/** 요청 경로가 이 조각을 포함하면 정해 둔 상태·본문(문자열 그대로)으로 답한다 — Status 본문을 실은 500 같은 응답을 흉내(WP-2368 후속). */
const replyOn = new Map<string, { status: number; body: string }>();
let server: Server;
let cluster: KubeCluster;

/** discovery(GET /api/v1) — KubernetesObjectApi 가 kind → 복수형 경로를 찾을 때 부른다. */
const CORE_RESOURCES = {
  kind: 'APIResourceList',
  apiVersion: 'v1',
  groupVersion: 'v1',
  resources: [
    { name: 'pods', singularName: 'pod', namespaced: true, kind: 'Pod', verbs: ['get', 'list', 'patch', 'delete'] },
    { name: 'secrets', singularName: 'secret', namespaced: true, kind: 'Secret', verbs: ['get', 'list', 'patch', 'delete'] },
    {
      name: 'persistentvolumeclaims',
      singularName: 'persistentvolumeclaim',
      namespaced: true,
      kind: 'PersistentVolumeClaim',
      verbs: ['get', 'list', 'patch', 'delete'],
    },
    { name: 'configmaps', singularName: 'configmap', namespaced: true, kind: 'ConfigMap', verbs: ['get', 'list', 'patch', 'delete'] },
  ],
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const body = await readBody(req);
    seen.push({ method: req.method ?? '', path: url.pathname, query: url.searchParams, contentType: req.headers['content-type'], body });
    const json = (status: number, obj: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (url.pathname === '/api/v1') return json(200, CORE_RESOURCES);
    // 응답하지 않는 서버 — 요청은 seen 에 남겼으니 시험이 「요청이 갔다」를 본 뒤 끊는다
    if ([...hangOn].some((h) => url.pathname.includes(h))) return;
    if ([...destroyOn].some((h) => url.pathname.includes(h))) {
      req.socket.destroy();
      afterDestroy?.();
      return;
    }
    const forced = [...replyOn].find(([h]) => url.pathname.includes(h));
    if (forced) {
      res.writeHead(forced[1].status, { 'Content-Type': 'application/json' });
      res.end(forced[1].body);
      return;
    }
    if (url.pathname.startsWith('/apis/metrics.k8s.io/')) {
      return json(200, {
        kind: 'PodMetricsList',
        apiVersion: 'metrics.k8s.io/v1beta1',
        metadata: {},
        items: [
          {
            metadata: { name: 'agent-42', namespace: 'agents' },
            timestamp: '',
            window: '',
            containers: [
              { name: 'agent', usage: { cpu: '1000m', memory: '1Gi' } },
              { name: 'dind', usage: { cpu: '200000000n', memory: '1024Ki' } },
            ],
          },
        ],
      });
    }
    if (req.method === 'GET' && /\/namespaces\/agents\/[a-z]+$/.test(url.pathname)) {
      return json(200, { kind: 'List', apiVersion: 'v1', metadata: {}, items: [] });
    }
    if (req.method === 'GET' && url.pathname.endsWith('/missing')) {
      return json(404, { kind: 'Status', apiVersion: 'v1', status: 'Failure', code: 404, reason: 'NotFound' });
    }
    if (req.method === 'DELETE' && url.pathname.endsWith('/gone')) {
      return json(404, { kind: 'Status', apiVersion: 'v1', status: 'Failure', code: 404, reason: 'NotFound' });
    }
    if (req.method === 'PATCH' && url.pathname.endsWith('/agent-99')) {
      // 쿼터 거절 — 서버 메시지는 여러 줄일 수 있고 보낸 값이 섞일 수 있다
      return json(403, {
        kind: 'Status',
        apiVersion: 'v1',
        status: 'Failure',
        code: 403,
        reason: 'Forbidden',
        message: 'pods "agent-99" is forbidden: exceeded quota: agent-runner, requested: requests.cpu=4\nsecond line',
      });
    }
    if (req.method === 'PATCH') {
      return json(200, JSON.parse(body));
    }
    if (req.method === 'DELETE') return json(200, { kind: 'Status', apiVersion: 'v1', status: 'Success' });
    return json(200, { kind: 'Secret', apiVersion: 'v1', metadata: { name: 'x' } });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;

  const kc = new KubeConfig();
  kc.loadFromOptions({
    clusters: [{ name: 'c', server: `http://127.0.0.1:${port}`, skipTLSVerify: true }],
    users: [{ name: 'u', token: 'sa-token' }],
    // kubeconfig 기본 네임스페이스는 일부러 다르게 — runner 가 늘 자기 네임스페이스를 넣는지 본다
    contexts: [{ name: 'ctx', cluster: 'c', user: 'u', namespace: 'default' }],
    currentContext: 'ctx',
  });
  cluster = new KubeCluster(kc, 'agents');
});

afterAll(() => {
  // 응답하지 않고 둔 연결이 남아 있으면 close 가 끝나지 않는다
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  seen.length = 0;
  hangOn.clear();
  destroyOn.clear();
  replyOn.clear();
  afterDestroy = undefined;
});

// 끊김 판정 — signal 이 끊겼더라도 그 사유로 난 오류만 「끊김」이다(WP-2368 후속)
describe('isAbortCause', () => {
  const reason = new Error('버렸습니다');
  const aborted = () => {
    const c = new AbortController();
    c.abort(reason);
    return c.signal;
  };

  it('treatsReasonItselfAsAbortCause', () => {
    expect(isAbortCause(reason, aborted())).toBe(true);
  });

  it('treatsAbortErrorAsAbortCause', () => {
    const e = new Error('The operation was aborted');
    e.name = 'AbortError';
    expect(isAbortCause(e, aborted())).toBe(true);
  });

  it('treatsErrorCausedByReasonOrAbortErrorAsAbortCause', () => {
    const abortError = new Error('aborted');
    abortError.name = 'AbortError';
    expect(isAbortCause(new Error('fetch failed', { cause: reason }), aborted())).toBe(true);
    expect(isAbortCause(new Error('fetch failed', { cause: abortError }), aborted())).toBe(true);
  });

  it('rejectsUnrelatedErrorEvenWhenSignalIsAborted', () => {
    expect(isAbortCause(new Error('ECONNRESET'), aborted())).toBe(false);
    expect(isAbortCause(new Error('fetch failed', { cause: new Error('ECONNRESET') }), aborted())).toBe(false);
  });

  it('isFalseWhenSignalIsNotAbortedOrMissing', () => {
    const live = new AbortController().signal;
    expect(isAbortCause(reason, live)).toBe(false);
    expect(isAbortCause(reason, undefined)).toBe(false);
    const e = new Error('x');
    e.name = 'AbortError';
    expect(isAbortCause(e, undefined)).toBe(false);
  });
});

describe('KubeCluster', () => {
  it('appliesWithServerSideApplyInOwnNamespace', async () => {
    await cluster.apply(buildAgentSecret(42, 3, 'whatever', { 'agent-key': 'ak_x' }, {}));
    const patch = seen.find((s) => s.method === 'PATCH');
    expect(patch?.path).toBe('/api/v1/namespaces/agents/secrets/agent-42');
    expect(patch?.query.get('fieldManager')).toBe('genia-agent-runner');
    expect(patch?.query.get('force')).toBe('true');
    expect(patch?.contentType).toContain('application/apply-patch+yaml');
    expect(JSON.parse(patch?.body ?? '{}').metadata.namespace).toBe('agents');
  });

  it('wrapsRejectionWithStatusReasonAndOneLineMessage', async () => {
    const pod = { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'agent-99' } };
    const err = await cluster.apply(pod).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClusterError);
    const ce = err as ClusterError;
    expect(ce.status).toBe(403);
    expect(ce.rejected).toBe(true);
    expect(ce.message).toBe(
      'k8s apply Pod/agent-99 실패 (403 Forbidden: pods "agent-99" is forbidden: exceeded quota: agent-runner, requested: requests.cpu=4)',
    );

    // Secret 은 서버 메시지에 보낸 값이 되돌아올 수 있어 사유만 담는다
    const secretErr = (await cluster
      .apply(buildAgentSecret(99, 3, 'agents', { 'agent-key': 'ak_secret_value' }, {}))
      .catch((e: unknown) => e)) as ClusterError;
    expect(secretErr.message).toBe('k8s apply Secret/agent-99 실패 (403 Forbidden)');
  });

  it('keepsQuotaNumbersFromUntruncatedServerMessage', () => {
    // 첫 줄이 250자를 넘어 message 에서는 잘리지만 quotaExceeded 는 원문 숫자 그대로
    const pad = 'x'.repeat(250);
    const server = `pods "agent-76" is forbidden: ${pad} exceeded quota: agent-runner, requested: requests.cpu=2260m, used: requests.cpu=4570m, limited: requests.cpu=6`;
    const e = new ClusterError('apply', 'Pod', 'agent-76', 403, 'Forbidden', server);
    expect(e.message.length).toBeLessThan(server.length);
    expect(e.quotaExceeded).toEqual([{ resource: 'requests.cpu', requested: '2260m', used: '4570m', limited: '6' }]);
    // Secret 은 서버 메시지를 아예 쓰지 않는다
    expect(new ClusterError('apply', 'Secret', 's', 403, 'Forbidden', server).quotaExceeded).toBeUndefined();
    // 쿼터가 아닌 거절은 없다
    expect(new ClusterError('apply', 'Pod', 'p', 403, 'Forbidden', 'violates PodSecurity').quotaExceeded).toBeUndefined();
  });

  it('listsOnlyRunnerLabeledResources', async () => {
    await cluster.listManaged();
    const lists = seen.filter((s) => s.method === 'GET').map((s) => [s.path, s.query.get('labelSelector')]);
    expect(lists.sort()).toEqual(
      [
        ['/api/v1/namespaces/agents/configmaps', 'app.kubernetes.io/managed-by=genia-agent-runner'],
        ['/api/v1/namespaces/agents/persistentvolumeclaims', 'app.kubernetes.io/managed-by=genia-agent-runner'],
        ['/api/v1/namespaces/agents/pods', 'app.kubernetes.io/managed-by=genia-agent-runner'],
        ['/api/v1/namespaces/agents/secrets', 'app.kubernetes.io/managed-by=genia-agent-runner'],
      ].sort(),
    );
  });

  it('deletesByNameAndIgnoresNotFound', async () => {
    await cluster.delete('Pod', 'agent-42');
    await cluster.delete('Secret', 'gone');
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
      'DELETE /api/v1/namespaces/agents/pods/agent-42',
      'DELETE /api/v1/namespaces/agents/secrets/gone',
    ]);
  });

  it('delete 에 resourceVersion 을 주면 preconditions 를 실어 보낸다', async () => {
    await cluster.delete('Pod', 'agent-sweep-1', undefined, { resourceVersion: '7' });
    await cluster.delete('Pod', 'agent-sweep-2');
    const [withRv, without] = seen.filter((s) => s.method === 'DELETE');
    // 지우려는 그 판(resourceVersion)일 때만 지워지게 — 사이에 바뀌었으면 서버가 409 로 거절한다
    expect(JSON.parse(withRv?.body ?? '{}').preconditions).toEqual({ resourceVersion: '7' });
    // 주지 않으면 지금처럼 본문이 없다
    expect(without?.body).toBe('');
  });

  it('delete 의 전제 조건이 어긋나 서버가 409 로 거절하면 ClusterError(409)로 던진다', async () => {
    replyOn.set('/pods/agent-sweep-3', {
      status: 409,
      body: JSON.stringify({ kind: 'Status', apiVersion: 'v1', status: 'Failure', code: 409, reason: 'Conflict', message: 'Precondition failed: ResourceVersion in precondition: 1, ResourceVersion in object meta: 2' }),
    });
    const err = await cluster.delete('Pod', 'agent-sweep-3', undefined, { resourceVersion: '1' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClusterError);
    expect((err as ClusterError).status).toBe(409);
  });

  it('existsReadsByNameAndMapsNotFound', async () => {
    expect(await cluster.exists('ConfigMap', 'missing')).toBe(false);
    expect(await cluster.exists('Secret', 'agent-42')).toBe(true);
    expect(seen.map((s) => s.path)).toEqual([
      '/api/v1/namespaces/agents/configmaps/missing',
      '/api/v1/namespaces/agents/secrets/agent-42',
    ]);
  });

  it('readsPodMetricsInNamespaceAndSumsContainers', async () => {
    const usage = await cluster.podMetrics();
    expect(seen[0]?.path).toBe('/apis/metrics.k8s.io/v1beta1/namespaces/agents/pods');
    expect(usage.get('agent-42')).toEqual({ cpuMillicores: 1200, memoryBytes: 1024 ** 3 + 1024 * 1024 });
  });

  // 예전 Metrics.metricsApiRequest 와 같게 — 404 를 실은 500 이 「metrics API 없음」으로 분류되게(WP-2368 후속)
  describe('podMetrics 의 Status 본문 코드', () => {
    const statusBody = (code: unknown) => JSON.stringify({ kind: 'Status', apiVersion: 'v1', status: 'Failure', code, reason: 'NotFound', message: 'metrics gone' });
    const failure = (call: () => Promise<unknown>) =>
      call().then(
        () => 'resolved',
        (e: unknown) => e,
      );

    it('classifiesStatusBodyCode404CarriedInHttp500', async () => {
      replyOn.set('/metrics.k8s.io/', { status: 500, body: statusBody(404) });
      const err = await failure(() => cluster.podMetrics());
      expect(err).toBeInstanceOf(ClusterError);
      expect((err as ClusterError).status).toBe(404);
      expect((err as ClusterError).reason).toBe('NotFound');
    });

    it.each([
      ['empty body', ''],
      ['broken json', '{not json'],
    ])('keepsHttpStatusWhenBodyIsNotStatus (%s)', async (_n, body) => {
      replyOn.set('/metrics.k8s.io/', { status: 500, body });
      const err = await failure(() => cluster.podMetrics());
      expect(err).toBeInstanceOf(ClusterError);
      expect((err as ClusterError).status).toBe(500);
    });

    it('keepsHttpStatusWhenStatusCodeIsNotANumber', async () => {
      replyOn.set('/metrics.k8s.io/', { status: 500, body: statusBody('404') });
      const err = await failure(() => cluster.podMetrics());
      expect((err as ClusterError).status).toBe(500);
    });

    it('keepsHttpStatusWhenKindIsNotStatus', async () => {
      replyOn.set('/metrics.k8s.io/', { status: 500, body: JSON.stringify({ kind: 'Other', code: 404 }) });
      const err = await failure(() => cluster.podMetrics());
      expect((err as ClusterError).status).toBe(500);
    });

    it('doesNotReclassifyOtherOperations', async () => {
      replyOn.set('/resourcequotas/q', { status: 500, body: statusBody(404) });
      const err = await failure(() => cluster.resourceQuota('q'));
      expect(err).toBeInstanceOf(ClusterError);
      expect((err as ClusterError).status).toBe(500);
    });
  });

  // 읽기 호출은 AbortSignal 로 끊을 수 있다 — 응답 없는 k8s 호출이 관찰 보고를 영영 붙들지 않게(WP-2368)
  describe.each<[string, string, (signal: AbortSignal) => Promise<unknown>]>([
    ['listManaged', '/pods', (signal) => cluster.listManaged(signal)],
    ['listManagedPods', '/pods', (signal) => cluster.listManagedPods(signal)],
    ['resourceQuota', '/resourcequotas/q', (signal) => cluster.resourceQuota('q', signal)],
    ['podMetrics', '/metrics.k8s.io/', (signal) => cluster.podMetrics(signal)],
  ])('%s 끊기', (_name, hangPath, call) => {
    const reason = new Error('버렸습니다');

    it('endsWithAbortReasonWhenSignalAbortsWhileServerIsSilent', async () => {
      hangOn.add(hangPath);
      const controller = new AbortController();
      const outcome = call(controller.signal).then(
        () => 'resolved',
        (e: unknown) => e,
      );
      // 요청이 서버에 닿아 응답을 기다리는 중일 때 끊는다
      await vi.waitFor(() => expect(seen.some((s) => s.path.includes(hangPath))).toBe(true));
      controller.abort(reason);
      expect(await outcome).toBe(reason);
    });

    it('wrapsConnectionDropAsClusterErrorEvenWhenSignalLooksAborted', async () => {
      // 서버가 연결을 끊어 난 오류는 끊김 사유가 아니다 — signal 이 끊긴 것으로 보여도 진짜 오류를 가리지 않는다.
      // 끊김이 오류보다 먼저 닿는 경주를 피하려고, 소켓을 끊은 뒤부터 aborted·reason 만 끊긴 것처럼 보이게 한 signal 을 쓴다(abort 이벤트는 없음).
      destroyOn.add(hangPath);
      const signal = new AbortController().signal;
      let dropped = false;
      Object.defineProperty(signal, 'aborted', { get: () => dropped });
      Object.defineProperty(signal, 'reason', { get: () => (dropped ? reason : undefined) });
      afterDestroy = () => {
        dropped = true;
      };
      const err = await call(signal).then(
        () => 'resolved',
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ClusterError);
    });

    it('doesNotSendWhenSignalIsAlreadyAborted', async () => {
      const controller = new AbortController();
      controller.abort(reason);
      const err = await call(controller.signal).then(
        () => 'resolved',
        (e: unknown) => e,
      );
      expect(err).toBe(reason);
      expect(seen).toEqual([]);
    });
  });

  // 쓰기·exists 호출도 끊개를 받는다 — 응답 없는 k8s 호출이 조정 회차를 영영 붙들지 않게(WP-2409)
  describe('abortedWriteSurfacesReason', () => {
    const reason = new Error('회차 끊김');
    const secret = { apiVersion: 'v1', kind: 'Secret', metadata: { name: 'agent-7' } };

    it.each<[string, string, (signal: AbortSignal) => Promise<unknown>]>([
      ['apply', '/secrets/agent-7', (signal) => cluster.apply(secret, signal)],
      ['delete', '/secrets/agent-7', (signal) => cluster.delete('Secret', 'agent-7', signal)],
      ['exists', '/secrets/agent-7', (signal) => cluster.exists('Secret', 'agent-7', signal)],
    ])('%s 는 서버가 멈춘 채 signal 이 끊기면 reason 그대로 reject 한다', async (_name, hangPath, call) => {
      hangOn.add(hangPath);
      const controller = new AbortController();
      const outcome = call(controller.signal).then(
        () => 'resolved',
        (e: unknown) => e,
      );
      await vi.waitFor(() => expect(seen.some((s) => s.path.includes(hangPath))).toBe(true));
      controller.abort(reason);
      const err = await outcome;
      expect(err).toBe(reason);
      expect(err).not.toBeInstanceOf(ClusterError);
    });
  });
});
