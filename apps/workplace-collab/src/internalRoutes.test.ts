import './dom-install'

import {
  CLOSE_DELETED,
  CLOSE_FORBIDDEN,
  CLOSE_TOKEN_EXPIRED,
  COLLAB_AI_MARKERS_FIELD,
  COLLAB_ROLE_CHANGED_TYPE,
  type CollabAiMarker,
} from '@smart-workplace/wiki-editor-schema'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'

import { AiMarkerBoard } from './aiMarkers'
import type { CollabConfig } from './config'
import { FRAGMENT, normalizeMarkdown, yDocToMarkdown } from './markdownCodec'
import type { MergeRunner } from './mergeRunner'
import { APPLY_DEADLINE_MS, APPLY_STORE_MIN_MS, apiAuthenticator, createCollabServer, type CollabDeps, type CollabServer } from './server'
import { ApiClient } from './apiClient'
import { connectClient, replaceTextAt, typeAt, type TestClient } from './testing/clients'
import { startFakeApi, type FakeApi } from './testing/fakeApi'
import { typeIn } from './testing/liveDoc'
import { manualClock, type ManualClock } from './testing/manualClock'
import { createTestMergeRunner, type TestMergeRunnerOptions, type TestMergeRunner } from './testing/testMergeRunner'
import { WORKER_BOOT_LIMIT_MS } from './testing/workerBoot'
import { ARRIVAL, expectStays } from './testing/wait'

// 내부 HTTP — API 의 본문 저장 위임(apply-markdown replace)과 권한 회수(revalidate)를 실제 서버·provider 로 검증한다.
// 테넌트는 일부러 7 — 기본값으로 우연히 통과하지 않게.
const TENANT = 7
const DOC = 'wiki-page:1'
const BODY = '# 제목\n\n첫 문단\n\n둘째 문단'
const TOKEN = 'test-token'
const ACTOR = { userId: 5, name: '양동희' }

