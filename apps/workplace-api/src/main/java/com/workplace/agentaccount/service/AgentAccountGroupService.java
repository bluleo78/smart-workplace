package com.workplace.agentaccount.service;

import com.workplace.agentaccount.dto.AgentAccountGroupResponse;
import com.workplace.agentaccount.dto.CreateAgentAccountGroupRequest;
import com.workplace.agentaccount.exception.AgentAccountGroupNameTakenException;
import com.workplace.agentaccount.exception.AgentAccountGroupNotFoundException;
import com.workplace.agentaccount.exception.AgentAccountGroupOrderMismatchException;
import com.workplace.agentaccount.exception.AgentAccountNotFoundException;
import com.workplace.agentaccount.repository.AgentAccountGroupRepository;
import com.workplace.agentaccount.repository.AgentAccountRepository;
import com.workplace.audit.service.AuditLogService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * AI 계정 그룹 서비스(WP-2905) — 에이전트 「계정」 목록을 묶는 그룹의 조회·만들기·이름 바꾸기·순서 저장·삭제. 이름은 trim 뒤 1~40자, 예약어(「그룹
 * 없음」)는 쓸 수 없고 대소문자 무시로 유일하다. 모든 변경은 감사 로그를 남긴다. 에이전트 그룹(WP-2916)과 표·이름 공간이 따로다.
 */
@Service
@RequiredArgsConstructor
public class AgentAccountGroupService {

  /** 화면에 이미 쓰이는 이름 — 그룹 이름으로 쓰면 헷갈리므로 막는다(소문자 비교). 계정에는 「개인 비서」가 없어 예약하지 않는다. */
  private static final Set<String> RESERVED = Set.of("그룹 없음");

  private final AgentAccountGroupRepository groups;
  private final AgentAccountRepository accounts;
  private final UserRepository userRepository;
  private final AuditLogService auditLogService;

  /** 순서대로 그룹 목록. */
  @Transactional(readOnly = true)
  public List<AgentAccountGroupResponse> list() {
    return groups.list(TenantContext.require());
  }

  /**
   * 그룹을 맨 끝에 만든다. 예약어·중복은 409. 사전 조회만으로는 동시 요청을 못 막으므로 유일 인덱스 위반도 같은 409 로 바꾼다. req.accountId 가 있으면
   * 그 계정을 새 그룹의 맨 끝으로 같은 트랜잭션에서 옮긴다(없거나 폐기된·다른 워크스페이스의 계정은 404 이고 그룹도 만들지 않는다). 잠금은 계정
   * 행(lockActiveIds)을 그룹 잠금보다 먼저 잡는다 — 순서 저장·소속 변경과 같은 순서라 교착하지 않는다.
   */
  @Transactional
  public AgentAccountGroupResponse create(Long callerId, CreateAgentAccountGroupRequest req) {
    long tenantId = TenantContext.require();
    String name = normalize(req.name());
    Long accountId = req.accountId();
    if (accountId != null) {
      // 계정 행 잠금 → 그룹 잠금 순서. 잠근 활성 id 에 없으면(없음·폐기·다른 워크스페이스) 404
      if (!accounts.lockActiveIds().contains(accountId)) throw new AgentAccountNotFoundException();
    }
    groups.lockGroups(tenantId);
    if (groups.nameExists(tenantId, name, null)) throw new AgentAccountGroupNameTakenException();
    AgentAccountGroupResponse created;
    try {
      created = groups.insert(tenantId, name);
    } catch (DuplicateKeyException e) {
      throw new AgentAccountGroupNameTakenException();
    }
    if (accountId != null) accounts.moveToEnd(accountId, created.id());
    // 계정을 함께 넣은 때만 그 계정 id 를 싣는다
    Map<String, String> meta = new LinkedHashMap<>();
    meta.put("name", name);
    if (accountId != null) meta.put("account_id", String.valueOf(accountId));
    audit(callerId, "AGENT_ACCOUNT_GROUP_CREATED", created.id(), "계정 그룹 만들기", meta);
    return created;
  }

