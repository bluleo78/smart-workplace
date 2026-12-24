// src/api/push.ts
// Web Push REST 호출. 구독은 사용자 단위(테넌트 무관) API. 종류별 설정은 알림 설정 API(notificationSettings.ts, WP-913)로 옮겼다.
import type { PushConfig } from '../types/push'
import { client } from './client'

// signal 은 로그아웃이 나가 있는 요청을 끊는 데 쓴다 (WP-3461).
export const pushApi = {
  config: (signal?: AbortSignal) => client.get<PushConfig>('/push/config', { signal }).then((r) => r.data),
  subscribe: (json: PushSubscriptionJSON, signal?: AbortSignal) =>
    client.post<void>('/push/subscriptions', { endpoint: json.endpoint, keys: json.keys }, { signal }).then(() => undefined),
  unsubscribe: (endpoint: string, signal?: AbortSignal) =>
    client.delete<void>('/push/subscriptions', { data: { endpoint }, signal }).then(() => undefined),
}