describe('internal routes', () => {
  let api: FakeApi
  let app: CollabServer
  let clients: TestClient[]
  // 접근 판정 API 장애 흉내 — true 면 인증기가 예외를 던진다.
  let authThrows: boolean

  const cfg = (): CollabConfig => ({
    port: 0,
    apiUrl: api.url,
    internalToken: TOKEN,
    testMode: false,
    debounceMs: 50,
    maxDebounceMs: 200,
    storeRetryBaseMs: 50,
    storeRetryMaxMs: 200,
  })

  /** 데운 병합 워커에 첫 작업을 보낸다 — 워커 기동이 끝날 때까지 기다린다. */
  const warm = (m: MergeRunner) => m.prepare({ body: 'warm', bases: ['warm'] }, WORKER_BOOT_LIMIT_MS)
  /**
   * 기본 병합 실행기 — 파일 전체가 데운 워커 하나를 함께 쓴다(WP-311). 테스트마다 서버를 새로 띄우면 첫 병합이 워커를 띄우는데,
   * 그 기동 시간(부하에서 수 초~십수 초)이 테스트 안에 끼어 부하 때 간헐 실패했다.
   * 운영 처리(handleJob)를 그대로 돌리는 테스트 워커라, 테스트가 sharedHooks 로 작업마다 붙잡기·고장을 건다(새 워커를 띄우지 않고).
   * 기한은 손으로 돌리는 시계(sharedClock)로 잰다 — 시간 초과를 보는 테스트만 advance 로 기한을 흘리고, 나머지는 워커가 아무리 느려도
   * 실행기 시간 초과가 없다. 서버 종료가 공용 워커를 닫지 않게 destroy 만 비운 얇은 래퍼를 서버마다 넘긴다.
   */
  let sharedMerger: TestMergeRunner
  let sharedClock: ReturnType<typeof manualClock>
  /** 지금 테스트가 공용 실행기에 건 붙잡기·고장(테스트마다 비운다). */
  let sharedHooks: Pick<TestMergeRunnerOptions, 'testHold' | 'testFault'> = {}
  const sharedMergerView = (): MergeRunner => ({ ...sharedMerger, destroy: async () => {} })
  /**
   * 지금 서버의 시계(CollabDeps.clock) — apply-markdown 기한·적용 저장 상한을 잰다. 서버마다 새로 만든 손 시계라, 기한을 보는 테스트만
   * advance 로 흘리고 나머지는 워커·저장이 아무리 느려도 기한에 걸리지 않는다(실제 20초 기한이면 붙잡은 병합 동안 10초 대기가 두 번 들어가
   * 기한과 겨뤘다). 실행기 시계(sharedClock)와 따로 둔다 — 같은 시계면 실행기 기한을 흘릴 때 같은 시각의 요청 기한이 먼저 불려 503 사유가 바뀐다.
   */
  let serverClock: ManualClock
  /** 서버를 띄운다 — 병합 실행기는 늘 공용(데운) 실행기다(느린 병합·고장은 새 워커 대신 sharedHooks 로 건다). */
  const startApp = async (config: CollabConfig, deps: Omit<CollabDeps, 'merger' | 'clock'> = {}) => {
    serverClock = manualClock()
    app = createCollabServer(config, { ...deps, merger: sharedMergerView(), clock: serverClock })
    await app.listen()
  }
  const httpUrl = () => `http://127.0.0.1:${app.address.port}`
  const connect = (token: string, name = DOC): TestClient => {
    const c = connectClient(app.address.port, name, token)
    clients.push(c)
    return c
  }
  const synced = (c: TestClient) => expect.poll(() => c.provider.isSynced, ARRIVAL).toBe(true)
  const serverDoc = (name = DOC) => app.hocuspocus.documents.get(name)
  const unloaded = (name = DOC) => expect.poll(() => app.hocuspocus.documents.has(name), ARRIVAL).toBe(false)
  const postInternal = (path: string, body: unknown, token = TOKEN) =>
    fetch(`${httpUrl()}${path}`, {
      method: 'POST',
      headers: { Authorization: `Internal ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const apply = (body: string, over: Record<string, unknown> = {}, pageId = 1) =>
    postInternal(`/internal/docs/${pageId}/apply-markdown`, { tenantId: TENANT, mode: 'replace', body, actor: ACTOR, ai: false, ...over })
  /** 3-way 병합 적용 — AI(MCP·채팅 비서)가 base 를 읽고 body 를 보낸 것. */
  const merge = (baseBody: string, body: string, over: Record<string, unknown> = {}, pageId = 1) =>
    postInternal(`/internal/docs/${pageId}/apply-markdown`, {
      tenantId: TENANT,
      mode: 'merge',
      baseBody,
      body,
      actor: ACTOR,
      ai: true,
      ...over,
    })
  /** 지연 저장을 길게 — 사람 입력이 apply 시점까지 미저장(dirty)으로 남게. */
  const restartWithLongDebounce = async () => {
    await app.destroy()
    await startApp({ ...cfg(), debounceMs: 10000, maxDebounceMs: 20000 })
  }
  /**
   * 다음 병합 작업 하나를 워커 안에서 붙잡는다(over 가 있으면 그 설정으로 서버를 다시 띄운다) — 느린 병합을 시간(바쁜 대기 N ms) 대신
   * 관문으로 재현한다. 붙잡힌 동안 워커 스레드는 동기로 멈춰 있고(CPU 를 쥔 계산 흉내), release 를 불러야 끝난다 — 그래서 "병합 도중"의
   * 길이가 기계 부하와 무관하다(시간으로 재면 부하에서 입력이 도착하기 전에 지연이 끝나거나, 짧은 기한이 정규화까지 잘랐다).
   */
  const holdNextMerge = async (over?: Partial<CollabConfig>) => {
    if (over) {
      await app.destroy()
      await startApp({ ...cfg(), ...over })
    }
    let merges = 0
    sharedHooks = { testHold: (job) => job.kind === 'merge' && merges++ === 0 }
    const before = sharedMerger.held()
    return {
      release: () => sharedMerger.release(),
      /** 병합 작업이 워커 안에서 계산 중이다(붙잡힘 — 그 사이 입력은 "병합 계산 도중"이다). */
      mergeDispatched: () => sharedMerger.held() > before,
    }
  }
  /** 같은 연결의 메시지는 순서대로 처리된다 — 뒤이어 보낸 awareness 가 관찰자에 도착했으면 앞의 업데이트는 이미 처리됐다. */
  const flushThrough = async (from: TestClient, observer: TestClient, marker: string) => {
    from.provider.setAwarenessField('marker', marker)
    await expect
      .poll(() => [...observer.provider.awareness!.getStates().values()].some((s) => s.marker === marker), ARRIVAL)
      .toBe(true)
  }

  // 훅 시간 제한은 워커 기동 상한과 같게 — 기본(10초)은 부하에서의 워커 기동보다 짧아 훅이 시간 초과로 파일 전체를 실패시켰다.
  beforeAll(async () => {
    sharedClock = manualClock()
    // 실행기 한 번의 상한도 기동 상한으로 — 서버는 이 값을 실제 시계 기준 워커 기한(min(요청 기한, 지금 + 이 값))으로도 쓴다.
    sharedMerger = createTestMergeRunner({
      clock: sharedClock,
      timeoutMs: WORKER_BOOT_LIMIT_MS,
      testHold: (job) => sharedHooks.testHold?.(job) ?? false,
      testFault: (job) => sharedHooks.testFault?.(job),
    })
    await warm(sharedMerger)
  }, WORKER_BOOT_LIMIT_MS)

  afterAll(async () => {
    await sharedMerger.destroy()
  })

  beforeEach(async () => {
    // 앞 테스트가 공용 워커를 잃었거나(시간 초과·고장) 대기열에 작업을 남겼어도 여기서 다시 데워 다음 테스트로 새지 않게(다시 띄우면 기동 비용).
    sharedHooks = {}
    await warm(sharedMerger)
    api = await startFakeApi(TOKEN)
    api.page(1, { tenantId: TENANT, body: BODY, version: 1 })
    api.page(2, { tenantId: TENANT, body: '다른 노트', version: 1 })
    api.token('editor-token', { userId: 5, name: '양동희', role: 'EDITOR', tenantId: TENANT })
    api.token('editor2-token', { userId: 8, name: '이영희', role: 'EDITOR', tenantId: TENANT })
    api.token('viewer-token', { userId: 6, name: '김철수', role: 'VIEWER', tenantId: TENANT })
    clients = []
    authThrows = false
    const real = apiAuthenticator(new ApiClient(api.url, TOKEN))
    await startApp(cfg(), {
      auth: {
        authenticate: (docName, pageId, token) => {
          if (authThrows) return Promise.reject(new Error('collab-access failed 500'))
          return real.authenticate(docName, pageId, token)
        },
      },
    })
  }, WORKER_BOOT_LIMIT_MS)

  afterEach(async () => {
    // 단언 실패로 끝나 워커 안에 붙잡힌 작업이 남았으면 풀어 준다 — 다음 테스트의 데우기가 그 뒤에 줄 서 멈추지 않게.
    sharedHooks = {}
    sharedMerger.release()
    for (const c of clients) c.provider.destroy()
    // 붙잡힌 저장이 남아 있으면(단언 실패로 끝남) 서버 종료가 그 저장을 기다리며 멈추지 않게 먼저 푼다.
    api.releaseStores()
    await app.destroy()
    await api.close()
  })

  describe('http surface', () => {
    it('rejects /internal requests without a valid internal token', async () => {
      const none = await fetch(`${httpUrl()}/internal/docs/1/apply-markdown`, { method: 'POST', body: '{}' })
      expect(none.status).toBe(401)
      expect((await postInternal('/internal/docs/revalidate', { tenantId: TENANT, spaceId: 2 }, 'wrong')).status).toBe(401)
      expect((await postInternal('/internal/docs/1/apply-markdown', { tenantId: TENANT }, 'wrong')).status).toBe(401)
      expect(api.stores).toEqual([])
      const bearer = await fetch(`${httpUrl()}/internal/docs/revalidate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}` },
        body: '{}',
      })
      expect(bearer.status).toBe(401)
    })

    it('answers 404 for unknown paths instead of the Hocuspocus welcome page', async () => {
      const root = await fetch(`${httpUrl()}/`)
      expect(root.status).toBe(404)
      expect(await root.text()).not.toContain('Hocuspocus')
      expect((await postInternal('/internal/docs/unknown', {})).status).toBe(404)
      expect((await fetch(`${httpUrl()}/__test/health`)).status).toBe(404)
    })

    it('rejects unknown modes, merge without baseBody and malformed bodies with 400', async () => {
      expect((await apply('x', { mode: 'patch' })).status).toBe(400)
      expect((await apply('x', { mode: 'merge' })).status).toBe(400)
      expect((await apply('x', { mode: 'merge', baseBody: 'y', altBaseBody: 3 })).status).toBe(400)
      expect((await apply('x', { actor: undefined })).status).toBe(400)
      expect((await apply('x', { tenantId: 'seven' })).status).toBe(400)
      const badJson = await fetch(`${httpUrl()}/internal/docs/1/apply-markdown`, {
        method: 'POST',
        headers: { Authorization: `Internal ${TOKEN}` },
        body: '{not json',
      })
      expect(badJson.status).toBe(400)
      expect((await postInternal('/internal/docs/revalidate', { tenantId: TENANT })).status).toBe(400)
      // 계약 위반 400 은 기계 판독 코드 invalid_request — API 는 본문 거부 코드가 아닌 400 을 서버 버그(500)로 본다.
      const bad = await apply('x', { tenantId: 'seven' })
      expect(((await bad.json()) as { code?: string }).code).toBe('invalid_request')
      // 문서에 손대지 않았다(병합 미지원 요청이 replace 로 처리되지 않음).
      expect(api.stores).toEqual([])
    })

    it('rejects a namespaced docName override outside test mode', async () => {
      const res = await apply('x', { docName: 'e2e-1/wiki-page:1' })
      expect(res.status).toBe(400)
      expect(app.hocuspocus.documents.has('e2e-1/wiki-page:1')).toBe(false)
    })
  })

  describe('apply-markdown (replace)', () => {
    it('applies to an open document live, stores once and answers with that store version', async () => {
      const a = connect('editor-token')
      const b = connect('editor2-token')
      await synced(a)
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1) // 처음 열 때의 이관 저장
      const res = await apply('# 제목\n\nAPI 본문')
      expect(res.status).toBe(200)
      const out = (await res.json()) as { version: number; body: string }
      expect(out.body).toBe('# 제목\n\nAPI 본문')
      // 응답 version = 그 저장의 version(가짜 API 는 저장마다 +1).
      expect(api.stores).toHaveLength(2)
      expect(api.stores[1]).toMatchObject({ tenantId: TENANT, body: '# 제목\n\nAPI 본문', editorIds: [5] })
      expect(out.version).toBe(api.get(1).version)
      // 열려 있던 두 클라이언트 모두 실시간으로 받는다.
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe('# 제목\n\nAPI 본문')
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe('# 제목\n\nAPI 본문')
      // 접속자가 나가도 같은 내용을 다시 저장하지 않는다(내부 연결 해제·지연 저장이 중복 저장을 만들지 않음).
      a.provider.destroy()
      b.provider.destroy()
      await unloaded()
      expect(api.stores).toHaveLength(2)
      expect(api.get(1)).toMatchObject({ version: out.version, bodyVersion: out.version, body: out.body })
      // 다음 로드도 그 판에서 시작한다(stale 아님 → 추가 저장 없음).
      const c = connect('editor-token')
      await synced(c)
      expect(yDocToMarkdown(c.doc)).toBe(out.body)
      expect(api.stores).toHaveLength(2)
    })

    it('applies to a closed document, stores exactly once and unloads it', async () => {
      // 상태를 먼저 만들어 둔다(최초 이관 저장과 분리).
      const a = connect('editor-token')
      await synced(a)
      a.provider.destroy()
      await unloaded()
      const before = api.stores.length
      const res = await apply('닫힌 문서')
      expect(res.status).toBe(200)
      const out = (await res.json()) as { version: number; body: string }
      expect(out).toEqual({ version: api.get(1).version, body: '닫힌 문서', persisted: true })
      expect(api.stores).toHaveLength(before + 1)
      expect(api.stores.at(-1)).toMatchObject({ tenantId: TENANT, body: '닫힌 문서', editorIds: [5] })
      await unloaded()
      expect(api.stores).toHaveLength(before + 1)
    })

    it('answers with the latest stored version on a fresh page (migration store + apply store)', async () => {
      const res = await apply('새 본문')
      const out = (await res.json()) as { version: number; body: string }
      expect(res.status).toBe(200)
      expect(api.stores.at(-1)?.body).toBe('새 본문')
      expect(out.version).toBe(api.get(1).version)
      await unloaded()
      expect(api.get(1).version).toBe(out.version)
    })

    it('applies the replace as one server-origin transaction', async () => {
      const a = connect('editor-token')
      await synced(a)
      const origins: unknown[] = []
      serverDoc()!.on('update', (_u: Uint8Array, origin: unknown) => origins.push(origin))
      expect((await apply('# 다른 제목\n\n첫 문단\n\n둘째 문단')).status).toBe(200)
      expect(origins).toHaveLength(1)
      expect(origins[0]).toMatchObject({ source: 'local', skipStoreHooks: true, context: { actor: ACTOR, ai: false } })
    })

    it('keeps an edit a client made concurrently in an unchanged block', async () => {
      const a = connect('editor-token')
      const b = connect('editor2-token')
      await synced(a)
      await synced(b)
      // a 가 서버와 끊긴 사이(전송 전) 셋째 블록에 입력한다.
      a.provider.disconnect()
      typeAt(a.doc, 2, 'A입력 ')
      // 그동안 서버는 첫 블록만 바꾸는 본문을 적용한다.
      const res = await apply('# 새 제목\n\n첫 문단\n\n둘째 문단')
      expect(res.status).toBe(200)
      await a.provider.connect()
      const want = '# 새 제목\n\n첫 문단\n\nA입력 둘째 문단'
      // 블록을 통째로 지우고 다시 넣는 구현이면 a 의 입력이 사라진다 — 최소 변경이라 둘 다 남는다.
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toBe(want)
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe(want)
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe(want)
    })

    it('puts the requesting user last in editorIds (API uses the last one as updated_by)', async () => {
      // 지연 저장을 길게 — 두 사람의 입력이 저장되지 않은 채 apply 시점까지 편집자 집합에 남게.
      await restartWithLongDebounce()
      const a = connect('editor-token')
      const b = connect('editor2-token')
      await synced(a)
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      // 요청 사용자(5)가 먼저, 다른 편집자(8)가 나중에 입력 — 저장 전 편집자 집합 순서는 [5, 8].
      typeAt(a.doc, 1, '나 ')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('나 첫 문단')
      typeAt(b.doc, 2, '남 ')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('남 둘째 문단')
      expect((await apply('# 제목\n\n나 첫 문단\n\n남 둘째 문단\n\n추가')).status).toBe(200)
      expect(api.stores.at(-1)?.editorIds).toEqual([8, 5])
    })

    describe('ordering across a failed apply store and its retry', () => {
      const setup = async () => {
        await restartWithLongDebounce()
        const a = connect('editor-token')
        const b = connect('editor2-token')
        await synced(a)
        await synced(b)
        await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
        typeAt(b.doc, 1, '남 ')
        await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('남 첫 문단')
        api.failStores = true
        expect((await apply('# 제목\n\n남 첫 문단\n\n둘째 문단\n\nAPI')).status).toBe(200)
        return { a, b }
      }

      it('keeps the requesting user last when the retry stores', async () => {
        await setup()
        api.failStores = false
        await expect.poll(() => api.stores.at(-1)?.body, ARRIVAL).toContain('API')
        expect(api.stores.at(-1)?.editorIds).toEqual([8, 5])
      })

      it('puts a later editor last when someone edits after the failed apply', async () => {
        const { b } = await setup()
        typeAt(b.doc, 2, '나중 ') // 8 이 apply 뒤에 다시 고쳤다 — 가장 최근 변경의 작성자가 마지막
        await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('나중 둘째 문단')
        api.failStores = false
        await expect.poll(() => api.stores.at(-1)?.body, ARRIVAL).toContain('나중 둘째 문단')
        expect(api.stores.at(-1)?.editorIds).toEqual([5, 8])
      })

      it('puts an editor who typed while the failing store was in flight after the restored ones', async () => {
        await restartWithLongDebounce()
        const a = connect('editor-token')
        const b = connect('editor2-token')
        await synced(a)
        await synced(b)
        await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
        typeAt(b.doc, 1, '남 ')
        await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('남 첫 문단')
        api.failStores = true
        // 저장 응답을 붙잡는다 — 시간 지연 대신, 아래 입력이 끝날 때까지 저장이 확실히 진행 중이게.
        api.holdStores()
        const attempts = api.storeAttempts
        const pending = apply('# 제목\n\n남 첫 문단\n\n둘째 문단\n\nAPI')
        // apply 의 저장이 API 에 닿아 응답을 기다리는 동안 8 이 다시 고친다 — 실패 후 되돌린 [8, 5] 보다 더 최근.
        await expect.poll(() => api.storeAttempts, ARRIVAL).toBe(attempts + 1)
        typeAt(b.doc, 2, '도중 ')
        await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('도중 ')
        api.releaseStores()
        expect((await pending).status).toBe(200)
        api.failStores = false
        await expect.poll(() => api.stores.at(-1)?.body, ARRIVAL).toContain('도중 ')
        expect(api.stores.at(-1)?.editorIds).toEqual([5, 8])
      })
    })

    it('answers 404 when the page is gone at load', async () => {
      api.remove(1)
      const res = await apply('x')
      expect(res.status).toBe(404)
      expect(app.hocuspocus.documents.has(DOC)).toBe(false)
    })

    it('answers 404 when the page is gone at store, closes connections with 4404 (deleted) and drops the document', async () => {
      const a = connect('editor-token')
      await synced(a)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      api.remove(1)
      const res = await apply('삭제 뒤 적용')
      expect(res.status).toBe(404)
      // 내부 저장은 사용자 권한과 무관(Internal 토큰) — 404 는 페이지가 없어졌다는 뜻이라 삭제로 알린다.
      await expect.poll(() => a.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_DELETED.code)
      await unloaded()
      // 재시도 간격(50ms)의 몇 배 동안 추가 저장 시도가 없다.
      await expectStays(() => api.storeNotFound, 1, { ms: 400 })
    })

    it('accepts a null actor name', async () => {
      const res = await apply('이름 없음', { actor: { userId: 5, name: null } })
      expect(res.status).toBe(200)
      expect(api.stores.at(-1)?.editorIds).toEqual([5])
    })

    it('refuses a tenant that does not own the open document', async () => {
      const a = connect('editor-token')
      await synced(a)
      const before = api.stores.length
      const res = await apply('침범', { tenantId: 99 })
      expect(res.status).toBe(404)
      expect(yDocToMarkdown(serverDoc()!)).toBe(BODY)
      expect(api.stores).toHaveLength(before)
    })

    it('answers 200 persisted:false when the store fails after applying, and persists the change once the API recovers', async () => {
      const a = connect('editor-token')
      await synced(a)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      api.failStores = true
      const res = await apply('저장 실패 본문')
      // 문서는 이미 바뀌었다 — 503 이면 호출자가 같은 변경을 다시 보낸다.
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ persisted: false, body: '저장 실패 본문' })
      api.failStores = false
      await expect.poll(() => api.stores.at(-1)?.body, ARRIVAL).toBe('저장 실패 본문')
      expect(api.stores.at(-1)?.editorIds).toEqual([5])
    })

    it('answers 503 when the document cannot be loaded (transient API failure)', async () => {
      api.failLoads = true
      const res = await apply('x')
      expect(res.status).toBe(503)
      expect(app.hocuspocus.documents.has(DOC)).toBe(false)
    })
  })

  describe('apply-markdown (replace) — version restore (WP-297)', () => {
    it("stores the person's unsaved edit first, then the restored body flagged RESTORE", async () => {
      await restartWithLongDebounce()
      const b = connect('editor2-token')
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1) // 처음 열 때의 상태만 저장
      typeAt(b.doc, 2, '사람 ')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('사람 둘째 문단')
      const restored = '# 제목\n\n복원된 문단'
      const res = await apply(restored, { ai: false, snapshot: true, actor: { userId: 7, name: '복원자' } })
      expect(res.status).toBe(200)
      const out = (await res.json()) as { version: number; body: string }
      expect(out.body).toBe(restored)
      expect(out.version).toBe(api.get(1).version)
      expect(api.stores).toHaveLength(3)
      const [flush, applied] = api.stores.slice(-2)
      // ① 복원 직전 판 = 사람의 마지막 입력(이 판이 스냅샷으로 남아 복원도 되돌릴 수 있다).
      expect(flush).toMatchObject({ stateOnly: false, body: '# 제목\n\n첫 문단\n\n사람 둘째 문단', editorIds: [8], snapshot: false })
      expect(flush.snapshotReason).toBeUndefined()
      // ② 복원 본문 저장 — 사유 RESTORE, 사람 복원이라 AI 귀속 없음.
      expect(applied).toMatchObject({ body: restored, editorIds: [7], snapshot: true, snapshotReason: 'RESTORE' })
      expect(applied.aiActorId).toBeUndefined()
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe(restored)
    })

    it('does not store when the document already equals the restored body and answers the current version', async () => {
      await restartWithLongDebounce()
      const b = connect('editor2-token')
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      const res = await apply(BODY, { ai: false, snapshot: true, actor: { userId: 7, name: '복원자' } })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ version: api.get(1).version, body: BODY, persisted: true })
      expect(api.stores).toHaveLength(1)
    })
  })

  describe('apply-markdown (merge)', () => {
    it("merges a person's edit in the same paragraph the AI rewrites (character level)", async () => {
      const a = connect('editor-token')
      const b = connect('editor2-token')
      await synced(a)
      await synced(b)
      typeAt(b.doc, 1, '사람 ')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('사람 첫 문단')
      // AI 는 사람 입력 전의 판(BODY)을 읽고 같은 문단 끝을 고쳤다.
      const res = await merge(BODY, '# 제목\n\n첫 문단입니다\n\n둘째 문단')
      expect(res.status).toBe(200)
      const want = '# 제목\n\n사람 첫 문단입니다\n\n둘째 문단'
      expect(((await res.json()) as { body: string }).body).toBe(want)
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe(want)
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe(want)
    })

    it("stores the person's unsaved edit before an AI apply and flags the apply store for a snapshot", async () => {
      await restartWithLongDebounce()
      const b = connect('editor2-token')
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1) // 처음 열 때의 상태만 저장
      // 사람이 AI 패치의 문맥 글자('문단')를 고쳤다(아직 지연 저장 전) → 같은 블록(유사도 짝)인데 정확 문맥이 깨져 정책상 AI 쪽.
      // (완전히 다른 문장으로 바꾸면 유사도 문턱 아래라 "사람 삭제 + 새 블록"이 되어 둘 다 남는다 — 그건 Task 1 정책대로다.)
      replaceTextAt(b.doc, 1, '첫 문장')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('첫 문장')
      const res = await merge(BODY, '# 제목\n\n첫 문단입니다\n\n둘째 문단')
      expect(res.status).toBe(200)
      const [flush, applied] = api.stores.slice(-2)
      // 적용 직전 저장 = API 가 리비전으로 남길 "직전 판" — 사람의 마지막 입력을 담는다.
      expect(flush).toMatchObject({ stateOnly: false, body: '# 제목\n\n첫 문장\n\n둘째 문단', editorIds: [8], snapshot: false })
      // AI 적용 저장은 사유 AI + 요청자(✦ 귀속) — API 가 직전 판 스냅샷에 ai_actor_id 로 단다(WP-297).
      expect(applied).toMatchObject({
        body: '# 제목\n\n첫 문단입니다\n\n둘째 문단',
        editorIds: [5],
        snapshot: true,
        snapshotReason: 'AI',
        aiActorId: 5,
      })
      expect(flush.snapshotReason).toBeUndefined()
      expect(flush.aiActorId).toBeUndefined()
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe('# 제목\n\n첫 문단입니다\n\n둘째 문단')
    })

    it('removes a block the AI deleted even if the person edited it', async () => {
      const b = connect('editor2-token')
      await synced(b)
      typeAt(b.doc, 2, '사람 ')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('사람 둘째 문단')
      expect((await merge(BODY, '# 제목\n\n첫 문단')).status).toBe(200)
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe('# 제목\n\n첫 문단')
    })

    it('normalizes the AI body first so untouched rich blocks stay the person’s version', async () => {
      const raw =
        '# 노트\n\n첫 문단\n\n|a|b|\n|-|-|\n|1|2|\n\n담당 <@5> 확인\n\n![그림](/api/v1/wiki/pages/3/attachments/9/content)\n\n_강조_ 끝'
      api.page(3, { tenantId: TENANT, body: normalizeMarkdown(raw), version: 1 })
      const DOC3 = 'wiki-page:3'
      const b = connect('editor2-token', DOC3)
      await synced(b)
      const table = () => serverDoc(DOC3)!.getXmlFragment(FRAGMENT).get(2)
      typeAt(b.doc, 1, '사람 ')
      await expect.poll(() => yDocToMarkdown(serverDoc(DOC3)!), ARRIVAL).toContain('사람 첫 문단')
      const tableBefore = table()
      // AI 는 정규화 전 표기 그대로 돌려보내며 마지막 문단만 고친다.
      const res = await merge(raw, raw.replace('_강조_ 끝', '_강조_ 끝 AI'), {}, 3)
      expect(res.status).toBe(200)
      const want = normalizeMarkdown(raw.replace('첫 문단', '사람 첫 문단').replace('_강조_ 끝', '_강조_ 끝 AI'))
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe(want)
      // 표는 손대지 않았다(같은 Y 타입 — 그 안의 사람 커서·동시 입력이 유지된다). 멘션도 실제 문서에 하나 그대로.
      expect(table()).toBe(tableBefore)
      expect(yDocToMarkdown(serverDoc(DOC3)!).match(/<@5>/g)).toHaveLength(1)
    })

    it('serializes two concurrent AI merges and keeps both', async () => {
      const a = connect('editor-token')
      await synced(a)
      const [r1, r2] = await Promise.all([
        merge(BODY, '# 제목\n\n첫 문단 AI1\n\n둘째 문단'),
        merge(BODY, '# 제목\n\n첫 문단\n\n둘째 문단 AI2', { actor: { userId: 8, name: '이영희' } }),
      ])
      expect(r1.status).toBe(200)
      expect(r2.status).toBe(200)
      const v1 = ((await r1.json()) as { version: number }).version
      const v2 = ((await r2.json()) as { version: number }).version
      expect(v1).not.toBe(v2)
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe('# 제목\n\n첫 문단 AI1\n\n둘째 문단 AI2')
    })

    it("merges on a large note without dropping the person's distant edit", async () => {
      const big = Array.from({ length: 1000 }, (_, i) => `문단 ${i} 내용`).join('\n\n')
      api.page(4, { tenantId: TENANT, body: big, version: 1 })
      const DOC4 = 'wiki-page:4'
      const b = connect('editor2-token', DOC4)
      await synced(b)
      typeAt(b.doc, 900, '사람 ')
      await expect.poll(() => yDocToMarkdown(serverDoc(DOC4)!), ARRIVAL).toContain('사람 문단 900 내용')
      // 여기선 결과만 본다(시간을 재지 않는다). 병합 계산(mergeMarkdown3)의 복잡도는 wiki-editor-schema 블록 병합 테스트의 작업량 상한이
      // 결정적으로 지킨다 — 짝짓기·선형 단계(블록 나누기·잇기·다음 짝 찾기 등)의 호출 횟수·입력 크기와 파싱 횟수까지다. 지키지 않는 것:
      // 그 단계들 안쪽 반복문을 다시 쓴 퇴화와, 이 서버 쪽 정규화(normalizeMarkdown)·keepLive 계획(planKeepLive)의 비용 — 그쪽은 멈춤
      // 감시(테스트 시간 제한)만 잡는다.
      const res = await merge(big, big.replace('문단 10 내용', '문단 10 AI 내용'), {}, 4)
      expect(res.status).toBe(200)
      const md = yDocToMarkdown(serverDoc(DOC4)!)
      expect(md).toContain('사람 문단 900 내용')
      expect(md).toContain('문단 10 AI 내용')
    }, 30_000)

    it('keeps a person paragraph once across chained AI saves (second save continues from the merged response)', async () => {
      const b = connect('editor2-token')
      await synced(b)
      // 사람이 '둘째 문단' 앞에 새 문단을 넣고 → AI 가 그 전 판(BODY)으로 첫 저장 → 응답(병합본)에는 사람 문단이 들어 있다.
      const p = new Y.XmlElement('paragraph')
      p.insert(0, [new Y.XmlText('사람 문단입니다')])
      b.doc.getXmlFragment(FRAGMENT).insert(2, [p])
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toBe('# 제목\n\n첫 문단\n\n사람 문단입니다\n\n둘째 문단')
      const first = (await (await merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단')).json()) as { version: number; body: string }
      expect(first.body).toBe('# 제목\n\n첫 문단 AI\n\n사람 문단입니다\n\n둘째 문단')
      // 둘째 저장: AI 는 응답 본문에서 이어 쓴다(사람 문단 포함). API 는 baseBody=그 판 실제 본문, altBaseBody=첫 저장 제출본을 싣는다.
      const res = await merge(first.body, '# 제목\n\n첫 문단 AI\n\n사람 문단입니다\n\n둘째 문단 AI', {
        altBaseBody: '# 제목\n\n첫 문단 AI\n\n둘째 문단',
      })
      expect(res.status).toBe(200)
      await expect
        .poll(() => yDocToMarkdown(b.doc), ARRIVAL)
        .toBe('# 제목\n\n첫 문단 AI\n\n사람 문단입니다\n\n둘째 문단 AI')
    })

    it('does not snapshot or pre-store for a non-AI (old web) merge', async () => {
      await restartWithLongDebounce()
      const b = connect('editor2-token')
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      typeAt(b.doc, 2, '사람 ')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('사람 둘째 문단')
      expect((await merge(BODY, '# 제목\n\n첫 문단 웹\n\n둘째 문단', { ai: false })).status).toBe(200)
      // 사전 저장 없이 적용 저장 한 번(사람 입력도 함께 담김), snapshot 없음.
      expect(api.stores).toHaveLength(2)
      expect(api.stores[1]).toMatchObject({ body: '# 제목\n\n첫 문단 웹\n\n사람 둘째 문단', snapshot: false })
    })

    it('treats a non-AI snapshot merge like an old-web merge: no pre-store and no snapshot (no reason to record)', async () => {
      // API 는 사람 merge 에 snapshot 을 싣지 않는다(R8). 그래도 오면 사유(AI·RESTORE)가 없으니 스냅샷을 싣지 않는다 —
      // 사유 없는 snapshot 은 API 가 AI 로 기록해(R7) 사람 병합이 ✦ 행으로 남는다. 복원은 replace 일 때만이다.
      await restartWithLongDebounce()
      const b = connect('editor2-token')
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      typeAt(b.doc, 2, '사람 ')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('사람 둘째 문단')
      expect((await merge(BODY, '# 제목\n\n첫 문단 웹\n\n둘째 문단', { ai: false, snapshot: true })).status).toBe(200)
      expect(api.stores).toHaveLength(2)
      expect(api.stores[1]).toMatchObject({ body: '# 제목\n\n첫 문단 웹\n\n사람 둘째 문단', snapshot: false })
      expect(api.stores[1].snapshotReason).toBeUndefined()
      expect(api.stores[1].aiActorId).toBeUndefined()
    })

    it('answers 503 within the apply deadline while the document lock is held, and applies nothing', async () => {
      await app.destroy()
      await startApp({ ...cfg(), applyDeadlineMs: 400 })
      const a = connect('editor-token')
      await synced(a)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      // 다른 저장이 문서 잠금을 오래 쥐고 있다(느린 API 저장 흉내).
      let release!: () => void
      const mutex = serverDoc()!.saveMutex
      const held = mutex.runExclusive(() => new Promise<void>((r) => (release = r)))
      const pending = merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단')
      // 요청 기한 타이머가 걸린 뒤에(요청이 서버에 닿음) 서버 시계를 기한만큼 흘린다 — 먼저 흘리면 아무 일도 없고 요청이 잠금을 영영 기다린다.
      await expect.poll(() => serverClock.pendingCount(), ARRIVAL).toBe(1)
      serverClock.advance(400)
      const res = await pending
      expect(res.status).toBe(503)
      expect(((await res.json()) as { error: string }).error).toMatch(/apply deadline exceeded/)
      // 잠금이 아직 잡혀 있는데 답이 왔다 — 잠금 해제를 기다리지 않고 기한으로 답했다(벽시계 단언 없이 판정).
      expect(mutex.isLocked()).toBe(true)
      // 잠금이 풀린 뒤에도 기한이 지난 요청은 적용·저장하지 않는다.
      release()
      await held
      // 뮤텍스는 FIFO — 빈 작업이 잠금을 얻었으면 앞서 줄 선(기한이 지난) 요청은 이미 잠금 구간을 끝냈다. 시간 대기 대신 이것을 기다린다.
      await mutex.runExclusive(() => {})
      expect(yDocToMarkdown(serverDoc()!)).toBe(BODY)
      expect(api.stores).toHaveLength(1)
      // 잠금을 잃지 않았다 — 같은 잠금을 쓰는 지연 저장이 다음 입력을 저장하고,
      typeAt(a.doc, 2, '사람 ')
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(2)
      expect(api.stores[1].body).toBe('# 제목\n\n첫 문단\n\n사람 둘째 문단')
      // 기한으로 끝난 요청이 문서에 붙인 직접 연결도 풀었다 — 남으면 문서가 내려가지 않고 다음 적용이 낡은 연결 위에서 돈다.
      await expect.poll(() => serverDoc()!.directConnectionsCount, ARRIVAL).toBe(0)
      // 버려진 요청 뒤에 온 병합은 평소대로 적용된다(사람 입력 위에 합쳐짐). 서버 시계를 더 흘리지 않으므로 정규화·병합 왕복이 아무리
      // 느려도 400ms 기한과 겨루지 않는다.
      const next = await merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단')
      expect(next.status).toBe(200)
      expect(((await next.json()) as { body: string }).body).toBe('# 제목\n\n첫 문단 AI\n\n사람 둘째 문단')
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe('# 제목\n\n첫 문단 AI\n\n사람 둘째 문단')
    })

    it('answers 200 with persisted:false when the apply store hangs past the deadline, and applies once', async () => {
      await app.destroy()
      // 기한은 서버 시계로 잰다 — 시계를 흘리기 전에는 적용 전 단계(정규화·병합)가 아무리 느려도 기한에 걸리지 않는다. 저장은 관문으로
      // 붙잡아(시간 지연 대신) 기한이 얼마든 기한 안에 끝나지 않고, 저장 시간 상한(남은 기한, 최소 APPLY_STORE_MIN_MS)도 서버 시계로 흘린다.
      await startApp({ ...cfg(), applyDeadlineMs: 400 })
      const a = connect('editor-token')
      await synced(a)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      const seen = new Set<string>()
      a.provider.awareness!.on('change', () =>
        [...a.provider.awareness!.getStates().values()]
          .flatMap((st) => (st[COLLAB_AI_MARKERS_FIELD] as CollabAiMarker[] | null | undefined) ?? [])
          .forEach((m) => seen.add(m.id)),
      )
      // 적용 뒤 즉시 저장이 풀어 줄 때까지 끝나지 않는다.
      api.holdStores()
      const pending = merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단')
      // 적용 저장이 API 에 닿아 붙잡혔다(첫 저장은 로드 때의 이관 상태 저장) — 그 뒤 저장 시간 상한(최소 3초)을 서버 시계로 넘긴다.
      await expect.poll(() => api.storeAttempts, ARRIVAL).toBe(2)
      serverClock.advance(APPLY_STORE_MIN_MS)
      const res = await pending
      // 저장 대기는 상한에서 끊긴다 — 저장이 아직 API 에 붙잡혀 있는데 답이 왔다(API read 타임아웃 전에 답한다).
      expect(api.stores).toHaveLength(1)
      // 문서는 이미 바뀌었다 — 503 이 아니라 적용됨(저장은 재시도로 이어진다).
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ persisted: false, body: '# 제목\n\n첫 문단 AI\n\n둘째 문단' })
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe('# 제목\n\n첫 문단 AI\n\n둘째 문단')
      api.releaseStores()
      // 재시도 저장이 같은 본문을 한 번 담는다(두 번 적용되지 않음).
      await expect.poll(() => api.stores.some((st) => st.body === '# 제목\n\n첫 문단 AI\n\n둘째 문단'), ARRIVAL).toBe(true)
      expect(yDocToMarkdown(serverDoc()!).match(/첫 문단 AI/g)).toHaveLength(1)
      // 저장되지 않은 적용엔 ✦ 표식을 올리지 않는다.
      const b = connect('editor2-token')
      await synced(b)
      await flushThrough(b, a, 'after-unpersisted')
      expect(seen.size).toBe(0)
    }, 30000)

    it('rejects an empty AI body with 400 and touches nothing, unless base and current are empty too', async () => {
      const a = connect('editor-token')
      await synced(a)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      // 빈 본문을 병합하면 "AI 가 거의 모두 지움"이 된다 — 거부.
      for (const body of ['', '   \n\n  ']) {
        const res = await merge(BODY, body)
        expect(res.status).toBe(400)
        const err = (await res.json()) as { error: string; code?: string }
        expect(err.error).toMatch(/empty/)
        // 본문 거부는 코드로 구분한다 — API 는 이 코드만 호출자 400 으로 돌린다.
        expect(err.code).toBe('empty_body')
      }
      expect(yDocToMarkdown(serverDoc()!)).toBe(BODY)
      expect(api.stores).toHaveLength(1)
      // 기준본은 비었지만 현재본에 사람이 쓴 내용이 있으면 역시 거부.
      expect((await merge('', '')).status).toBe(400)
      expect(yDocToMarkdown(serverDoc()!)).toBe(BODY)
      // 기준본·현재본·AI본이 모두 비면 허용(빈 노트에 빈 저장).
      api.page(5, { tenantId: TENANT, body: '', version: 1 })
      expect((await merge('', '  ', {}, 5)).status).toBe(200)
    })

    it('allowEmpty 가 없으면 빈 본문은 지금처럼 400, allowEmpty 면 기준본의 내용만 빠지고 그사이 쓴 줄은 남는다 (WP-3233)', async () => {
      const a = connect('editor-token')
      await synced(a)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      // allowEmpty 를 false 로 명시해도 기본과 같다 — 400 empty_body, 문서는 그대로.
      const refused = await merge(BODY, '', { allowEmpty: false })
      expect(refused.status).toBe(400)
      expect(((await refused.json()) as { code?: string }).code).toBe('empty_body')
      expect(yDocToMarkdown(serverDoc()!)).toBe(BODY)
      // 그사이 동료가 줄을 덧붙였다(기준본에 없던 줄).
      expect((await apply(BODY + '\n\n동료 줄')).status).toBe(200)
      // 되돌리기 — 기준본(BODY)의 내용만 빠지고 동료 줄은 남는다.
      const res = await merge(BODY, '', { allowEmpty: true })
      expect(res.status).toBe(200)
      expect(yDocToMarkdown(serverDoc()!)).toBe('동료 줄')
      // 잘못된 자료형은 400 invalid_request.
      expect((await merge(BODY, '', { allowEmpty: 'yes' })).status).toBe(400)
    })

    it('거꾸로 넣으면 그 차이만 빠지고, 적용할 때마다 직전 판 스냅샷이 실린다 (WP-3233)', async () => {
      const a = connect('editor-token')
      await synced(a)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      const M = '\n\n회의록 줄'
      // 현재 A+C — 기준본에 없던 동료 줄 C.
      expect((await apply(BODY + '\n\n동료 줄')).status).toBe(200)
      // 넣기: 기준본 A, 새 본문 A+M -> A+C+M.
      expect((await merge(BODY, BODY + M)).status).toBe(200)
      expect(yDocToMarkdown(serverDoc()!)).toBe(BODY + '\n\n동료 줄' + M)
      // 거꾸로 넣기: 기준본 A+M, 새 본문 A -> A+C.
      expect((await merge(BODY + M, BODY)).status).toBe(200)
      expect(yDocToMarkdown(serverDoc()!)).toBe(BODY + '\n\n동료 줄')
      // 병합 적용마다 직전 판 스냅샷(AI 사유)이 한 번씩 — 넣기·거꾸로 넣기 2번.
      expect(api.stores.filter((s) => s.snapshot === true && s.snapshotReason === 'AI')).toHaveLength(2)
    })

    it('기준본·현재본이 모두 같은 빈 본문이면 allowEmpty 로도 문서를 비우지 않고 200 (WP-3233)', async () => {
      api.page(6, { tenantId: TENANT, body: '', version: 1 })
      expect((await merge('', '', { allowEmpty: true }, 6)).status).toBe(200)
    })

    it('rejects an empty AI body before storing the unsaved person edit (dirty document)', async () => {
      // 미저장 사람 입력이 있으면 AI 적용은 먼저 그 판을 저장한다(사전 저장) — 빈 본문 거절은 그보다 먼저여야 한다(WP-330).
      // 저장을 실패하게 해 둔다: 사전 저장을 먼저 하면 503(store failed), 거절이 먼저면 400. (연결 해제 때의 지연 저장 시도는 별개라
      // 저장 횟수로는 가를 수 없다.)
      await restartWithLongDebounce()
      const b = connect('editor2-token')
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      typeAt(b.doc, 2, '사람 ')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('사람 둘째 문단')
      api.failStores = true
      // 기준본이 있든(워커가 거절) 비었든(메인 스레드가 현재본을 보고 거절) 같은 400 empty_body.
      for (const base of [BODY, '']) {
        const res = await merge(base, ' \n ')
        expect(res.status).toBe(400)
        expect(((await res.json()) as { code?: string }).code).toBe('empty_body')
      }
      api.failStores = false
      expect(yDocToMarkdown(serverDoc()!)).toContain('사람 둘째 문단')
    })

    it('keeps other clients syncing while a slow merge runs off the event loop, and keeps their edits', async () => {
      // 워커가 풀어 줄 때까지 동기 블로킹(CPU 바쁜 병합 흉내) — 메인 스레드에서 돌면 그동안 실시간 동기화가 멈춘다.
      const { mergeDispatched, release } = await holdNextMerge()
      const a = connect('editor-token')
      const b = connect('editor2-token')
      await synced(a)
      await synced(b)
      let settled = false
      const pending = merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단').then((r) => {
        settled = true
        return r
      })
      // 병합 작업이 워커 안에서 블로킹 중 — 시간 대기 대신 그 사건을 기다린다.
      await expect.poll(mergeDispatched, ARRIVAL).toBe(true)
      typeAt(a.doc, 2, '도중 ')
      // 병합이 아직 끝나지 않았는데도(풀어 주기 전까지 끝날 수 없다) 다른 접속자에게 전달된다.
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toContain('도중 둘째 문단')
      expect(settled).toBe(false)
      // 그 입력이 서버 문서에도 들어간 뒤에 병합을 끝낸다(서버를 거쳐 b 에 왔으니 이미 들어 있다).
      expect(yDocToMarkdown(serverDoc()!)).toContain('도중 둘째 문단')
      release()
      const res = await pending
      expect(res.status).toBe(200)
      // 병합 도중 들어온 입력도 사라지지 않는다(바뀐 현재본으로 다시 병합).
      const want = '# 제목\n\n첫 문단 AI\n\n도중 둘째 문단'
      expect(((await res.json()) as { body: string }).body).toBe(want)
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe(want)
    }, 20_000)

    it('stores a person edit made during the worker merge before the AI apply, so an AI-side resolution is restorable', async () => {
      // 지연 저장을 길게 — 병합 도중 입력이 지연 저장으로 우연히 남지 않게(남는다면 이 저장 경로 덕이어야 한다).
      const slow = await holdNextMerge({ debounceMs: 10000, maxDebounceMs: 20000 })
      const b = connect('editor2-token')
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      const pending = merge(BODY, '# 제목\n\n첫 문단입니다\n\n둘째 문단')
      await expect.poll(slow.mergeDispatched, ARRIVAL).toBe(true)
      // 워커가 계산하는 동안 사람이 AI 와 같은 문단을 고친다 → 정책상 AI 쪽으로 정해져 덮인다.
      replaceTextAt(b.doc, 1, '첫 문장')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('첫 문장')
      // 입력이 서버에 들어간 뒤에야 병합을 끝낸다 — 부하로 입력이 늦어도 "병합 도중 입력"이 된다.
      slow.release()
      const res = await pending
      expect(res.status).toBe(200)
      expect(((await res.json()) as { body: string }).body).toBe('# 제목\n\n첫 문단입니다\n\n둘째 문단')
      // 덮인 사람 입력은 AI 적용 저장(snapshot) 바로 앞 판에 남아 있어 리비전으로 되돌릴 수 있다.
      const [before, applied] = api.stores.slice(-2)
      expect(before).toMatchObject({ stateOnly: false, body: '# 제목\n\n첫 문장\n\n둘째 문단', editorIds: [8], snapshot: false })
      expect(applied).toMatchObject({ body: '# 제목\n\n첫 문단입니다\n\n둘째 문단', snapshot: true })
    }, 20_000)

    it('does not store or snapshot a no-op AI merge and answers with the current version', async () => {
      await restartWithLongDebounce()
      const b = connect('editor2-token')
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      // 깨끗한 문서에 바뀐 것 없는 AI 저장 → 저장 없음, 지금 version.
      let res = await merge(BODY, BODY)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ version: api.get(1).version, body: BODY, persisted: true })
      expect(api.stores).toHaveLength(1)
      // 미저장 사람 입력이 있으면 적용 직전 저장(snapshot 없음)만 하고 그 version 으로 답한다.
      typeAt(b.doc, 2, '사람 ')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('사람 둘째 문단')
      res = await merge(BODY, BODY)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ version: api.get(1).version, body: '# 제목\n\n첫 문단\n\n사람 둘째 문단', persisted: true })
      expect(api.stores).toHaveLength(2)
      expect(api.stores[1]).toMatchObject({ snapshot: false, editorIds: [8] })
    })

    // 고장 뒤 새 워커 기동이 이 테스트가 보는 성질이라 시간 제한을 기동 상한에 맞춘다 — 기동은 부하에 비례한다.
    it('answers 500 when the merge worker crashes and serves the next merge from a fresh worker', async () => {
      let merges = 0
      // 첫 병합 작업에서 공용 워커가 죽는다(다음 테스트의 데우기가 다시 띄운 워커를 쓴다).
      sharedHooks = { testFault: (job) => (job.kind === 'merge' && merges++ === 0 ? 'exit' : undefined) }
      const workers = sharedMerger.workers.length
      const a = connect('editor-token')
      await synced(a)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      const crashed = await merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단')
      expect(crashed.status).toBe(500)
      expect(yDocToMarkdown(serverDoc()!)).toBe(BODY)
      expect(api.stores).toHaveLength(1)
      const ok = await merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단')
      expect(ok.status).toBe(200)
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe('# 제목\n\n첫 문단 AI\n\n둘째 문단')
      expect(sharedMerger.workers).toHaveLength(workers + 1)
    }, WORKER_BOOT_LIMIT_MS)

    it('answers 503 on a merge timeout and leaves the document and store untouched', async () => {
      // 병합 작업을 붙잡아 두고 실행기 시계를 그 기한만큼 흘린다 — 시간 초과는 부하와 무관하게 "병합 계산 도중"에 일어난다.
      // (실제 시계 1초 기한이면 정규화도 같은 기한 안이라, 부하에서는 병합 전에 정규화가 잘리거나 응답이 늦게 왔다.)
      const slow = await holdNextMerge()
      const a = connect('editor-token')
      await synced(a)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      const origins: unknown[] = []
      serverDoc()!.on('update', (_u: Uint8Array, origin: unknown) => origins.push(origin))
      const pending = merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단')
      await expect.poll(slow.mergeDispatched, ARRIVAL).toBe(true)
      sharedClock.advance(WORKER_BOOT_LIMIT_MS)
      const res = await pending
      expect(res.status).toBe(503)
      expect(((await res.json()) as { error: string }).error).toMatch(/^merge timed out/)
      expect(origins).toEqual([])
      expect(yDocToMarkdown(serverDoc()!)).toBe(BODY)
      expect(yDocToMarkdown(a.doc)).toBe(BODY)
      expect(api.stores).toHaveLength(1)
    })
  })

  describe('apply-markdown (requireEditor) — 저장이 받아들여진 뒤에만 실시간 문서에 합친다 (WP-3524)', () => {
    /** 기준 본문의 첫 문단만 바꾼 적용 — 둘째 문단은 그대로다. */
    const APPLIED = '# 제목\n\n첫 문단 적용\n\n둘째 문단'
    const MODES = ['merge', 'replace'] as const
    type Mode = (typeof MODES)[number]
    /** 권한 확인 적용(mode 별) — 사람 저장(ai=false)이라 적용 직전 저장이 끼지 않는다. */
    const checked = (mode: Mode, base: string, body: string, over: Record<string, unknown> = {}) =>
      mode === 'merge'
        ? merge(base, body, { ai: false, requireEditor: true, ...over })
        : apply(body, { requireEditor: true, ...over })
    /** 지연 저장이 끼지 않는 서버에 지켜보는 a(5)와 다른 편집자 b(8)를 붙인다. */
    const open = async (body = BODY, over: Partial<CollabConfig> = {}) => {
      api.page(1, { tenantId: TENANT, body, version: 1 })
      await app.destroy()
      await startApp({ ...cfg(), debounceMs: 10000, maxDebounceMs: 20000, ...over })
      const a = connect('editor-token')
      const b = connect('editor2-token')
      await synced(a)
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1) // 처음 열 때의 이관 저장
      return { a, b }
    }
    /** 적용을 보내고 그 PUT 이 API 에 붙잡힐 때까지 기다린다 — 이 뒤의 입력은 모두 「PUT 동안」이다(풀기는 api.releaseStores). */
    const holdApply = async (request: () => Promise<Response>) => {
      api.holdStores()
      const attempts = api.storeAttempts
      const pending = request()
      await expect.poll(() => api.storeAttempts, ARRIVAL).toBe(attempts + 1)
      // Promise 를 그대로 돌려주면 await 가 응답까지 기다리므로 객체로 감싼다.
      return { pending }
    }
    const serverMd = () => yDocToMarkdown(serverDoc()!)

    it.each(MODES)('권한 확인 적용은 PUT 성공 전에는 다른 편집자에게 보이지 않는다 (%s)', async (mode) => {
      const { a, b } = await open()
      const origins: unknown[] = []
      serverDoc()!.on('update', (_u: Uint8Array, origin: unknown) => origins.push(origin))
      const { pending } = await holdApply(() => checked(mode, BODY, APPLIED, { shareToken: 'wsh_abc' }))
      expect(serverMd()).toBe(BODY)
      // a 의 awareness 가 b 에 닿았으면 그보다 먼저 보냈을 적용 내용도 이미 닿았다(같은 소켓의 순서).
      await flushThrough(a, b, 'during-put')
      expect(yDocToMarkdown(b.doc)).toBe(BODY)
      expect(origins).toEqual([])
      api.releaseStores()
      const res = await pending
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ version: api.get(1).version, body: APPLIED, persisted: true })
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe(APPLIED)
      // 합치기는 지금과 같은 출처의 한 트랜잭션이고, 저장된 상태가 곧 실시간 상태라 다시 저장하지 않는다.
      expect(origins).toHaveLength(1)
      expect(origins[0]).toMatchObject({ source: 'local', skipStoreHooks: true, context: { actor: ACTOR } })
      a.provider.destroy()
      b.provider.destroy()
      await unloaded()
      expect(api.stores).toHaveLength(2)
      expect(api.stores[1]).toMatchObject({
        body: APPLIED,
        editorIds: [5],
        requireEditorUserId: 5,
        requireEditorShareToken: 'wsh_abc',
      })
    })

    it.each(MODES)('권한 확인 저장에는 남은 대기 시간에서 여유를 뺀 commitWithinMs 를 싣는다 (%s)', async (mode) => {
      await open()
      expect((await checked(mode, BODY, APPLIED)).status).toBe(200)
      // 손 시계라 남은 시간은 요청 기한 전체다. 확인하지 않는 저장(이관)에는 싣지 않는다.
      expect(api.stores.at(-1)?.commitWithinMs).toBe(APPLY_DEADLINE_MS - 1_000)
      expect(api.stores[0].commitWithinMs).toBeUndefined()
    })

    it('API 가 기한 초과(503 CHECKED_STORE_EXPIRED)로 답하면 503 이고 아무것도 반영하지 않는다', async () => {
      const { a, b } = await open()
      typeAt(b.doc, 1, '먼저 ')
      await expect.poll(serverMd, ARRIVAL).toContain('먼저 첫 문단')
      api.rejectStores('CHECKED_STORE_EXPIRED')
      expect((await checked('merge', BODY, '# 제목 적용\n\n첫 문단\n\n둘째 문단')).status).toBe(503)
      const want = '# 제목\n\n먼저 첫 문단\n\n둘째 문단'
      expect(serverMd()).toBe(want)
      // 가져갔던 편집자(8)가 돌아와 다음 지연 저장에 실린다.
      a.provider.destroy()
      b.provider.destroy()
      await unloaded()
      expect(api.stores.at(-1)?.body).toBe(want)
      expect(api.stores.at(-1)?.editorIds).toEqual([8])
    })

    it.each(MODES)('PUT 동안 다른 블록에 친 글자가 합친 뒤 남는다 (%s)', async (mode) => {
      const { a, b } = await open()
      const { pending } = await holdApply(() => checked(mode, BODY, APPLIED))
      typeAt(b.doc, 2, '도중 ')
      await expect.poll(serverMd, ARRIVAL).toContain('도중 둘째 문단')
      api.releaseStores()
      expect((await pending).status).toBe(200)
      const want = '# 제목\n\n첫 문단 적용\n\n도중 둘째 문단'
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe(want)
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe(want)
      // 저장된 판에는 도중 입력이 없으므로 다시 저장된다 — 그 판의 편집자는 도중에 친 사람뿐(적용한 5 는 이미 저장됐다).
      await expect.poll(() => api.stores.at(-1)?.body, ARRIVAL).toBe(want)
      expect(api.stores.at(-1)?.editorIds).toEqual([8])
      expect(api.stores.at(-1)?.requireEditorUserId).toBeUndefined()
    })

    it.each(MODES)('PUT 동안 같은 블록에 친 글자가 합친 뒤 남는다 (%s)', async (mode) => {
      const { a, b } = await open('alpha beta')
      const { pending } = await holdApply(() => checked(mode, 'alpha beta', 'ALPHA beta'))
      typeIn(b.doc.getXmlFragment(FRAGMENT), [0], ' gamma')
      await expect.poll(serverMd, ARRIVAL).toBe('alpha beta gamma')
      api.releaseStores()
      expect((await pending).status).toBe(200)
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe('ALPHA beta gamma')
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe('ALPHA beta gamma')
      await expect.poll(() => api.stores.at(-1)?.body, ARRIVAL).toBe('ALPHA beta gamma')
    })

    /**
     * PUT 동안 다른 편집자(8)가 path 블록 끝에 ' TYPED' 를 친 뒤 합쳐진 결과를 본다 — 서버·두 접속자·다음 저장이 모두 want 이고,
     * 저장된 복제본 상태(DB)와 접속자 문서를 다시 합쳐도(재시작 뒤 재접속) 글이 겹치지 않는다.
     */
    const typeDuringPut = async (mode: Mode, base: string, body: string, block: number, want: string) => {
      const { a, b } = await open(base)
      const { pending } = await holdApply(() => checked(mode, base, body))
      typeIn(b.doc.getXmlFragment(FRAGMENT), [block], ' TYPED')
      await expect.poll(serverMd, ARRIVAL).toContain('TYPED')
      api.releaseStores()
      const res = await pending
      expect(res.status).toBe(200)
      expect(((await res.json()) as { body: string }).body).toBe(body)
      expect(serverMd()).toBe(want)
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe(want)
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe(want)
      await expect.poll(() => api.stores.at(-1)?.body, ARRIVAL).toBe(want)
      expect(api.stores.at(-1)?.editorIds).toEqual([8])
      const reloaded = new Y.Doc()
      Y.applyUpdate(reloaded, Buffer.from(api.stores[1].state, 'base64'))
      Y.applyUpdate(reloaded, Y.encodeStateAsUpdate(b.doc))
      expect(yDocToMarkdown(reloaded)).toBe(want)
    }

    it.each(MODES)('적용이 문단을 제목으로 바꾸는 동안 그 블록에 친 글자가 그 블록에 남는다 (%s)', (mode) =>
      typeDuringPut(mode, 'aaa\n\nbbb', 'aaa\n\n# bbb', 1, 'aaa\n\n# bbb TYPED'))

    it.each(MODES)('적용이 앞뒤를 고치고 블록을 끼워 넣어도 친 글자가 자기 블록에 남는다 (%s)', (mode) =>
      typeDuringPut(
        mode,
        'aaa\n\nbbb\n\nccc\n\nddd',
        'aaa X\n\nnew\n\nbbb\n\nccc\n\nddd Y',
        1,
        'aaa X\n\nnew\n\nbbb TYPED\n\nccc\n\nddd Y',
      ))

    it.each(MODES)('적용이 지운 블록에 친 글자는 그 블록째 남는다 (%s)', (mode) =>
      typeDuringPut(mode, 'aaa\n\nbbb ccc\n\nddd', 'aaa\n\nddd', 1, 'aaa\n\nbbb ccc TYPED\n\nddd'))

    it.each(MODES)('적용이 통째로 고쳐 쓴 블록에 친 글자는 실시간 블록으로 남는다 (%s)', (mode) =>
      typeDuringPut(mode, 'aaa\n\nbbb ccc', 'aaa\n\n전혀 다른 문장', 1, 'aaa\n\n전혀 다른 문장\n\nbbb ccc TYPED'))

    it('다시 병합하는 동안 또 친 글자도 남는다 (바뀐 실시간 문서로 다시 병합)', async () => {
      const { a, b } = await open('aaa\n\nbbb\n\nccc')
      let jobs = 0
      sharedHooks = { testHold: (job) => job.kind === 'resync' && jobs++ === 0 }
      const before = sharedMerger.held()
      const { pending } = await holdApply(() => checked('replace', '', 'aaa\n\n# bbb\n\nccc'))
      typeIn(b.doc.getXmlFragment(FRAGMENT), [1], ' ONE')
      await expect.poll(serverMd, ARRIVAL).toContain('ONE')
      api.releaseStores()
      await expect.poll(() => sharedMerger.held(), ARRIVAL).toBeGreaterThan(before)
      typeIn(b.doc.getXmlFragment(FRAGMENT), [1], ' TWO')
      await expect.poll(serverMd, ARRIVAL).toContain('TWO')
      sharedMerger.release()
      expect((await pending).status).toBe(200)
      expect(jobs).toBe(2)
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe('aaa\n\n# bbb ONE TWO\n\nccc')
    })

    it.each(MODES)('워커가 다시 병합하지 못해도 적용이 종류를 바꾼 블록에 친 글자가 그 블록에 남는다 (%s)', async (mode) => {
      const { a, b } = await open('aaa\n\nbbb')
      sharedHooks = { testFault: (job) => (job.kind === 'resync' ? 'exit' : undefined) }
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const { pending } = await holdApply(() => checked(mode, 'aaa\n\nbbb', 'aaa\n\n# bbb'))
        typeIn(b.doc.getXmlFragment(FRAGMENT), [1], ' TYPED')
        await expect.poll(serverMd, ARRIVAL).toContain('TYPED')
        api.releaseStores()
        expect((await pending).status).toBe(200)
        expect(serverMd()).toBe('aaa\n\n# bbb TYPED')
        await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe('aaa\n\n# bbb TYPED')
        expect(warn.mock.calls.map((c) => String(c[0])).some((m) => m.includes('main thread'))).toBe(true)
      } finally {
        warn.mockRestore()
      }
    }, WORKER_BOOT_LIMIT_MS)

    it('다시 병합할 때마다 계속 쳐서 횟수를 다 써도 친 글자가 모두 그 블록에 남는다', async () => {
      const { a, b } = await open('aaa\n\n회의 안건을 정리한 문단입니다')
      sharedHooks = { testHold: (job) => job.kind === 'resync' }
      let held = sharedMerger.held()
      const { pending } = await holdApply(() => checked('replace', '', 'aaa\n\n# 회의 안건을 정리한 문단입니다'))
      const type = async (text: string) => {
        typeIn(b.doc.getXmlFragment(FRAGMENT), [1], text)
        await expect.poll(serverMd, ARRIVAL).toContain(text)
      }
      await type(' T0')
      api.releaseStores()
      // 회차마다 워커가 계산하는 동안 친다 — 5회(MAX_MERGE_ROUNDS) 모두 낡은 계획이 된다.
      for (let round = 1; round <= 5; round++) {
        await expect.poll(() => sharedMerger.held(), ARRIVAL).toBe(held + 1)
        held += 1
        await type(` T${round}`)
        sharedMerger.release()
      }
      expect((await pending).status).toBe(200)
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toBe('aaa\n\n# 회의 안건을 정리한 문단입니다 T0 T1 T2 T3 T4 T5')
    })

    it.each([200, 403])('뒤에 줄 선 다른 작업이 저장 잠금을 쥐고 있어도 응답이 기다리지 않는다 (%i)', async (status) => {
      await open()
      if (status === 403) api.rejectStores('EDIT_PERMISSION_LOST')
      const { pending } = await holdApply(() => checked('replace', BODY, APPLIED))
      // 적용 다음 차례로 잠금을 얻어 놓지 않는 작업 — 연결 해제가 거는 저장은 그 뒤에 줄 선다.
      let release!: () => void
      const gate = new Promise<void>((r) => (release = r))
      const mutex = serverDoc()!.saveMutex
      const blocker = mutex.runExclusive(() => gate)
      let answered: number | undefined
      void pending.then((r) => (answered = r.status))
      try {
        api.releaseStores()
        await expect.poll(() => answered, ARRIVAL).toBe(status)
        expect(mutex.isLocked()).toBe(true)
      } finally {
        release()
        await blocker
      }
      await expect.poll(() => serverDoc()!.directConnectionsCount, ARRIVAL).toBe(0)
    })

    it('커밋 뒤 합치기가 던져도 저장된 변경을 그대로 합쳐 성공으로 답하고, PUT 동안 편집한 사람을 잃지 않는다', async () => {
      // 지금 문서와 맞지 않는 계획 — 목표를 만들다 던진다.
      const resync = vi
        .spyOn(sharedMerger, 'resync')
        .mockResolvedValue({ markdown: '', conflicts: 0, plan: { liveCount: 99, blocks: [] } })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const { b } = await open()
        const { pending } = await holdApply(() => checked('replace', BODY, APPLIED))
        typeAt(b.doc, 2, '도중 ')
        await expect.poll(serverMd, ARRIVAL).toContain('도중 둘째 문단')
        api.releaseStores()
        expect((await pending).status).toBe(200)
        const want = '# 제목\n\n첫 문단 적용\n\n도중 둘째 문단'
        expect(serverMd()).toBe(want)
        await expect.poll(() => api.stores.at(-1)?.body, ARRIVAL).toBe(want)
        expect(api.stores.at(-1)?.editorIds).toEqual([8])
      } finally {
        resync.mockRestore()
        warn.mockRestore()
      }
    })

    it.each([
      ['EDIT_PERMISSION_LOST', 403],
      ['PAGE_ACCESS_CHANGING', 409],
      ['PAGE_EDIT_LOCKED', 409],
    ] as const)('거절되면 적용 내용은 없고 동시 편집은 남아 다음 저장에 실린다 (%s)', async (code, status) => {
      const { a, b } = await open()
      // 적용 전 미저장 입력(8) — 거절된 저장이 가져갔던 편집자 목록이 돌아와야 한다.
      typeAt(b.doc, 1, '먼저 ')
      await expect.poll(serverMd, ARRIVAL).toContain('먼저 첫 문단')
      api.rejectStores(code)
      const { pending } = await holdApply(() => checked('merge', BODY, '# 제목 적용\n\n첫 문단\n\n둘째 문단'))
      typeAt(b.doc, 2, '도중 ')
      await expect.poll(serverMd, ARRIVAL).toContain('도중 둘째 문단')
      api.releaseStores()
      const res = await pending
      expect(res.status).toBe(status)
      expect(((await res.json()) as { code?: string }).code).toBe(code)
      const want = '# 제목\n\n먼저 첫 문단\n\n도중 둘째 문단'
      await expect.poll(() => api.stores.at(-1)?.body, ARRIVAL).toBe(want)
      // 거절된 요청의 사용자(5)는 아무것도 바꾸지 않았다 — 편집자에 남지 않는다.
      expect(api.stores.at(-1)?.editorIds).toEqual([8])
      expect(serverMd()).toBe(want)
      await flushThrough(b, a, 'after-reject')
      expect(yDocToMarkdown(a.doc)).toBe(want)
      expect(a.disconnects).toEqual([])
    })

    it('거절되기 전 미저장 편집만 있어도 그 편집자가 다음 저장에 남는다', async () => {
      const { b } = await open()
      typeAt(b.doc, 1, '먼저 ')
      await expect.poll(serverMd, ARRIVAL).toContain('먼저 첫 문단')
      api.rejectStores('EDIT_PERMISSION_LOST')
      expect((await checked('merge', BODY, '# 제목 적용\n\n첫 문단\n\n둘째 문단')).status).toBe(403)
      await expect.poll(() => api.stores.at(-1)?.body, ARRIVAL).toBe('# 제목\n\n먼저 첫 문단\n\n둘째 문단')
      expect(api.stores.at(-1)?.editorIds).toEqual([8])
    })

    it('거절은 저장 실패로 세지 않는다', async () => {
      // 재시도 백오프는 손 시계가 아니라 실제 setTimeout 으로 건다 — 다른 데서 쓰지 않는 간격을 주고 그 간격의 타이머가 걸리는지 본다.
      const RETRY_MS = 54_321
      const { b } = await open(BODY, { storeRetryBaseMs: RETRY_MS, storeRetryMaxMs: RETRY_MS * 4 })
      const timers = vi.spyOn(globalThis, 'setTimeout')
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      const retries = () => timers.mock.calls.map((c) => c[1]).filter((ms) => ms != null && ms >= RETRY_MS && ms <= RETRY_MS * 4)
      try {
        api.rejectStores('EDIT_PERMISSION_LOST')
        expect((await checked('replace', BODY, APPLIED)).status).toBe(403)
        await expect.poll(() => serverDoc()!.directConnectionsCount, ARRIVAL).toBe(0)
        expect(retries()).toEqual([])
        // 요청 기한·저장 상한 타이머도 남지 않는다.
        expect(serverClock.pendingCount()).toBe(0)
        expect(errors).not.toHaveBeenCalled()
        // 뒤이은 진짜 저장 실패가 첫 번째 실패로 세어진다(거절이 횟수를 올렸으면 attempt 2 와 두 배 간격).
        api.failStores = true
        typeAt(b.doc, 1, '나중 ')
        await expect.poll(serverMd, ARRIVAL).toContain('나중 첫 문단')
        expect((await apply('# 제목\n\n나중 첫 문단\n\n둘째 문단 끝')).status).toBe(200)
        expect(errors.mock.calls.map((c) => String(c[0])).find((m) => m.includes('apply store failed'))).toContain('attempt 1')
        expect(retries()[0]).toBe(RETRY_MS)
      } finally {
        timers.mockRestore()
        errors.mockRestore()
        api.failStores = false
      }
    })

    it('확인 경로의 PUT 일시 실패는 반영하지 않고 503', async () => {
      const { a, b } = await open()
      typeAt(b.doc, 2, '사람 ')
      await expect.poll(serverMd, ARRIVAL).toContain('사람 둘째 문단')
      api.failStores = true
      const res = await checked('merge', BODY, APPLIED)
      expect(res.status).toBe(503)
      const want = '# 제목\n\n첫 문단\n\n사람 둘째 문단'
      expect(serverMd()).toBe(want)
      await flushThrough(b, a, 'after-503')
      expect(yDocToMarkdown(a.doc)).toBe(want)
      api.failStores = false
      // 나중에 저장되는 것은 사람 입력뿐 — 확인받지 못한 적용이 재시도에 실려 저장되지 않는다.
      await expect.poll(() => api.stores.at(-1)?.body, ARRIVAL).toBe(want)
      expect(api.stores.at(-1)?.editorIds).toEqual([8])
      expect(api.stores.some((s) => s.body?.includes('적용'))).toBe(false)
    })

    it('PUT 이 시간 상한을 넘기면 끊고, 저장되지 않았음을 확인해 503', async () => {
      const { a } = await open(BODY, { applyDeadlineMs: 400 })
      const { pending } = await holdApply(() => checked('replace', BODY, APPLIED))
      serverClock.advance(APPLY_STORE_MIN_MS)
      expect((await pending).status).toBe(503)
      expect(serverMd()).toBe(BODY)
      expect(yDocToMarkdown(a.doc)).toBe(BODY)
    })

    it('실패한 PUT 뒤 확인 조회도 멈추면 시간 상한에서 끊고 503', async () => {
      await open()
      api.failStores = true
      api.holdLoads()
      const pending = checked('replace', BODY, APPLIED)
      await expect.poll(() => api.heldLoads, ARRIVAL).toBe(1)
      serverClock.advance(APPLY_STORE_MIN_MS)
      expect((await pending).status).toBe(503)
      expect(serverMd()).toBe(BODY)
    })

    it('PUT 응답을 잃어도 API 가 커밋했으면 실시간에 반영하고 성공', async () => {
      const { a, b } = await open()
      api.loseNextStoreResponse()
      const res = await checked('merge', BODY, APPLIED)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ version: api.get(1).version, body: APPLIED, persisted: true })
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe(APPLIED)
      a.provider.destroy()
      b.provider.destroy()
      await unloaded()
      expect(api.stores).toHaveLength(2)
    })

    it('PUT 이 실패했는데 다른 저장으로 version 만 앞섰으면 성공으로 보지 않는다', async () => {
      await open()
      // 응답을 잃은 앞선 저장·collab 밖 저장 흉내 — 동기화 서버가 아는 version 은 실제보다 뒤다.
      api.page(1, { ...api.get(1), version: 9, bodyVersion: 9 })
      api.failStores = true
      expect((await checked('replace', BODY, APPLIED)).status).toBe(503)
      expect(serverMd()).toBe(BODY)
    })

    it('저장 때 페이지가 없으면 404 이고 연결을 삭제로 닫는다', async () => {
      const { a } = await open()
      api.remove(1)
      expect((await checked('replace', BODY, APPLIED)).status).toBe(404)
      await expect.poll(() => a.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_DELETED.code)
    })

    it('요청한 사용자가 편집자 목록의 마지막이고, 저장 뒤 목록에 남지 않는다', async () => {
      const { a, b } = await open()
      typeAt(a.doc, 1, '나 ')
      await expect.poll(serverMd, ARRIVAL).toContain('나 첫 문단')
      typeAt(b.doc, 2, '남 ')
      await expect.poll(serverMd, ARRIVAL).toContain('남 둘째 문단')
      expect((await checked('replace', BODY, '# 제목\n\n나 첫 문단\n\n남 둘째 문단\n\n추가')).status).toBe(200)
      expect(api.stores.at(-1)?.editorIds).toEqual([8, 5])
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toContain('추가')
      typeAt(b.doc, 2, '또 ')
      await expect.poll(serverMd, ARRIVAL).toContain('또 남 둘째 문단')
      b.provider.destroy()
      a.provider.destroy()
      await unloaded()
      expect(api.stores.at(-1)?.editorIds).toEqual([8])
    })

    it('AI 적용은 사유·요청자를 싣고, ✦ 표식은 PUT 동안 위에 끼어든 블록을 따라간다', async () => {
      const { a, b } = await open()
      const { pending } = await holdApply(() => merge(BODY, '# 제목\n\n첫 문단\n\n둘째 문단 AI', { requireEditor: true }))
      const para = new Y.XmlElement('paragraph')
      para.insert(0, [new Y.XmlText('맨 앞')])
      b.doc.getXmlFragment(FRAGMENT).insert(0, [para])
      await expect.poll(serverMd, ARRIVAL).toContain('맨 앞')
      const markers = () =>
        [...a.provider.awareness!.getStates().values()].flatMap(
          (s) => (s[COLLAB_AI_MARKERS_FIELD] as CollabAiMarker[] | null | undefined) ?? [],
        )
      expect(markers()).toEqual([])
      api.releaseStores()
      expect((await pending).status).toBe(200)
      expect(api.stores[1]).toMatchObject({ snapshot: true, snapshotReason: 'AI', aiActorId: 5, requireEditorUserId: 5 })
      await expect.poll(() => markers().length, ARRIVAL).toBe(1)
      const frag = a.doc.getXmlFragment(FRAGMENT)
      const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(markers()[0].anchor), a.doc)
      expect(abs?.type).toBe(frag)
      expect(abs?.index).toBe(3)
    })

    it('바뀐 것 없는 AI 적용은 지금처럼 저장 없이 지금 판으로 답한다', async () => {
      await open()
      const res = await merge(BODY, BODY, { requireEditor: true })
      expect(res.status).toBe(200)
      // 저장 없는 답 — API 가 권한을 다시 확인하게 unchanged 를 싣는다.
      expect(await res.json()).toEqual({ version: api.get(1).version, body: BODY, persisted: true, unchanged: true })
      expect(api.stores).toHaveLength(1)
      // 확인을 요청하지 않은 저장 없는 답은 지금처럼 — 키가 없다.
      expect(await (await merge(BODY, BODY)).json()).toEqual({ version: api.get(1).version, body: BODY, persisted: true })
    })

    /** 지켜보는 접속자에게 한 번이라도 보인 ✦ 표식 id — 나중에 내려간 표식도 남는다. */
    const watchMarkers = (c: TestClient) => {
      const seen = new Map<string, CollabAiMarker>()
      c.provider.awareness!.on('change', () => {
        for (const s of c.provider.awareness!.getStates().values()) {
          for (const m of (s[COLLAB_AI_MARKERS_FIELD] as CollabAiMarker[] | null | undefined) ?? []) seen.set(m.id, m)
        }
      })
      return seen
    }
    const blockOf = (c: TestClient, m: CollabAiMarker) =>
      Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(m.anchor), c.doc)?.index

    /** 접속자가 block 문단의 'ccc'(넷째 글자부터 세 글자)를 word 로 고쳐 쓴다 — 같은 낱말을 고친 적용과 충돌한다. */
    const rewriteWord = (c: TestClient, block: number, word: string) => {
      const text = (c.doc.getXmlFragment(FRAGMENT).get(block) as Y.XmlElement).get(0) as Y.XmlText
      c.doc.transact(() => {
        text.delete(4, 3)
        text.insert(4, word)
      })
    }

    it('재병합에서 실시간 쪽이 모두 이기면 ✦ 표식을 올리지 않는다', async () => {
      const { a, b } = await open('aaa\n\nbbb ccc')
      const seen = watchMarkers(a)
      const { pending } = await holdApply(() => merge('aaa\n\nbbb ccc', 'aaa\n\nbbb DDD', { requireEditor: true }))
      rewriteWord(b, 1, 'fff')
      await expect.poll(serverMd, ARRIVAL).toBe('aaa\n\nbbb fff')
      api.releaseStores()
      expect((await pending).status).toBe(200)
      expect(serverMd()).toBe('aaa\n\nbbb fff')
      await flushThrough(a, b, 'after-apply')
      await flushThrough(b, a, 'after-apply-back')
      expect([...seen.values()]).toEqual([])
    })

    it('재병합해도 AI 변경이 일부 남으면 ✦ 표식이 남은 자리에 붙는다', async () => {
      const { a, b } = await open('aaa\n\nbbb ccc\n\neee')
      const seen = watchMarkers(a)
      const { pending } = await holdApply(() => merge('aaa\n\nbbb ccc\n\neee', 'aaa\n\nbbb DDD\n\neee AI', { requireEditor: true }))
      rewriteWord(b, 1, 'fff')
      await expect.poll(serverMd, ARRIVAL).toContain('fff')
      api.releaseStores()
      expect((await pending).status).toBe(200)
      expect(serverMd()).toBe('aaa\n\nbbb fff\n\neee AI')
      await expect.poll(() => seen.size, ARRIVAL).toBe(1)
      expect(blockOf(a, [...seen.values()][0])).toBe(2)
    })

    it('커밋 뒤 합치기가 던져 복제본 변경을 그대로 합치면 ✦ 표식은 복제본 자리로 남는다', async () => {
      const resync = vi
        .spyOn(sharedMerger, 'resync')
        .mockResolvedValue({ markdown: '', conflicts: 0, plan: { liveCount: 99, blocks: [] } })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const { a, b } = await open()
        const seen = watchMarkers(a)
        const { pending } = await holdApply(() => merge(BODY, '# 제목\n\n첫 문단\n\n둘째 문단 AI', { requireEditor: true }))
        typeAt(b.doc, 1, '도중 ')
        await expect.poll(serverMd, ARRIVAL).toContain('도중 첫 문단')
        api.releaseStores()
        expect((await pending).status).toBe(200)
        await expect.poll(() => seen.size, ARRIVAL).toBe(1)
        expect(blockOf(a, [...seen.values()][0])).toBe(2)
      } finally {
        resync.mockRestore()
        warn.mockRestore()
      }
    })

    it('requireEditor 가 없으면 지금처럼 동작 — PUT 전에 보이고 확인 필드를 싣지 않는다', async () => {
      const { b } = await open()
      const { pending } = await holdApply(() => apply(APPLIED, { shareToken: 'wsh_abc' }))
      await expect.poll(() => yDocToMarkdown(b.doc), ARRIVAL).toBe(APPLIED)
      api.releaseStores()
      expect((await pending).status).toBe(200)
      expect(api.stores[1].requireEditorUserId).toBeUndefined()
      expect(api.stores[1].requireEditorShareToken).toBeUndefined()
    })

    it('잘못된 requireEditor·shareToken 자료형은 400', async () => {
      expect((await apply('x', { requireEditor: 'yes' })).status).toBe(400)
      expect((await apply('x', { requireEditor: true, shareToken: 3 })).status).toBe(400)
      expect(api.stores).toEqual([])
    })
  })

  describe('AI marker (server awareness)', () => {
    /** 클라이언트가 받은 모든 awareness 상태의 ✦ 표식. */
    const markersOn = (c: TestClient): CollabAiMarker[] =>
      [...c.provider.awareness!.getStates().values()].flatMap(
        (s) => (s[COLLAB_AI_MARKERS_FIELD] as CollabAiMarker[] | null | undefined) ?? [],
      )
    /**
     * 표식 만료 시계 — 손으로 돌린다. 표식은 advance 할 때만 내려간다. 실제 시계(300~2000ms)면 부하로 적용·메시지가 늦을 때 표식이
     * 클라이언트가 보기 전에 내려가 "보인다" 단언이 깨졌다.
     */
    let markerClock: ManualClock
    let board: AiMarkerBoard
    const restartWithMarkerMs = async (ms: number) => {
      markerClock = manualClock()
      board = new AiMarkerBoard(ms, markerClock)
      await app.destroy()
      await startApp({ ...cfg(), aiMarkerMs: ms }, { markers: board })
    }
    /** 서버 쪽 표식 상태(서버 awareness) — 시계를 돌린 직후의 서버 판단을 메시지 왕복 없이 본다. */
    const serverMarkers = () =>
      (serverDoc()?.awareness.getLocalState()?.[COLLAB_AI_MARKERS_FIELD] as CollabAiMarker[] | undefined) ?? []

    it('shows ✦ name at the changed block to open clients for a while', async () => {
      await restartWithMarkerMs(400)
      const b = connect('editor2-token')
      await synced(b)
      expect((await merge(BODY, '# 제목\n\n첫 문단\n\n둘째 문단 AI')).status).toBe(200)
      await expect.poll(() => markersOn(b).map((m) => m.name), ARRIVAL).toEqual(['양동희'])
      const m = markersOn(b)[0]
      expect(m.userId).toBe(5)
      // 위치 = 바뀐 블록(셋째, index 2)의 시작 — 받는 쪽 문서에서 풀린다.
      // (프래그먼트를 먼저 XmlFragment 로 꺼내 둔다 — 웹 에디터는 늘 묶여 있다. 안 꺼내면 이름 조회가 타입 없는 자리표시를 만든다.)
      const frag = b.doc.getXmlFragment(FRAGMENT)
      const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(m.anchor), b.doc)
      expect(abs?.type).toBe(frag)
      expect(abs?.index).toBe(2)
      // 만료 직전까지는 남고, 만료 시각에 내려간다(서버가 판단) — 그 뒤 접속자에게서도 사라진다.
      markerClock.advance(399)
      expect(serverMarkers()).toHaveLength(1)
      markerClock.advance(1)
      expect(serverMarkers()).toEqual([])
      await expect.poll(() => markersOn(b), ARRIVAL).toEqual([])
      // 비면 서버 상태 자체를 지운다 — 클라이언트에 남는 건 자기 상태뿐.
      expect(b.provider.awareness!.getStates().size).toBe(1)
    })

    it('shows the marker to a client that connects while it is up', async () => {
      await restartWithMarkerMs(2000)
      const a = connect('editor-token')
      await synced(a)
      expect((await merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단')).status).toBe(200)
      await expect.poll(() => markersOn(a).length, ARRIVAL).toBe(1)
      // 늦게 붙은 접속자도 연결 시 현재 awareness 를 받는다.
      const late = connect('editor2-token')
      await synced(late)
      await expect.poll(() => markersOn(late).map((m) => m.name), ARRIVAL).toEqual(['양동희'])
    })

    it('shows no marker for a person (old web) merge or a no-op AI merge', async () => {
      await restartWithMarkerMs(400)
      const b = connect('editor2-token')
      await synced(b)
      // 받은 표식 id 를 모두 모은다.
      const seen = new Set<string>()
      b.provider.awareness!.on('change', () => markersOn(b).forEach((m) => seen.add(m.id)))
      expect((await merge(BODY, '# 제목\n\n첫 문단 웹\n\n둘째 문단', { ai: false })).status).toBe(200)
      expect((await merge('# 제목\n\n첫 문단 웹\n\n둘째 문단', '# 제목\n\n첫 문단 웹\n\n둘째 문단')).status).toBe(200)
      // 마지막에 실제로 바꾸는 AI 적용 — 같은 연결의 메시지는 순서대로 오므로, 이 표식이 도착했으면 앞의 두 적용이 보냈을 표식도 이미 왔다.
      expect((await merge('# 제목\n\n첫 문단 웹\n\n둘째 문단', '# 제목 AI\n\n첫 문단 웹\n\n둘째 문단')).status).toBe(200)
      await expect.poll(() => markersOn(b).length, ARRIVAL).toBe(1)
      expect(seen.size).toBe(1)
    })

    it('shows no marker when the apply store fails', async () => {
      await restartWithMarkerMs(2000)
      const a = connect('editor-token')
      const b = connect('editor2-token')
      await synced(a)
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      const seen = new Set<string>()
      b.provider.awareness!.on('change', () => markersOn(b).forEach((m) => seen.add(m.id)))
      api.failStores = true
      const res = await merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단')
      expect(res.status).toBe(200)
      expect(((await res.json()) as { persisted: boolean }).persisted).toBe(false)
      // a 의 awareness 가 b 에 닿았으면, 그보다 먼저 보냈을 서버 표식도 이미 닿았다(같은 소켓의 순서).
      api.failStores = false
      await flushThrough(a, b, 'after-failed-apply')
      expect(seen.size).toBe(0)
    })

    it('anchors the marker where the AI changed even if someone inserts above while the apply store is in flight', async () => {
      await restartWithMarkerMs(5000)
      const a = connect('editor-token')
      const b = connect('editor2-token')
      await synced(a)
      await synced(b)
      await expect.poll(() => api.stores.length, ARRIVAL).toBe(1)
      // 저장 응답을 붙잡는다 — 시간 지연(800ms) 대신, 아래 삽입이 서버에 닿을 때까지 적용 저장이 확실히 진행 중이게.
      api.holdStores()
      const attempts = api.storeAttempts
      const pending = merge(BODY, '# 제목\n\n첫 문단\n\n둘째 문단 AI')
      // 적용은 끝났고(서버 문서에 AI 글) 즉시 저장이 API 에 가 있는 동안 —
      await expect.poll(() => api.storeAttempts, ARRIVAL).toBeGreaterThan(attempts)
      expect(yDocToMarkdown(serverDoc()!)).toContain('둘째 문단 AI')
      // 다른 사람이 맨 앞에 문단을 넣는다(AI 가 바꾼 블록은 index 2 → 3).
      const para = new Y.XmlElement('paragraph')
      para.insert(0, [new Y.XmlText('맨 앞')])
      b.doc.getXmlFragment(FRAGMENT).insert(0, [para])
      await flushThrough(b, a, 'inserted-above')
      api.releaseStores()
      expect((await pending).status).toBe(200)
      await expect.poll(() => markersOn(a).length, ARRIVAL).toBe(1)
      const frag = a.doc.getXmlFragment(FRAGMENT)
      const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(markersOn(a)[0].anchor), a.doc)
      expect(abs?.type).toBe(frag)
      expect(abs?.index).toBe(3)
      expect((frag.get(3) as Y.XmlElement).toString()).toContain('둘째 문단 AI')
    })

    it("moves the same person's marker instead of stacking and keeps another person's", async () => {
      await restartWithMarkerMs(2000)
      const b = connect('editor2-token')
      await synced(b)
      expect((await merge(BODY, '# 제목 AI\n\n첫 문단\n\n둘째 문단')).status).toBe(200)
      expect((await merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단')).status).toBe(200)
      expect(
        (await merge(BODY, '# 제목\n\n첫 문단\n\n둘째 문단 AI2', { actor: { userId: 8, name: '이영희' } })).status,
      ).toBe(200)
      await expect.poll(() => markersOn(b).map((m) => m.name).sort(), ARRIVAL).toEqual(['양동희', '이영희'])
      // 같은 사람(5)의 표식은 최신 위치(첫 문단, index 1)로 옮겨졌다.
      const mine = markersOn(b).find((m) => m.userId === 5)!
      const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(mine.anchor), b.doc)
      expect(abs?.index).toBe(1)
    })

    it('does not fail, reload or linger when the document unloads before the marker expires', async () => {
      await restartWithMarkerMs(300)
      const errors: unknown[] = []
      const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(args))
      const onRejection = (e: unknown) => errors.push(e)
      process.on('unhandledRejection', onRejection)
      try {
        // 접속자 없는 문서 — 적용 후 바로 내려간다.
        expect((await merge(BODY, '# 제목\n\n첫 문단 AI\n\n둘째 문단')).status).toBe(200)
        await unloaded()
        // 내려간 문서의 표식 타이머는 그 자리에서 정리된다 — 문서를 붙잡지도, 프로세스를 붙잡지도 않는다.
        expect(board.pendingTimers()).toEqual([])
        expect(markerClock.pendingCount()).toBe(0) // 시계에 걸린 만료 타이머도 취소됐다
        expect(board.trackedDocs).toBe(0)
        // 만료 시각이 지나도 오류가 없고, 내려간 문서가 다시 올라오지도 않는다(타이머가 남았다면 여기서 내려간 문서에 표식을 고친다).
        markerClock.advance(300)
        expect(app.hocuspocus.documents.has(DOC)).toBe(false)
        expect(errors).toEqual([])
      } finally {
        errorSpy.mockRestore()
        process.off('unhandledRejection', onRejection)
      }
    })
  })

  describe('revalidate', () => {
    it('closes the socket of a user who lost access with 4403 and leaves other users connected', async () => {
      const a = connect('editor-token')
      const other = connect('editor2-token')
      await synced(a)
      await synced(other)
      // 멤버에서 제거 — 토큰은 유효, 판정은 404(확정된 권한 없음).
      api.token('editor-token', { userId: 5, name: '양동희', role: 'EDITOR', tenantId: TENANT, member: false })
      const res = await postInternal('/internal/docs/revalidate', { tenantId: TENANT, spaceId: 2, userId: 5 })
      expect(res.status).toBe(204)
      await expect.poll(() => a.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_FORBIDDEN.code)
      expect(a.disconnects.find((d) => d.code === CLOSE_FORBIDDEN.code)?.reason).toBe(CLOSE_FORBIDDEN.reason)
      // provider 는 재접속하지만 다시 판정에서 거부된다.
      await expect.poll(() => a.authFailures, ARRIVAL).toContain('forbidden')
      // 다른 사용자는 영향 없이 계속 편집·저장한다.
      expect(other.disconnects).toEqual([])
      typeAt(other.doc, 1, '계속 ')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('계속 첫 문단')
    })

    it('closes every connection that lost access to the listed pages with 4403 when no reason is given, and leaves other pages alone', async () => {
      // 사유 없는 재검증은 삭제인지 권한 회수인지 모른다(판정 404 는 둘 다) — 기존 권한 회수 코드(4403)로 닫는다.
      const a = connect('editor-token')
      const b = connect('editor2-token')
      const elsewhere = connect('editor-token', 'wiki-page:2')
      await synced(a)
      await synced(b)
      await synced(elsewhere)
      api.page(1, { tenantId: 99, body: BODY, version: 9 }) // 삭제 흉내 — 판정 404
      const res = await postInternal('/internal/docs/revalidate', { tenantId: TENANT, spaceId: 2, pageIds: [1] })
      expect(res.status).toBe(204)
      await expect.poll(() => a.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_FORBIDDEN.code)
      await expect.poll(() => b.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_FORBIDDEN.code)
      expect(elsewhere.disconnects).toEqual([])
      expect(elsewhere.provider.isSynced).toBe(true)
    })

    it('closes connections to a deleted page with 4404 when the API says the page was deleted', async () => {
      const a = connect('editor-token')
      const b = connect('editor2-token')
      const elsewhere = connect('editor-token', 'wiki-page:2')
      await synced(a)
      await synced(b)
      await synced(elsewhere)
      api.page(1, { tenantId: 99, body: BODY, version: 9 }) // 삭제 흉내 — 판정 404
      const res = await postInternal('/internal/docs/revalidate', { tenantId: TENANT, spaceId: 2, pageIds: [1], reason: 'deleted' })
      expect(res.status).toBe(204)
      await expect.poll(() => a.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_DELETED.code)
      await expect.poll(() => b.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_DELETED.code)
      expect(a.disconnects.find((d) => d.code === CLOSE_DELETED.code)?.reason).toBe(CLOSE_DELETED.reason)
      // 삭제는 권한 회수(4403)로 알리지 않는다 — 웹이 "삭제되었습니다"와 "권한 없음"을 가른다.
      expect(a.disconnects.map((d) => d.code)).not.toContain(CLOSE_FORBIDDEN.code)
      expect(elsewhere.disconnects).toEqual([])
    })

    it('keeps a connection that still has access even when told the page was deleted', async () => {
      // 늦게 도착한 재검증·같은 번호의 다른 문서 — 사유만 믿고 끊지 않고 재판정 결과를 따른다.
      const a = connect('editor-token')
      await synced(a)
      const res = await postInternal('/internal/docs/revalidate', { tenantId: TENANT, pageIds: [1], reason: 'deleted' })
      expect(res.status).toBe(204)
      typeAt(a.doc, 1, '그대로 ')
      await expect.poll(() => yDocToMarkdown(serverDoc()!), ARRIVAL).toContain('그대로 첫 문단')
      expect(a.disconnects).toEqual([])
    })

    it('treats an unknown revalidate reason as no reason and still closes connections that lost access with 4403', async () => {
      // 버전이 섞인 배포(새 API·옛 동기화 서버) — 모르는 사유로 요청 전체를 400 으로 거절하면 접근을 잃은 연결이 열린 채 남는다.
      const a = connect('editor-token')
      await synced(a)
      api.page(1, { tenantId: 99, body: BODY, version: 9 }) // 접근 상실 흉내 — 판정 404
      const res = await postInternal('/internal/docs/revalidate', { tenantId: TENANT, pageIds: [1], reason: 'moved' })
      expect(res.status).toBe(204)
      await expect.poll(() => a.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_FORBIDDEN.code)
      expect(a.disconnects.map((d) => d.code)).not.toContain(CLOSE_DELETED.code)
    })

    it('ignores a non-boolean sharedOnly and still revalidates member connections (fail-safe)', async () => {
      // 모르는 값으로 대상을 좁히면 접근을 잃은 연결이 열린 채 남는다 — 모든 연결을 다시 판정한다(WP-579).
      const a = connect('editor-token')
      await synced(a)
      api.page(1, { tenantId: 99, body: BODY, version: 9 }) // 접근 상실 흉내 — 판정 404
      const res = await postInternal('/internal/docs/revalidate', { tenantId: TENANT, pageIds: [1], sharedOnly: 'yes' })
      expect(res.status).toBe(204)
      await expect.poll(() => a.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_FORBIDDEN.code)
    })

    it('closes with 4401 (not 4403) when the stored token is rejected (401), so the client refreshes and reconnects', async () => {
      const a = connect('editor-token')
      const other = connect('editor2-token')
      await synced(a)
      await synced(other)
      // JWT 만료 흉내 — 실 API 는 만료 토큰을 인증 필터에서 401 로 막는다. 권한을 잃은 것이 아니다.
      api.token('editor-token', null)
      const res = await postInternal('/internal/docs/revalidate', { tenantId: TENANT, spaceId: 2, userId: 5 })
      expect(res.status).toBe(204)
      await expect.poll(() => a.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_TOKEN_EXPIRED.code)
      expect(a.disconnects.find((d) => d.code === CLOSE_TOKEN_EXPIRED.code)?.reason).toBe(CLOSE_TOKEN_EXPIRED.reason)
      expect(a.disconnects.map((d) => d.code)).not.toContain(CLOSE_FORBIDDEN.code)
      expect(a.disconnects.map((d) => d.reason)).not.toContain(CLOSE_FORBIDDEN.reason)
      // 같은(낡은) 토큰으로 재접속하면 거절 사유도 권한 없음이 아니라 만료다 — 웹은 토큰을 갱신해 다시 붙는다.
      await expect.poll(() => a.authFailures, ARRIVAL).toContain('token-expired')
      expect(a.authFailures).not.toContain('forbidden')
      expect(other.disconnects).toEqual([])
    })

    it('switches a downgraded editor to read-only without closing, and drops its later updates', async () => {
      const a = connect('editor-token')
      const observer = connect('editor2-token')
      await synced(a)
      await synced(observer)
      api.token('editor-token', { userId: 5, name: '양동희', role: 'VIEWER', tenantId: TENANT })
      const res = await postInternal('/internal/docs/revalidate', { tenantId: TENANT, pageIds: [1] })
      expect(res.status).toBe(204)
      // 웹이 편집을 막도록 역할 변경을 알린다.
      expect(a.statelessMessages.map((m) => JSON.parse(m))).toContainEqual({ type: COLLAB_ROLE_CHANGED_TYPE, role: 'VIEWER' })
      typeAt(a.doc, 1, '강등 후 입력 ')
      await flushThrough(a, observer, 'after-downgrade')
      expect(yDocToMarkdown(serverDoc()!)).toBe(BODY)
      expect(yDocToMarkdown(observer.doc)).toBe(BODY)
      expect(a.provider.unsyncedChanges).toBeGreaterThan(0)
      expect(a.disconnects).toEqual([])
      // 다른 편집자는 영향 없음.
      expect(observer.statelessMessages).toEqual([])
      typeAt(observer.doc, 2, '정상 ')
      await expect.poll(() => yDocToMarkdown(a.doc), ARRIVAL).toContain('정상 둘째 문단')
    })

    it('leaves an editor who keeps access untouched', async () => {
      const a = connect('editor-token')
      const observer = connect('editor2-token')
      await synced(a)
      await synced(observer)
      const res = await postInternal('/internal/docs/revalidate', { tenantId: TENANT, spaceId: 2, userId: 5 })
      expect(res.status).toBe(204)
      typeAt(a.doc, 1, '그대로 ')
      await expect.poll(() => yDocToMarkdown(observer.doc), ARRIVAL).toContain('그대로 첫 문단')
      expect(a.disconnects).toEqual([])
      expect(a.statelessMessages).toEqual([])
    })

    it('only re-checks connections of the requested tenant, space and user', async () => {
      const a = connect('editor-token')
      const b = connect('editor2-token')
      await synced(a)
      await synced(b)
      api.token('editor-token', { userId: 5, name: '양동희', role: 'EDITOR', tenantId: TENANT, member: false })
      api.token('editor2-token', { userId: 8, name: '이영희', role: 'EDITOR', tenantId: TENANT, member: false })
      const before = api.accessCalls.length
      // 다른 테넌트·다른 스페이스·다른 사용자 — 어느 연결도 대상이 아니다.
      for (const body of [
        { tenantId: 99, spaceId: 2 },
        { tenantId: TENANT, spaceId: 3 },
        { tenantId: TENANT, spaceId: 2, userId: 123 },
        { tenantId: TENANT, pageIds: [2] },
      ]) {
        expect((await postInternal('/internal/docs/revalidate', body)).status).toBe(204)
      }
      expect(api.accessCalls.length).toBe(before)
      // userId 지정 → 그 사용자만.
      await postInternal('/internal/docs/revalidate', { tenantId: TENANT, spaceId: 2, userId: 8 })
      await expect.poll(() => b.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_FORBIDDEN.code)
      expect(a.disconnects).toEqual([])
    })

    it('re-checks every connection of the user in the tenant regardless of space when only userId is given (WP-420 membership suspension)', async () => {
      // 워크스페이스 멤버십 정지 — API 는 스페이스를 모르고 tenantId+userId 만 보낸다. 정지된 멤버십의 JWT 는 collab-access 401 이다.
      api.page(2, { tenantId: TENANT, body: '다른 노트', version: 1, spaceId: 3 }) // 다른 스페이스의 문서도 대상이어야 한다
      const a = connect('editor-token')
      const elsewhere = connect('editor-token', 'wiki-page:2')
      const other = connect('editor2-token')
      await synced(a)
      await synced(elsewhere)
      await synced(other)
      api.token('editor-token', null)
      // 다른 테넌트의 같은 사용자 요청은 대상이 없다.
      const before = api.accessCalls.length
      expect((await postInternal('/internal/docs/revalidate', { tenantId: 99, userId: 5 })).status).toBe(204)
      expect(api.accessCalls.length).toBe(before)
      const res = await postInternal('/internal/docs/revalidate', { tenantId: TENANT, userId: 5 })
      expect(res.status).toBe(204)
      // 그 사용자의 모든 문서 연결이 토큰 만료 경로(4401)로 닫힌다 — 웹이 갱신을 시도하고 정지된 워크스페이스에서 빠진다.
      await expect.poll(() => a.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_TOKEN_EXPIRED.code)
      await expect.poll(() => elsewhere.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_TOKEN_EXPIRED.code)
      // 다른 사용자는 영향 없음.
      expect(other.disconnects).toEqual([])
    })

    it('follows a page moved to another space — a later revalidate scoped to the new space reaches the connection (WP-988)', async () => {
      const a = connect('editor-token')
      await synced(a)
      // 페이지를 스페이스 2 → 3 으로 옮김 — API 가 옮긴 페이지들로 재검증을 부르고, 새 판정은 스페이스 3 이다(여전히 멤버라 연결 유지).
      api.page(1, { tenantId: TENANT, body: BODY, version: 1, spaceId: 3 })
      expect((await postInternal('/internal/docs/revalidate', { tenantId: TENANT, pageIds: [1] })).status).toBe(204)
      expect(a.disconnects).toEqual([])
      // 그 뒤 새 스페이스에서 멤버 제거 — 스페이스 3 기준 재검증이 이 연결을 찾아 닫아야 한다.
      api.token('editor-token', { userId: 5, name: '양동희', role: 'EDITOR', tenantId: TENANT, member: false })
      expect((await postInternal('/internal/docs/revalidate', { tenantId: TENANT, spaceId: 3, userId: 5 })).status).toBe(204)
      await expect.poll(() => a.disconnects.map((d) => d.code), ARRIVAL).toContain(CLOSE_FORBIDDEN.code)
    })

    it('keeps connections when the access check itself fails (API error)', async () => {
      const a = connect('editor-token')
      const observer = connect('editor2-token')
      await synced(a)
      await synced(observer)
      authThrows = true
      const res = await postInternal('/internal/docs/revalidate', { tenantId: TENANT, spaceId: 2, userId: 5 })
      // 판정 불가는 API 가 재시도·로그할 수 있게 503 — 연결은 유지(일시 장애로 모두를 끊지 않음).
      expect(res.status).toBe(503)
      authThrows = false
      typeAt(a.doc, 1, '유지 ')
      await expect.poll(() => yDocToMarkdown(observer.doc), ARRIVAL).toContain('유지 첫 문단')
      expect(a.disconnects).toEqual([])
    })
  })
})
