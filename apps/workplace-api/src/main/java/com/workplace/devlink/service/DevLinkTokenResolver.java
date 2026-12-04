package com.workplace.devlink.service;

import com.workplace.agentruntime.repository.AgentRepoCredentialRepository;
import com.workplace.agentruntime.repository.AgentRepoCredentialRepository.Row;
import com.workplace.agentruntime.service.AgentRepoCredentialService;
import com.workplace.project.dto.MemberResponse;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.user.dto.UserKind;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * GitLab 개발 연결 조회(WP-2340)에 쓸 토큰을 고른다 — 그 저장소 호스트의 활성 GITLAB 토큰 중 그 프로젝트의 활성 멤버인 AI 가 가진 것, 여럿이면 가장
 * 먼저 등록한 것(id 가 작은 것).
 *
 * <p>프로젝트 멤버가 아닌 AI 의 토큰은 쓰지 않는다 — 관리자가 다른 팀 AI 에 등록한 토큰으로 이 프로젝트 저장소를 읽지 않게 한다. 원문은 여기서 꺼내지 않는다(고른
 * 행의 id 만 돌려주고, 원문은 {@code AgentRepoCredentialService#tokenForSync} 가 따로 낸다).
 */
@Component
@RequiredArgsConstructor
public class DevLinkTokenResolver {

  /** 고른 토큰 — 원문 없이 행 id 와 주인 AI. */
  public record Token(long credentialId, long agentUserId) {}

  private final AgentRepoCredentialRepository credentialRepository;
  private final ProjectMemberRepository projectMemberRepository;

  /**
   * 프로젝트·호스트에 쓸 토큰.
   *
   * @param projectId 프로젝트 id
   * @param host 소문자 저장소 호스트(포트 제외)
   * @return 쓸 수 있는 토큰, 없으면 empty
   */
  @Transactional(readOnly = true)
  public Optional<Token> resolve(long projectId, String host) {
    List<Row> rows =
        credentialRepository.findActiveByKindAndHost(AgentRepoCredentialService.KIND_GITLAB, host);
    if (rows.isEmpty()) return Optional.empty();
    // AI 는 직접 멤버로만 들어온다(조직도 부서로 들어오는 건 사람뿐) — 직접 멤버 중 워크스페이스에서 활성인 AGENT 만 후보다.
    Set<Long> agents =
        projectMemberRepository.findAllByProject(projectId).stream()
            .filter(m -> UserKind.isAgent(m.kind()) && m.active())
            .map(MemberResponse::userId)
            .collect(Collectors.toSet());
    return rows.stream()
        .filter(r -> agents.contains(r.agentUserId()))
        .findFirst()
        .map(r -> new Token(r.id(), r.agentUserId()));
  }
}
