import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { authApi } from '../api/auth';
import { getAccessToken, setAccessToken } from '../api/client';
import { usersApi } from '../api/users';
import {
  NO_WORKSPACE_MESSAGE,
  readActiveTenant,
  takeTenantChanged,
  TENANT_LOST_SELECT_MESSAGE,
  TENANT_SWITCHED_MESSAGE,
  tenantClaimOf,
  userIdClaimOf,
  writeActiveTenant,
} from '../lib/activeTenant';
import { clearStarterStorage } from '../lib/ai/starterStorage';
import { isTransientRequestError } from '../lib/api-error';
import { emitIdentityChange } from '../lib/auth/identityChange';
import { AUTH_FLAG_KEY } from '../lib/auth/sessionFlag';
import { markInitialRefreshSettled } from '../lib/authBoot';
import { clearIssueBodyDrafts } from '../lib/issueBodyDraft';
import { clearCommentDrafts } from '../lib/issueCommentDraft';
import { beginPushLogout } from '../lib/push/subscription';
import type { LoginFormData, SignupFormData } from '../lib/validations/auth';
import { withTimeout } from '../lib/withTimeout';
import { clearWorkflowDraftSessions, invalidateWorkflowDraftSessions } from '../lib/workflowDraftSessions';
import type { Membership, UserResponse } from '../types/auth';
import type { RoleResponse } from '../types/role';
import type { UserDetailResponse } from '../types/user';
import { AuthContext } from './auth-context-value';
import { startInitialCalendarPrefetch } from './initialCalendarPrefetch';
import { startInitialContactsPrefetch } from './initialContactsPrefetch';
import { startInitialProjectsPrefetch } from './initialProjectsPrefetch';
import { startInitialAiTasksPrefetch } from './useInitialAiTasksPrefetch';
import { startInitialHomePrefetch } from './useInitialHomePrefetch';
import { startInitialIssuePrefetch } from './useInitialIssuePrefetch';
import { startInitialMailPrefetch } from './useInitialMailPrefetch';

/**
 * 캘린더 미리 요청을 사용자 상태 반영 전에 기다리는 상한(ms) (WP-3236).
 * 데이터 없는 첫 마운트 뒤 다시 그리기를 없앤다 — 실측 CPU 12배 2.99→2.25초·4배 0.95→0.73초.
 * 상한을 두는 이유: 느린 망·멈춘 API 에서 앱 셸(사용자 상태 의존)이 미리 요청 때문에 늦어지지 않게 하려는 것.
 */
const CALENDAR_PREFETCH_WAIT_MS = 600;

// React StrictMode(dev)에서 useEffect가 두 번 실행되어 refresh API가 중복 호출되는 것을 방지.
// 동시 호출 시 동일한 Promise를 반환하여 실제 HTTP 요청은 한 번만 발생한다.
let pendingRefresh: Promise<{ data: { accessToken: string } }> | null = null;
function deduplicatedRefresh() {
  if (!pendingRefresh) {
    pendingRefresh = authApi.refresh().finally(() => { pendingRefresh = null; });
  }
  return pendingRefresh;
}

/**
 * 로그아웃 때 이 기기에서 지울 사용자 데이터 — 같은 기기의 다음 사용자에게 보이지 않게 한다.
 * 로그아웃은 이것을 기다리기 전과 끝날 때 두 번 부른다. 목록을 한곳에 두어, 새 저장값을 한쪽에만 더하는 일을 막는다(WP-3687).
 */