  /**
   * 그룹을 지운다. 소속 계정은 「그룹 없음」 맨 끝으로 옛 상대 순서 그대로 간다(다른 그룹의 순서는 그대로, 계정은 지우지 않는다). 없는 그룹은 404. 잠금은 계정 행
   * → 그룹 순서.
   */
  @Transactional
  public void delete(Long callerId, long id) {
    long tenantId = TenantContext.require();
    accounts.lockActiveIds();
    if (!groups.lockGroups(tenantId).contains(id)) throw new AgentAccountGroupNotFoundException();
    // 순서 없는(NULL) 계정을 먼저 채워 옮긴 계정이 그 앞에 끼어들지 않게 한다(소속 옮기기와 같은 채움).
    accounts.materializeMissingSortOrders();
    List<Long> moved = groups.moveMembersToUngroupedEnd(tenantId, id);
    groups.delete(tenantId, id);
    audit(
        callerId,
        "AGENT_ACCOUNT_GROUP_DELETED",
        id,
        "계정 그룹 삭제",
        Map.of("moved_account_ids", moved.toString()));
  }

  /** 이름을 바꾼다. 없는 그룹은 404, 이미 쓰이는 이름은 409. */
  @Transactional
  public AgentAccountGroupResponse rename(Long callerId, long id, String rawName) {
    long tenantId = TenantContext.require();
    String name = normalize(rawName);
    if (!groups.lockGroups(tenantId).contains(id)) throw new AgentAccountGroupNotFoundException();
    if (groups.nameExists(tenantId, name, id)) throw new AgentAccountGroupNameTakenException();
    try {
      groups.rename(tenantId, id, name);
    } catch (DuplicateKeyException e) {
      throw new AgentAccountGroupNameTakenException();
    }
    audit(callerId, "AGENT_ACCOUNT_GROUP_RENAMED", id, "계정 그룹 이름 변경", Map.of("name", name));
    return groups.find(tenantId, id).orElseThrow();
  }

  /** 그룹 순서를 저장한다. 요청은 이 워크스페이스의 모든 그룹을 중복 없이 한 번씩 담아야 하고, 아니면 순서를 그대로 둔 채 409. 저장된 목록을 돌려준다. */
  @Transactional
  public List<AgentAccountGroupResponse> reorder(Long callerId, List<Long> groupIds) {
    long tenantId = TenantContext.require();
    List<Long> current = groups.lockGroups(tenantId);
    // 개수가 같고 집합도 같아야 「전부를 한 번씩」이다(집합은 중복을 합치므로 개수 비교가 중복 거절을 맡는다)
    if (groupIds.size() != current.size() || !Set.copyOf(groupIds).equals(Set.copyOf(current))) {
      throw new AgentAccountGroupOrderMismatchException();
    }
    List<Long> previous =
        groups.list(tenantId).stream().map(AgentAccountGroupResponse::id).toList();
    groups.applyOrder(tenantId, groupIds);
    if (!groupIds.isEmpty()) {
      audit(
          callerId,
          "AGENT_ACCOUNT_GROUP_REORDERED",
          null,
          "계정 그룹 순서 변경",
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
    if (RESERVED.contains(name.toLowerCase(Locale.ROOT))) {
      throw new AgentAccountGroupNameTakenException();
    }
    return name;
  }

  /** 그룹 변경의 성공 감사 로그 — resource=agent_account_group. 대상이 그룹 전체인 기록은 id 를 두지 않는다. */
  private void audit(
      Long callerId, String action, Long groupId, String description, Map<String, String> meta) {
    auditLogService.log(
        callerId,
        userRepository.findById(callerId).map(UserResponse::username).orElse(null),
        action,
        "agent_account_group",
        groupId == null ? null : String.valueOf(groupId),
        description,
        null,
        null,
        "SUCCESS",
        null,
        meta);
  }
}
