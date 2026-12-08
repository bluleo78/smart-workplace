// 맡길 수 있는 AI(후보)가 비었을 때의 안내(WP-2563) — 만들기 창의 「AI 에게 맡기기」와 이슈 상세 편집기가 같이 쓴다.
// 서버(IssueRecurrenceService.candidates)는 팀 프로젝트에서 ①프로젝트 구성원 ②실행 방식 내부·활성 ③에이전트 계정(키) 연결, 세 조건을 모두 갖춘 AI 만 후보로 준다.
// 구성원만 말하면 ①을 해 둔 사용자가 막힌 이유(대개 ③)를 모르므로 세 조건을 모두 알린다. 세 조건을 채워도 다른 사람의 개인 AI 비서는 후보가 아니다.
// 개인(PERSONAL) 프로젝트는 구성원 조건 없이 소유자의 AI 비서와 그 프로젝트의 AI 구성원이 후보로 들어간다(서버 candidates) — 비어 있으면 비서를 아직 안 만들었거나
// 이미 있는데 실행 방식(내부)·활성·키 연결 조건에서 빠진 것이라, 구성원·관리자 요청 문구 대신 「내 AI 비서를 만들어 주세요」(이미 있으면 조건 확인) 와
// 설정 › 어시스턴트(/settings/assistant, 일반 사용자도 접근) 링크를 보인다.
// 프로젝트 유형을 아직 모르면(조회 중·실패) personal 이 null 이다 — 팀 안내(관리자 요청)를 잘못 보이지 않게 첫 문장만 보이고 안내는 미룬다.
// 에이전트 설정(/settings/agents)은 관리자 전용 라우트(AdminRoute)라 관리자가 아니면 홈으로 튕긴다 — 링크는 관리자에게만 보이고,
// 일반 사용자에게는 관리자에게 요청하라는 문구를 보인다.
// 링크는 만들기 창·시트 안에서 열리므로 같은 탭으로 이동하면 입력 중인 제목·설명·일정이 사라진다 — 모두 새 탭으로 연다.
import { Link } from 'react-router-dom';

import { useAuth } from '@/hooks/useAuth';

/**
 * 후보가 없을 때의 안내. lead 는 화면별 첫 문장, testId 는 컨테이너 testid(링크는 testId + '-link', 요청 문구는 testId + '-ask-admin').
 * personal 은 개인 프로젝트 여부 — 개인이면 어시스턴트 안내(링크 testId + '-link'), 팀이면 세 조건 안내, null(유형을 아직 모름)이면 첫 문장만.
 */
export function NoRecurrenceAgentNotice({ lead, testId, personal = false }: { lead: string; testId: string; personal?: boolean | null }) {
  const { isAdmin } = useAuth();
  // 프로젝트 유형을 모르면 팀 안내(관리자 요청)가 개인 프로젝트에 잘못 보일 수 있어 안내를 미룬다.
  if (personal === null) {
    return (
      <div className="space-y-1 text-xs text-muted-foreground" data-testid={testId}>
        <p>{lead}</p>
      </div>
    );
  }
  return (
    // p 안에는 ul 을 둘 수 없어 div 로 감싼다.
    <div className="space-y-1 text-xs text-muted-foreground" data-testid={testId}>
      {personal ? (
        <>
          <p>{lead} 내 AI 비서를 만들어 주세요.</p>
          <p data-testid={`${testId}-check-existing`}>이미 만들었다면 실행 방식이 내부(서버 실행)이고 활성 상태인지, 서버가 쓸 수 있는 AI 계정(키)이 연결되어 있는지 확인해 주세요.</p>
          <p>
            <Link
              to="/settings/assistant"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline"
              data-testid={`${testId}-link`}
            >
              설정 › 어시스턴트 열기<span className="sr-only"> (새 탭)</span>
            </Link>
          </p>
        </>
      ) : (
        <>
          <p>
            {lead} 서버가 실행하는 AI 가 아래 조건을 모두 갖췄는지 확인해 주세요.
          </p>
          <ul className="list-disc space-y-0.5 pl-4">
            <li>이 프로젝트의 구성원으로 들어 있음</li>
            <li>실행 방식이 내부(서버 실행)이고 활성 상태</li>
            <li>에이전트에 서버가 쓸 수 있는 AI 계정(키)이 연결되어 있음</li>
          </ul>
          <p data-testid={`${testId}-others-note`}>다른 사람의 개인 AI 비서는 후보가 아니라 고를 수 없습니다.</p>
          {isAdmin ? (
            <p>
              <Link
                to="/settings/agents"
                target="_blank"
                rel="noopener noreferrer"
                className="text-foreground underline"
                data-testid={`${testId}-link`}
              >
                설정 › 에이전트 열기<span className="sr-only"> (새 탭)</span>
              </Link>
            </p>
          ) : (
            <p data-testid={`${testId}-ask-admin`}>워크스페이스 관리자에게 에이전트 설정(실행 방식·계정 연결)을 요청하세요.</p>
          )}
        </>
      )}
    </div>
  );
}
