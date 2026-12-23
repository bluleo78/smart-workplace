// 메일 계정 CRUD + 연결 테스트 API. baseURL '/api/v1' 가 client 에 포함되어 있어 경로는 상대로 작성.
import type {
  ConnectionTestResult,
  MailAccountRequest,
  MailAccountResponse,
  MailNotifyMode,
} from '../types/mailAccount';
import { client } from './client';

// baseURL 은 '/api/v1' 이므로 여기선 '/mail/accounts' 만 쓴다.
export async function listMailAccounts(): Promise<MailAccountResponse[]> {
  const { data } = await client.get<MailAccountResponse[]>('/mail/accounts');
  return data;
}

export async function createMailAccount(
  body: MailAccountRequest,
): Promise<MailAccountResponse> {
  const { data } = await client.post<MailAccountResponse>('/mail/accounts', body);
  return data;
}

export async function updateMailAccount(
  id: number,
  body: MailAccountRequest,
): Promise<MailAccountResponse> {
  const { data } = await client.put<MailAccountResponse>(`/mail/accounts/${id}`, body);
  return data;
}

export async function deleteMailAccount(id: number): Promise<void> {
  await client.delete(`/mail/accounts/${id}`);
}

export async function testMailConnection(
  body: MailAccountRequest,
): Promise<ConnectionTestResult> {
  const { data } = await client.post<ConnectionTestResult>('/mail/accounts/test', body);
  return data;
}

/**
 * M365 Graph OAuth 인가 URL을 인증된 axios로 조회한다(C1 수정).
 *
 * 기존 window.location.href = '/start' top-level 이동은 Bearer 헤더를 실을 수 없어
 * @AuthenticationPrincipal userId가 null → NPE 500. 대신 axios로 받고 location.href 이동.
 */
export async function getM365AuthorizeUrl(opts?: { sharepoint?: boolean; sharepointWrite?: boolean }): Promise<string> {
  // 고른 것만 쿼리로 보낸다 — sharepoint 는 드라이브(SharePoint) 읽기 범위(WP-2992),
  // sharepointWrite 는 거기에 업로드용 쓰기 범위까지 요청한다(서버가 읽기를 포함한다, WP-3310).
  const { data } = await client.get<{ authorizeUrl: string }>('/mail/oauth/m365/start', { params: opts });
  return data.authorizeUrl;
}

/**
 * 메일 계정 추가 기본 공급자 판단(WP-879) — preferred=워크스페이스가 Microsoft 로그인을 켰고 메일용 M365 앱도 설정돼
 * Outlook(Microsoft 365)을 미리 골라 둘지.
 */
export async function getM365MailStatus(): Promise<{ preferred: boolean }> {
  const { data } = await client.get<{ preferred: boolean }>('/mail/oauth/m365/status');
  return data;
}

/**
 * 팝업 콜백 페이지가 AAD 인가 코드를 백엔드로 중계한다. 로그인한 본인이 발급받은 state 만 받는다(WP-1289) — 팝업은
 * 메모리 토큰이 없어도 첫 401 에서 인터셉터가 refresh 쿠키로 토큰을 받아 다시 보낸다. 남의 state 면 403.
 * 성공 200 {connected:true}, 실패 시 axios 가 4xx 로 throw.
 */
export async function completeM365OAuth(body: {
  code: string
  state: string
}): Promise<{ connected: boolean }> {
  const { data } = await client.post<{ connected: boolean }>(
    '/mail/oauth/m365/complete',
    body,
  )
  return data
}

/** 사용자의 모든 활성 메일 계정에 개인 비서 사용 여부를 일괄 설정한다(전역 토글). */
export async function setMailAiEnabled(aiEnabled: boolean): Promise<void> {
  await client.patch('/mail/accounts/ai-enabled', { aiEnabled });
}

// 기존 계정 연결 테스트 — 비밀번호 미입력 시 서버가 저장된 비밀번호로 폴백(#448).
export async function testMailConnectionForAccount(
  id: number,
  body: MailAccountRequest,
): Promise<ConnectionTestResult> {
  const { data } = await client.post<ConnectionTestResult>(
    `/mail/accounts/${id}/test`,
    body,
  );
  return data;
}

/** 한 계정의 새 메일 알림 범위를 바꾼다(WP-1740) — 서버는 204, 본인 활성 계정이 아니면 404. */
export async function setMailNotifyMode(id: number, notifyMode: MailNotifyMode): Promise<void> {
  await client.patch(`/mail/accounts/${id}/notify-mode`, { notifyMode });
}
