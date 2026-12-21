import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useEffect,useState } from 'react';
import { Navigate, useNavigate,useParams } from 'react-router-dom';
import { toast } from 'sonner';

import { rolesApi } from '../../api/roles';
import { usersApi } from '../../api/users';
import { SettingsPage } from '../../components/layout/SettingsPage';
import { SettingsSection } from '../../components/layout/SettingsSection';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/skeleton';
import { useAdminActions } from '../../hooks/useAdminActions';
import { useAuth } from '../../hooks/useAuth';
import { formatDateShort } from '../../lib/formatters';
import type { UserDetailResponse } from '../../types/user';
import { UserActiveSection, UserRolesSection } from './components/UserAccessSections';

export default function UserDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [user, setUser] = useState<UserDetailResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const fetchData = async () => {
      if (!id) return;
      setIsLoading(true);
      try {
        // 사용자 정보만 읽는다 — 역할 목록은 역할 할당을 보일 때만 따로 읽고, 그 실패는 이 화면 전체를 목록으로 되돌리지 않는다(WP-3109).
        const userRes = await usersApi.getUserById(Number(id));
        setUser(userRes.data);
      } catch {
        toast.error('사용자 정보를 불러오는데 실패했습니다.');
        navigate('/settings/users');
      } finally {
        setIsLoading(false);
      }
    };

    fetchData();
  }, [id, navigate]);

  // 쓰기 단추 판정(WP-3109) — 활성 변경은 user:write, 역할 할당은 role:assign + role:read. ADMIN 은 전부 보인다.
  // 권한을 읽는 동안은 permissions 가 비어 두 값이 false 라 섹션이 그려지지 않는다(별도 로딩 가드 불필요).
  const { setUserActive, assignRoles } = useAdminActions();
  const { isAdmin } = useAuth();
  // 역할 목록(GET /roles)은 역할 할당을 보일 때만 읽는다 — user:read 만 가진 사용자가 403 을 맞지 않게. 사람 대상만(AI 는 에이전트 상세로 넘어간다).
  // 캐시를 남기지 않는다 — 역할 화면에서 바뀐 목록이 낡게 보이지 않게(staleTime·gcTime 0).
  const rolesQuery = useQuery({
    queryKey: ['roles', 'user-detail-assign'],
    queryFn: () => rolesApi.getRoles().then((r) => r.data),
    enabled: assignRoles && user != null && user.kind !== 'AGENT',
    staleTime: 0,
    gcTime: 0,
  });

  // 뒤로가기 버튼 — 제목 왼쪽에 배치하는 관례 준수 (#102).
  const backButton = (
    <Button variant="ghost" size="icon" onClick={() => navigate('/settings/users')} aria-label="목록으로 돌아가기" title="목록으로 돌아가기">
      <ArrowLeft className="h-4 w-4" />
    </Button>
  );

  if (isLoading) {
    return (
      <SettingsPage title="사용자 상세" icon={backButton} width="form" help={{ id: 'user', name: '사용자 상세' }}>
        <div className="space-y-4 py-6">
          <Skeleton className="h-4 w-64" />
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-56" />
        </div>
      </SettingsPage>
    );
  }

  if (!user) return null;

  // WP-1075: AI 는 에이전트 화면이 관리한다 — 옛 주소(/settings/users/{에이전트 id})로 들어오면 에이전트 상세로 넘긴다.
  // 에이전트 화면은 ADMIN 전용이라 ADMIN 이 아니면 넘기지 않고 읽기 전용 안내만 보인다(WP-3109).
  if (user.kind === 'AGENT') {
    if (isAdmin) return <Navigate to={`/settings/agents/${user.id}`} replace />;
    return (
      <SettingsPage title="사용자 상세" icon={backButton} width="form" help={{ id: 'user', name: '사용자 상세' }}>
        <SettingsSection title="AI 계정">
          <p className="text-sm text-muted-foreground">이 계정은 AI 입니다. 에이전트 화면은 ADMIN 역할이 필요합니다.</p>
        </SettingsSection>
      </SettingsPage>
    );
  }

  return (
    <SettingsPage
      title="사용자 상세"
      icon={backButton}
      width="form"
      help={{ id: 'user', name: '사용자 상세' }}
      // WP-414: AI 화면 맥락 — 저장된 값(이름·역할·활성)만. 체크만 바꾼 미저장 역할은 싣지 않는다.
      aiContext={{
        focus: {
          type: '사용자',
          label: user.name,
          refs: { username: user.username },
          facts: [
            ['아이디', user.username],
            ['역할', user.roles.map((r) => r.name).join(', ')],
            ['활성 상태', user.isActive ? '활성' : '비활성'],
          ],
        },
      }}
    >
      {/* 기본 정보 — 읽기 전용(가입 정보는 본인만 수정) */}
      <SettingsSection data-help="user.info" title="기본 정보" description="가입 정보는 구성원 본인만 바꿀 수 있습니다.">
        {/* 값 열은 minmax(0,1fr) — 섹션 입력 열의 wrap-anywhere 와 함께, 공백 없는 긴 아이디·이메일이 min-content 로 열을 늘려 모바일 본문을 가로로 넘기지 않게(WP-397 D2).
            라벨 열은 좁은 본문(@container 640 미만)에서 80px 로 줄여 값 폭을 확보한다. */}
        <div className="grid grid-cols-[80px_minmax(0,1fr)] gap-2 text-sm @min-[640px]:grid-cols-[120px_minmax(0,1fr)]">
          <span className="text-muted-foreground">아이디</span>
          <span>{user.username}</span>
          <span className="text-muted-foreground">이름</span>
          <span>{user.name}</span>
          <span className="text-muted-foreground">역할</span>
          <span data-testid="user-detail-roles">{user.roles.length > 0 ? user.roles.map((r) => r.name).join(', ') : '없음'}</span>
          <span className="text-muted-foreground">이메일</span>
          <span>{user.email ?? '-'}</span>
          <span className="text-muted-foreground">가입일</span>
          <span>{formatDateShort(user.createdAt)}</span>
          <span className="text-muted-foreground">상태</span>
          <span>
            <Badge variant={user.isActive ? 'default' : 'secondary'}>
              {user.isActive ? '활성' : '비활성'}
            </Badge>
          </span>
        </div>
      </SettingsSection>

      {/* 활성 상태·역할 할당 — 에이전트 상세와 같은 섹션(WP-1075). key 로 다른 사용자 전환 시 역할 선택을 다시 시드한다 —
          형제끼리 key 가 겹치면 React 중복 key 오류라 섹션마다 접두어를 붙인다(WP-1591).
          활성 변경은 요청·충돌 재조회를 기다린 뒤 불리므로 함수형 갱신으로 그사이 저장된 역할을 덮지 않는다 —
          옛 역할이 되살아나면 다음 역할 저장이 낡은 expectedRoleIds 로 거짓 충돌(409)을 낸다(WP-2919). */}
      {setUserActive && (
        <UserActiveSection
          key={`active-${user.id}`}
          user={user}
          onChanged={(active) => setUser((prev) => (prev ? { ...prev, isActive: active } : prev))}
        />
      )}
      {assignRoles && (
        rolesQuery.data ? (
          <UserRolesSection key={`roles-${user.id}`} data-help="user.roles" user={user} allRoles={rolesQuery.data} onSaved={setUser} />
        ) : rolesQuery.isError ? (
          // 역할 목록 실패는 이 섹션 자리에만 알린다 — 기본 정보·활성 변경은 그대로 쓴다.
          <SettingsSection data-help="user.roles" title="역할 할당">
            <div className="flex items-center gap-3 text-sm">
              <span className="text-destructive">역할 목록을 불러오지 못했습니다</span>
              <Button variant="outline" size="sm" onClick={() => void rolesQuery.refetch()}>
                다시 시도
              </Button>
            </div>
          </SettingsSection>
        ) : (
          <SettingsSection data-help="user.roles" title="역할 할당">
            <Skeleton className="h-4 w-48" />
          </SettingsSection>
        )
      )}
    </SettingsPage>
  );
}
