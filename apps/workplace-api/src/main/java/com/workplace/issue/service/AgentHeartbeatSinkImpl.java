package com.workplace.issue.service;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.PROJECT;

import com.workplace.global.ai.AgentHeartbeatSink;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.repository.AgentWorkRepository;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link AgentHeartbeatSink} 구현(WP-2352) — 이슈 키를 이슈 id 로 풀어 {@link
 * AgentWorkRepository#touchHeartbeat} 에 맡긴다. 키는 호출한 AI 자신의 작업 행에만 영향을 주므로 읽기 권한 판정 없이 해석한다(남의 행은 못
 * 건드리고, 결과도 돌려주지 않는다).
 */
@Service
@Transactional
@RequiredArgsConstructor
public class AgentHeartbeatSinkImpl implements AgentHeartbeatSink {

  private final DSLContext dsl;
  private final AgentWorkRepository works;

  @Override
  public int touch(long agentUserId, String issueKey) {
    var key = IssueKeys.parse(issueKey);
    if (key.isEmpty()) return 0;
    // 삭제된 이슈는 없는 것으로 본다. 테넌트는 RLS 가 거른다.
    return dsl.select(ISSUE.ID)
        .from(ISSUE)
        .join(PROJECT)
        .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
        .where(PROJECT.KEY.eq(key.get().projectKey()))
        .and(ISSUE.NUMBER.eq(key.get().number()))
        .and(ISSUE.DELETED_AT.isNull())
        .fetchOptional(ISSUE.ID)
        .map(issueId -> works.touchHeartbeat(agentUserId, issueId))
        .orElse(0);
  }
}