function clearDeviceUserData() {
  clearWorkflowDraftSessions();
  // WP-139: 빈 AI 대화 추천(사용자별).
  clearStarterStorage();
  // WP-699: 저장 안 한 이슈 본문 초안.
  clearIssueBodyDrafts();
  // WP-3472: 등록하지 않은 코멘트 초안과 보내지 않은 채널·DM 글.
  clearCommentDrafts();
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserResponse | null>(null);
  const [roles, setRoles] = useState<RoleResponse[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [activeTenant, setActiveTenant] = useState<Membership | null>(null);
  const [tenantOptions, setTenantOptions] = useState<Membership[] | null>(null);
  // 로그인/선택 화면에 띄울 세션 안내(워크스페이스 상실·무소속). LoginPage 와 WorkspaceSelectCard 가 표시한다.
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  // 세션 확인 일시 실패(WP-859) — 세션은 지우지 않고 다시 시도를 기다린다. authAttempt 를 올리면 세션 확인을 다시 돈다.
  const [connectionError, setConnectionError] = useState(false);
  const [authAttempt, setAuthAttempt] = useState(0);

  const isAuthenticated = user !== null;

  // 화면 데이터 캐시(TanStack Query) — 쿼리 키에 사용자가 없어, 로그아웃 뒤 같은 탭에서 다른 사람이 로그인하면 앞 사용자의 목록·수치가
  // 유지 시간 동안 그대로 그려졌다(WP-700). 세션이 끝나거나 새 세션을 시작할 때 비운다. 워크스페이스 전환은 전체 리로드라 따로 비우지 않는다.
  const queryClient = useQueryClient();

  const fetchUserWithRoles = useCallback(async (beforeApply?: (detail: UserDetailResponse) => Promise<void> | void) => {
    const { data: userDetail } = await usersApi.getMe();
    // 사용자 상태를 넣기 전에 부른다 — setUser 가 일으키는 앱 셸 렌더(CPU 4배에서 수백 ms)보다 먼저 미리 요청을 내보내기 위해서다(WP-3236).
    if (beforeApply) {
      // 미리 요청은 첫 그리기를 당기는 최적화일 뿐이다 — 그 안의 오류(저장된 보기 읽기 등의 동기 throw·정리 단계 실패)가
      // 세션 복원 실패로 번져 로그아웃되지 않게 여기서 삼킨다(WP-3236 자체 리뷰).
      let pending: Promise<void> | void = undefined;
      try {
        pending = beforeApply(userDetail);
      } catch {
        // 위 주석대로 미리 요청의 동기 오류는 삼키고 그대로 진행한다.
      }
      // 미리 요청을 보냈을 때만(pending 이 있을 때) 양보·기다림을 한다 — 보내지 않은 첫 진입(홈·이슈·메일 등)은 바로 그린다.
      if (pending) {
        // WP-3236 리뷰 후속: 양보(setTimeout) 동안 pending 이 reject 되면 처리기가 아직 없어 처리 안 된 reject(unhandledrejection)가 된다 —
        // 받자마자 실패를 삼키는 처리기를 붙인 promise 를 만들고, 양보 뒤에는 그것을 기다린다.
        const settled = pending.catch(() => undefined);
        // axios 는 요청 인터셉터를 promise 사슬로 돌려 실제 전송이 몇 마이크로태스크 뒤다 — 바로 setUser 하면 그 렌더가 먼저 돌아
        // 전송이 렌더 뒤로 밀린다(CPU 4배에서 약 0.5s). 한 작업 양보해 미리 요청이 나간 뒤에 상태를 넣는다.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        // 끝나길 최대 CALENDAR_PREFETCH_WAIT_MS 기다린다 — 상한이 지나면 그대로, 실패는 settled 가 이미 삼켰다(페이지가 마운트 뒤 다시 조회).
        await withTimeout(settled, CALENDAR_PREFETCH_WAIT_MS);
      }
    }
    const userResponse: UserResponse = {
      id: userDetail.id,
      username: userDetail.username,
      email: userDetail.email,
      name: userDetail.name,
      isActive: userDetail.isActive,
      createdAt: userDetail.createdAt,
      kind: userDetail.kind,
      aiAvailable: userDetail.aiAvailable,
      hasPassword: userDetail.hasPassword,
      // 아바타 주소(WP-1222) — 필드가 없는 옛 서버 응답도 「기본 아바타」로 읽는다.
      avatarUrl: userDetail.avatarUrl ?? null,
    };
    setUser(userResponse);
    setRoles(userDetail.roles);
    return userDetail;
  }, []);

  useEffect(() => {
    let ignore = false;

    /**
     * tenant-less(또는 토큰의 테넌트를 선택 가능 목록에서 찾지 못함) — 사용자·역할은 테넌트 RLS 아래라 로드하지 않고, 선택 가능한
     * 워크스페이스로 선택 카드를 띄운다(ProtectedRoute → /login → WorkspaceSelectCard). 하나도 없으면 refresh 쿠키를 서버에서
     * 폐기(logout, 실패 무시)하고 세션을 정리해 로그인 폼에 무소속 안내를 띄운다.
     * @param tenantChanged 직전 탭이 테넌트 변경으로 리로드했는가 — 그렇다면 선택 카드에 이유를 알린다.
     */
    const toSelection = async (memberships: Membership[], tenantChanged: boolean) => {
      writeActiveTenant(null);
      setActiveTenant(null);
      if (memberships.length === 0) {
        await authApi.logout().catch(() => {});
        if (ignore) return;
        setAccessToken(null);
        localStorage.removeItem(AUTH_FLAG_KEY);
        setAuthNotice(NO_WORKSPACE_MESSAGE);
        return;
      }
      if (tenantChanged) setAuthNotice(TENANT_LOST_SELECT_MESSAGE);
      setTenantOptions(memberships);
    };

    const initAuth = async () => {
      if (!localStorage.getItem(AUTH_FLAG_KEY)) {
        // WP-2087: refresh 를 하지 않는 경로 — 첫 주소 청크 미리 받기가 기다릴 이유가 없으니 바로 신호한다.
        markInitialRefreshSettled();
        setIsLoading(false);
        return;
      }

      try {
        const { data: tokens } = await deduplicatedRefresh();
        if (ignore) return;
        setAccessToken(tokens.accessToken);
        // refresh 는 보통 tenant 클레임을 보존하지만, 쓰던 테넌트를 더는 쓸 수 없으면 서버가 로그인과 같은 규칙으로 다시 고른다
        // (WP-341 후속): 남은 소속 1개 → 그 테넌트 토큰, 그 외 → tenant-less. 새 토큰 기준으로 활성 테넌트를 맞춘다.
        // 직전 탭이 테넌트 변경으로 리로드했다면 1회성 표시가 남아 있다 — 결과에 맞는 안내를 한 번만 보여 준다.
        const tenantChanged = takeTenantChanged();
        const stored = readActiveTenant();
        const claim = tenantClaimOf(tokens.accessToken);
        // WP-3215: 캘린더 미리 요청에 쓸 활성 테넌트 id — 이어 갈 테넌트가 정해진 갈래에서만 채운다(보관값 없음·선택 경로는 비워 둔다).
        let prefetchTenantId: number | undefined;

        if (claim !== undefined && claim !== stored?.tenantId) {
          // 보관값과 다른 테넌트(또는 tenant-less) — 멤버십 목록을 한 번 받아, 토큰의 테넌트가 목록에 있으면 그 테넌트로 이어 가고
          // (표시용 이름·슬러그는 목록에서), tenant-less 이거나 목록에 없으면(경합 등) 선택 경로로 보낸다.
          const { data: memberships } = await authApi.memberships();
          const next = claim == null ? undefined : memberships.find((m) => m.tenantId === claim);
          if (ignore) return;
          // WP-2116: 이어 갈 테넌트가 있을 때만 미리 받기를 허용한다(없으면 워크스페이스 선택으로 가 이슈 청크가 필요 없다).
          // ignore 확인 뒤에서 보낸다 — 무시된 실행(StrictMode 첫 실행은 위 refresh 직후 확인에서 이미 끝난다, memberships 도중
          // 언마운트)은 그 결과가 화면에 쓰이지 않으므로 신호도 내지 않는다. 살아 있는 실행이 같은 결과로 신호한다.
          markInitialRefreshSettled(!!next);
          if (!next) {
            await toSelection(memberships, tenantChanged);
            return;
          }
          writeActiveTenant(next);
          setActiveTenant(next);
          prefetchTenantId = next.tenantId;
        } else {
          // 같은 테넌트(또는 판독 불가 토큰) — 보관된 활성 테넌트를 복원한다.
          // WP-2087: refresh 가 끝났다 — 첫 주소 청크 미리 받기를 시작해도 된다. HTTP/1.1 에서 183개 청크가 refresh 를
          // 줄 세워 상세 요청이 FCP 뒤 803ms 였던 것을 피하려 미리 받기를 refresh 뒤로 미뤘다(authBoot).
          // 신호는 다음 작업으로 미뤄 돌므로, 아래 같은 동기 구간에서 나가는 users/me·상세 요청이 청크보다 먼저 나간다.
          markInitialRefreshSettled();
          setActiveTenant(stored);
          // WP-2087: 보관된 활성 테넌트가 있고 토큰이 그것과 같거나 판독 불가일 때만 이슈 상세를 users/me 보다 먼저(병렬로) 미리 요청한다.
          // 보관값이 없으면(tenant-less 토큰 등) 테넌트 밖 데이터를 캐시에 넣거나 이어지지 않을 세션을 위해 요청하게 되니 건너뛴다 —
          // 그 경우는 AppLayout 훅이 나중에 커버한다. 위 분기(토큰의 테넌트가 보관값과 다름)도 워크스페이스 선택·테넌트 변경으로 끝날 수 있어 같다.
          // WP-3220: 첫 주소가 홈(/)이면 대시보드 레이아웃·알림 목록 첫 쪽도 같은 조건(보관 테넌트가 있고 토큰이 같을 때만)으로 users/me 와 병렬 요청한다.
          // WP-3217: 연락처 목록(/contacts)도 같은 까닭·같은 조건으로 미리 요청한다(보관 테넌트 없으면 테넌트 밖 데이터).
          if (stored) {
            startInitialIssuePrefetch(queryClient);
            startInitialHomePrefetch(queryClient);
            // WP-3320: 외부 보기의 정렬 저장값은 사용자별이라 토큰의 sub 로 주인을 넘긴다(읽을 수 없으면 외부 보기만 건너뛴다).
            const userId = userIdClaimOf(tokens.accessToken);
            startInitialContactsPrefetch(queryClient, window.location, userId ? { userId, tenantId: stored.tenantId } : undefined);
            // WP-3212: 첫 주소가 메일 받은편지함이면 계정·설정·목록도 같은 시점에 미리 요청한다.
            startInitialMailPrefetch(queryClient);
            startInitialAiTasksPrefetch(queryClient, window.location, stored.tenantId); // WP-3218: AI 위임 작업 첫 주소면 목록·건수도 병렬 요청(해당 주소가 아니면 무동작)
            // WP-3204: 첫 주소가 /projects 면 내 프로젝트 목록도 같은 조건으로 users/me 와 병렬 요청한다.
            startInitialProjectsPrefetch(queryClient);
          }
          prefetchTenantId = stored?.tenantId;
        }
        // WP-3215: 첫 주소가 /calendar 면 users/me 로 사용자 id 를 안 직후 tags·events·holidays 를 페이지와 같은 키로 미리 요청한다.
        // 쿼리 키·마지막 보기 저장소가 사용자·테넌트 단위라 둘이 확정된 뒤에만 보낸다 — users/me 실패(catch)·ignore·선택 경로는 보내지 않는다.
        // 정적 import 로 둔다 — 동적 import 는 4배 CPU 에서 청크가 메인 스레드를 기다려 미리 요청이 페이지 렌더 무렵(2.9s)까지 밀렸다(실측).
        // 첫 번들이 약 6KB 커지는 대신 조회를 users/me 직후(약 1s 앞)로 당긴다. 주소 판정은 startInitialCalendarPrefetch 안에서 한다.
        // WP-3236: setUser 뒤(await 이어 받기)에서 보내면 사용자 상태가 일으킨 앱 셸 렌더가 먼저 돌아 요청이 약 0.5s 밀렸다 —
        // 응답 처리 직후·상태 넣기 전에 보내고, 끝나길 최대 600ms 기다린 뒤 상태를 넣어 페이지 첫 마운트가 캐시 데이터와 함께 한 번에 그려지게 한다.
        const tenantForPrefetch = prefetchTenantId;
        await fetchUserWithRoles((detail) => {
          if (ignore || tenantForPrefetch === undefined) return;
          return startInitialCalendarPrefetch(queryClient, { userId: detail.id, tenantId: tenantForPrefetch });
        });
        if (ignore) return;
        // 테넌트 변경 리로드 후 다른 워크스페이스로 진입했으면 한 번 알린다.
        if (tenantChanged) toast.info(TENANT_SWITCHED_MESSAGE);
      } catch (e) {
        // WP-2087: refresh 실패도 끝남이다(ignore 여부와 무관 — 뒤 신호는 무시되니 재실행에도 안전, 다만 false 뒤 true 는 되살린다).
        // WP-2116: 일시 오류(다시 시도 화면)·거절(로그인 화면) 모두 이슈 화면으로 이어지지 않으므로 미리 받기는 건너뛴다(false). 다시 시도가 성공하면 그 refresh 의 true 신호가 미리 받기를 되살린다.
        markInitialRefreshSettled(false);
        if (ignore) return;
        setAccessToken(null);
        // 일시 오류(배포 중 502·서버 500·네트워크 끊김)는 세션이 살아 있을 수 있다 — 세션 표시(hasSession)·활성 테넌트를 남기고
        // 다시 시도를 보인다(WP-859). 지우면 다음 로드부터 refresh 를 아예 시도하지 않아 서버가 돌아와도 로그인 화면에 머문다.
        if (isTransientRequestError(e)) {
          setConnectionError(true);
          return;
        }
        // 거절(401·403 — 만료·테넌트 정지 등) → 세션·활성테넌트 정리 후 로그인으로.
        localStorage.removeItem(AUTH_FLAG_KEY);
        writeActiveTenant(null);
        setActiveTenant(null);
      } finally {
        if (!ignore) setIsLoading(false);
      }
    };

    initAuth();
    return () => { ignore = true; };
  }, [fetchUserWithRoles, authAttempt, queryClient]);

  // 세션 확인 다시 시도 — 로딩으로 되돌리고 initAuth 를 다시 돌린다(authAttempt 가 effect 를 다시 실행).
  const retryAuth = useCallback(() => {
    setConnectionError(false);
    setIsLoading(true);
    setAuthAttempt((n) => n + 1);
  }, []);

  const login = useCallback(async (data: LoginFormData) => {
    // 재로그인 시 이전 다중소속 선택지·세션 안내가 잔류하지 않도록 초기화
    setTenantOptions(null);
    setAuthNotice(null);
    // 로그아웃 없이 세션이 끝난 뒤(만료 등) 다른 사람이 로그인해도 앞 사용자의 화면 데이터가 남지 않게(WP-700).
    queryClient.clear();
    const { data: res } = await authApi.login(data);
    const memberships = res.memberships ?? [];

    if (memberships.length === 0) {
      // 소속 워크스페이스 없음 — 인증 미완료 처리.
      throw new Error('NO_WORKSPACE');
    }

    // WP-1534: 새 토큰을 깔기 전에 이전 신원에 묶인 작업(업로드 큐 등)을 동기로 끊는다 — 남은 파일이 새 토큰으로 나가지 않게.
    invalidateWorkflowDraftSessions();
    emitIdentityChange();
    setAccessToken(res.accessToken);

    if (memberships.length > 1) {
      // 다중소속 — tenant-less 토큰. roles RLS 때문에 user/roles 는 선택 후 로드.
      // hasSession 도 선택 전까지 설정하지 않는다(미선택 채 새로고침 시 로그인으로).
      setTenantOptions(memberships);
      return;
    }

    // 단일소속 — 백엔드가 이미 tenant-scoped 토큰 발급. 활성 테넌트 보관 후 진입.
    const only = memberships[0];
    writeActiveTenant(only);
    setActiveTenant(only);
    localStorage.setItem(AUTH_FLAG_KEY, 'true');
    try {
      await fetchUserWithRoles();
    } catch (e) {
      // user/roles 로드 실패 시 부분 상태(hasSession/activeTenant)를 되돌려 init 과 대칭 유지
      writeActiveTenant(null);
      setActiveTenant(null);
      localStorage.removeItem(AUTH_FLAG_KEY);
      throw e;
    }
  }, [fetchUserWithRoles, queryClient]);

  const selectTenant = useCallback(async (membership: Membership, redirectTo = '/') => {
    // tenant-scoped 토큰 재발급(refresh 쿠키도 tenant-scoped 로 세팅됨).
    const { data: token } = await authApi.selectTenant(membership.tenantId);
    // WP-1534: 다른 테넌트 토큰을 깔기 전에 이전 신원에 묶인 작업을 끊는다(리로드 전 틈에 새 토큰으로 나가지 않게).
    invalidateWorkflowDraftSessions();
    emitIdentityChange();
    setAccessToken(token.accessToken);
    writeActiveTenant(membership);
    localStorage.setItem(AUTH_FLAG_KEY, 'true');
    // 캐시(React Query/Context)를 새 테넌트로 깨끗이 초기화하기 위해 전체 리로드 — 알림 탭 이동은 원래 목적지로.
    window.location.assign(redirectTo);
  }, []);

  // WP-48 SSO 완료 — 콜백이 심어 둔 refresh 쿠키로 세션을 받는다. 서버가 SSO 켜진 워크스페이스 1개면 이미 자동 선택했으므로
  // 멤버십 수로 분기: 1개 → 바로 진입, 여러 개 → 선택 카드, 0개 → 세션 정리.
  const completeSsoLogin = useCallback(async (): Promise<'entered' | 'select' | 'none'> => {
    setTenantOptions(null);
    queryClient.clear();
    const { data: tokens } = await deduplicatedRefresh();
    // WP-1534: SSO 로 받은 새 토큰을 깔기 전에 이전 신원에 묶인 작업을 끊는다.
    invalidateWorkflowDraftSessions();
    emitIdentityChange();
    setAccessToken(tokens.accessToken);
    const { data: memberships } = await authApi.memberships();
    if (memberships.length === 0) {
      setAccessToken(null);
      return 'none';
    }
    if (memberships.length > 1) {
      setTenantOptions(memberships);
      return 'select';
    }
    const only = memberships[0];
    writeActiveTenant(only);
    setActiveTenant(only);
    localStorage.setItem(AUTH_FLAG_KEY, 'true');
    await fetchUserWithRoles();
    return 'entered';
  }, [fetchUserWithRoles, queryClient]);

  const signup = useCallback(async (data: SignupFormData) => {
    // confirmPassword는 클라이언트 검증 전용이므로 서버 페이로드에서 제외
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { confirmPassword, ...payload } = data;
    await authApi.signup({
      ...payload,
      email: payload.email || undefined,
    });
    await login({ username: data.username, password: data.password });
  }, [login]);

  const userId = user?.id;
  const logout = useCallback(async () => {
    // WP-1534: 로그아웃을 누른 그 순간 사용자에 묶인 작업(업로드 큐 등)을 동기로 끊는다 — 아래 푸시 정리·서버 로그아웃을
    // 기다리는 몇 초 동안, 그리고 토큰을 비운 뒤 user 가 다시 그려지기 전까지 다음 파일이 나가지 않게.
    setIsLoggingOut(true);
    // 아래 기다리기는 끝나지 않을 수 있다(공유 쿠키가 다른 사용자의 것이면 새로고침된다) — 이 기기에 남기지 않을 것은 먼저 지운다(WP-3461).
    clearDeviceUserData();
    emitIdentityChange();
    // 워크스페이스를 고르기 전이면 user 가 아직 없어 토큰에서 읽는다(WP-3461).
    const push = beginPushLogout(userId ?? userIdClaimOf(getAccessToken()));
    try {
      // 서버 logout(토큰 폐기) 전에 이 기기의 푸시 매핑을 지운다 — 토큰이 아직 살아 있어야 인증 호출이 통과한다.
      // 실패는 beginPushLogout 내부에서 흡수하지만, 요청 자체가 멈춰버리면(네트워크 hang) 로그아웃 전체가
      // 막혀 사용자가 로그아웃도 못 하게 된다 — 로그아웃은 즉시 끝나야 하는 동작이므로 최대 3초만 기다리고
      // 넘어간다(순서는 유지: 푸시 정리 시도가 먼저).
      await withTimeout(push.cleared, 3000);
      // 서버 로그아웃 전에 나가 있는 푸시 요청을 끊고, 남았을 수 있는 등록은 서버가 지우게 endpoint 를 함께 보낸다(WP-3461).
      await authApi.logout(push.end());
    } finally {
      // 기다리는 동안 시작된 푸시 요청까지 끊는다 — 토큰을 비운 뒤 다음 사용자의 토큰으로 나가지 않게 먼저 한다(WP-3461).
      push.finish();
      // 로그아웃 요청이 지연되는 동안 입력된 초안도 지우고 그 사이 시작된 쓰기 응답을 무효화한다.
      clearDeviceUserData();
      setAccessToken(null);
      setConnectionError(false);
      localStorage.removeItem(AUTH_FLAG_KEY);
      writeActiveTenant(null);
      setActiveTenant(null);
      setTenantOptions(null);
      setAuthNotice(null);
      setUser(null);
      setRoles([]);
      setIsLoggingOut(false);
      // WP-700: 앞 사용자의 화면 데이터 캐시를 비운다 — 같은 탭에서 다음에 로그인한 사람에게 보이지 않게.
      queryClient.clear();
    }
  }, [queryClient, userId]);

  const hasRole = useCallback((roleName: string) => {
    return roles.some(r => r.name === roleName);
  }, [roles]);

  const isAdmin = useMemo(() => {
    return roles.some(r => r.name === 'ADMIN');
  }, [roles]);

  const refreshUser = useCallback(async () => {
    await fetchUserWithRoles();
  }, [fetchUserWithRoles]);

  // 쓰기 성공 결과를 세션 상태에 바로 반영한다(WP-1912) — 갱신(refreshUser)이 뒤에 실패해도 이름·hasPassword 가
  // 옛 값으로 되돌아 프로필·비밀번호 설정 카드가 다시 나오지 않게. 로그인 전(user 없음)에는 아무 일도 하지 않는다.
  const patchUser = useCallback((patch: Partial<UserResponse>) => {
    setUser((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const ctxValue = useMemo(
    () => ({
      user, roles, isLoading, isLoggingOut, isAuthenticated, activeTenant, tenantOptions, authNotice, connectionError, retryAuth,
      login, signup, logout, selectTenant, completeSsoLogin, hasRole, isAdmin, refreshUser, patchUser,
    }),
    [user, roles, isLoading, isLoggingOut, isAuthenticated, activeTenant, tenantOptions, authNotice, connectionError, retryAuth,
      login, signup, logout, selectTenant, completeSsoLogin, hasRole, isAdmin, refreshUser, patchUser]
  );

  return (
    <AuthContext value={ctxValue}>
      {children}
    </AuthContext>
  );
}
