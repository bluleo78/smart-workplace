package com.workplace.user.service;

import com.workplace.audit.service.AuditLogService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.user.dto.AgentGroupResponse;
import com.workplace.user.dto.CreateAgentGroupRequest;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.exception.AgentGroupNameTakenException;
import com.workplace.user.exception.AgentGroupNotFoundException;
import com.workplace.user.exception.AgentGroupOrderMismatchException;
import com.workplace.user.repository.AgentGroupRepository;
import com.workplace.user.repository.UserRepository;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 에이전트 그룹 서비스(WP-2916) — 에이전트 「목록」을 묶는 그룹의 조회·만들기·이름 바꾸기·순서 저장. 이름은 trim 뒤 1~40자, 예약어(「그룹 없음」·「개인
 * 비서」)는 쓸 수 없고 대소문자 무시로 유일하다. 모든 변경은 감사 로그를 남긴다.
 */
@Service
@RequiredArgsConstructor
public class AgentGroupService {

  /** 화면에 이미 쓰이는 이름 — 그룹 이름으로 쓰면 헷갈리므로 막는다(소문자 비교). */
  private static final Set<String> RESERVED = Set.of("그룹 없음", "개인 비서");

  private final AgentGroupRepository groups;
  private final UserRepository userRepository;
  private final AuditLogService auditLogService;
  private final UserService userService;

  /** 순서대로 그룹 목록. */
  @Transactional(readOnly = true)
  public List<AgentGroupResponse> list() {
    return groups.list(TenantContext.require());
  }

  /**
   * 그룹을 맨 끝에 만든다. 예약어·중복은 409. 사전 조회만으로는 동시 요청을 못 막으므로 유일 인덱스 위반도 같은 409 로 바꾼다. agentId 가 있으면 그
   * 에이전트를 새 그룹의 맨 끝으로 옮긴다(개인 비서 400·없는 에이전트 404 — 그러면 그룹 만들기도 함께 취소된다).
   */
  @Transactional
  public AgentGroupResponse create(Long callerId, CreateAgentGroupRequest req) {
    long tenantId = TenantContext.require();
    String name = normalize(req.name());
    // 에이전트를 함께 옮길 때는 순서 저장과 같은 잠금 순서(에이전트 → 그룹)를 지킨다
    if (req.agentId() != null) userRepository.lockOrderableAgentIds(tenantId);
    groups.lockGroups(tenantId);
    if (groups.nameExists(tenantId, name, null)) throw new AgentGroupNameTakenException();
    AgentGroupResponse created;
    try {
      created = groups.insert(tenantId, name);
    } catch (DuplicateKeyException e) {
      throw new AgentGroupNameTakenException();
    }
    audit(callerId, "AGENT_GROUP_CREATED", created.id(), "에이전트 그룹 만들기", Map.of("name", name));
    if (req.agentId() != null) userService.setAgentGroup(callerId, req.agentId(), created.id());
    return created;
  }

  /**
   * 그룹을 지운다. 소속 에이전트는 「그룹 없음」 맨 끝으로 옛 상대 순서 그대로 간다(다른 그룹의 순서는 그대로). 없는 그룹은 404. 잠금은 에이전트 → 그룹 순서.
   */
  @Transactional
  public void delete(Long callerId, long id) {
    long tenantId = TenantContext.require();
    userRepository.lockOrderableAgentIds(tenantId);
    groups.lockGroups(tenantId);
    if (!groups.exists(tenantId, id)) throw new AgentGroupNotFoundException();
    // 위치 행 없는 에이전트를 먼저 표시 순서대로 채워, 옮긴 구성원이 그들 뒤에 놓이게 한다
    userRepository.materializeMissingPositions(tenantId);
    List<Long> moved = groups.moveMembersToUngroupedEnd(tenantId, id);
    groups.delete(tenantId, id);
    audit(
        callerId,
        "AGENT_GROUP_DELETED",
        id,
        "에이전트 그룹 삭제",
        Map.of("moved_agent_ids", moved.toString()));
  }

  /** 이름을 바꾼다. 없는 그룹은 404, 이미 쓰이는 이름은 409. */
  @Transactional
  public AgentGroupResponse rename(Long callerId, long id, String rawName) {
    long tenantId = TenantContext.require();
    String name = normalize(rawName);
    groups.lockGroups(tenantId);
    if (!groups.exists(tenantId, id)) throw new AgentGroupNotFoundException();
    if (groups.nameExists(tenantId, name, id)) throw new AgentGroupNameTakenException();
    try {
      groups.rename(tenantId, id, name);
    } catch (DuplicateKeyException e) {
      throw new AgentGroupNameTakenException();
    }
    audit(callerId, "AGENT_GROUP_RENAMED", id, "에이전트 그룹 이름 변경", Map.of("name", name));
    return groups.find(tenantId, id).orElseThrow();
  }

  /** 그룹 순서를 저장한다. 요청은 이 워크스페이스의 모든 그룹을 중복 없이 한 번씩 담아야 하고, 아니면 순서를 그대로 둔 채 409. 저장된 목록을 돌려준다. */
  @Transactional
  public List<AgentGroupResponse> reorder(Long callerId, List<Long> groupIds) {
    long tenantId = TenantContext.require();
    List<Long> current = groups.lockGroups(tenantId);
    // 개수가 같고 집합도 같아야 「전부를 한 번씩」이다(집합은 중복을 합치므로 개수 비교가 중복 거절을 맡는다)
    if (groupIds.size() != current.size() || !Set.copyOf(groupIds).equals(Set.copyOf(current))) {
      throw new AgentGroupOrderMismatchException();
    }
    List<Long> previous = groups.list(tenantId).stream().map(AgentGroupResponse::id).toList();
    groups.applyOrder(tenantId, groupIds);
    if (!groupIds.isEmpty()) {
      audit(
          callerId,
          "AGENT_GROUP_REORDERED",
          null,
          "에이전트 그룹 순서 변경",
          Map.of("previous_group_ids", previous.toString(), "group_ids", groupIds.toString()));
    }
    return groups.list(tenantId);
  }

  /** trim 뒤 길이(1~40)와 예약어를 검사해 저장할 이름을 돌려준다. 길이 위반은 400, 예약어는 409. */
  private static String normalize(String raw) {
    String name = raw == null ? "" : raw.strip();
    if (name.isEmpty() || name.codePointCount(0, name.length()) > 40) {
      throw new IllegalArgumentException("그룹 이름은 1~40자로 입력하세요");
    }
    if (RESERVED.contains(name.toLowerCase(Locale.ROOT))) throw new AgentGroupNameTakenException();
    return name;
  }

  /** 그룹 변경의 성공 감사 로그 — resource=agent_group. 대상이 그룹 전체인 기록은 id 를 두지 않는다. */
  private void audit(
      Long callerId, String action, Long groupId, String description, Map<String, String> meta) {
    auditLogService.log(
        callerId,
        userRepository.findById(callerId).map(UserResponse::username).orElse(null),
        action,
        "agent_group",
        groupId == null ? null : String.valueOf(groupId),
        description,
        null,
        null,
        "SUCCESS",
        null,
        meta);
  }
}
