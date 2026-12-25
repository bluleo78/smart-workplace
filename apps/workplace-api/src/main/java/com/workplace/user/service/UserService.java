package com.workplace.user.service;

import com.workplace.agentruntime.config.AgentRuntimeProperties;
import com.workplace.audit.service.AuditLogService;
import com.workplace.auth.exception.AccountLockedException;
import com.workplace.auth.exception.EmailAlreadyExistsException;
import com.workplace.auth.exception.UsernameAlreadyExistsException;
import com.workplace.auth.repository.WorkspaceAssistantRepository;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AuthService;
import com.workplace.auth.service.LoginAttemptService;
import com.workplace.global.ai.AgentDifficulty;
import com.workplace.global.ai.AgentToolLookup;
import com.workplace.global.ai.ResolvedDifficulty;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.security.AuthDetails;
import com.workplace.global.share.LoginSessionPort;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.WorkspaceActive;
import com.workplace.global.util.PersonNames;
import com.workplace.global.util.Texts;
import com.workplace.global.util.UnicodeNames;
import com.workplace.role.dto.RoleNameResponse;
import com.workplace.role.dto.RoleResponse;
import com.workplace.role.repository.RoleRepository;
import com.workplace.role.service.RoleGrantGuard;
import com.workplace.role.service.RoleKindGuard;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.tenant.repository.TenantRepository;
import com.workplace.user.dto.AgentResponse;
import com.workplace.user.dto.AgentRuntime;
import com.workplace.user.dto.AgentUsernames;
import com.workplace.user.dto.CreateAgentRequest;
import com.workplace.user.dto.CreateMemberRequest;
import com.workplace.user.dto.MemberResponse;
import com.workplace.user.dto.RenameAgentRequest;
import com.workplace.user.dto.UserDetailResponse;
import com.workplace.user.dto.UserKind;
import com.workplace.user.dto.UserListItemResponse;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.exception.AgentGroupNotFoundException;
import com.workplace.user.exception.AgentOrderMismatchException;
import com.workplace.user.exception.CurrentPasswordMismatchException;
import com.workplace.user.exception.MemberConflictException;
import com.workplace.user.exception.PersonalAssistantDeleteForbiddenException;
import com.workplace.user.exception.PersonalAssistantRenameForbiddenException;
import com.workplace.user.exception.UserNotFoundException;
import com.workplace.user.outbound.AgentDeleted;
import com.workplace.user.outbound.AgentRuntimeChanged;
import com.workplace.user.outbound.DepartmentMembersGrown;
import com.workplace.user.outbound.MemberProfileChanged;
import com.workplace.user.outbound.WorkspaceMembershipSuspended;
import com.workplace.user.repository.AgentGroupRepository;
import com.workplace.user.repository.UserGroupRepository;
import com.workplace.user.repository.UserRepository;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@RequiredArgsConstructor
public class UserService {

  private final UserRepository userRepository;
  private final AgentGroupRepository agentGroupRepository;
  private final AgentRuntimePolicy agentRuntimePolicy;
  private final RoleRepository roleRepository;
  private final RoleGrantGuard roleGrantGuard;
  private final RoleKindGuard roleKindGuard;
  private final PasswordEncoder passwordEncoder;
  private final AuditLogService auditLogService;
  private final MembershipRepository membershipRepository;
  private final WorkspaceMemberGuard memberGuard;
  // WP-1075: 공통 비서 정지 가드 — 지정 여부는 지정 테이블의 주인(auth 모듈) 저장소로 읽는다.
  private final WorkspaceAssistantRepository workspaceAssistantRepository;
  // WP-48: SSO 전용 구성원 등록 시 워크스페이스 SSO 켜짐 여부 확인
  private final TenantRepository tenantRepository;
  // AI 가용성 해석 — 개인/공통 비서 중 active token 보유 여부를 판단. /users/me 응답에 aiAvailable 노출.
  private final AssistantResolver assistantResolver;
  // WP-566: 비밀번호 변경 뒤 다른 세션 refresh 폐기·바꾼 세션 재발급.
  private final AuthService authService;
  // WP-3542: 최초 비밀번호 설정 때 호출한 로그인 세션이 아직 살아 있는지 확인한다.
  private final LoginSessionPort loginSessions;

  private final LoginAttemptService loginAttemptService;
  // WP-1058: 정지를 풀면 그 사람이 속한 조직도 부서의 구성원이 늘어난다 — 알릴 부서를 찾는다.
  private final UserGroupRepository userGroupRepository;
  // 실행 방식 변경 이벤트 발행(AgentRuntimeChanged) — issue 모듈이 AI 작업 기록을 정리한다.
  private final ApplicationEventPublisher publisher;
  // WP-1222: AI 계정을 영구 삭제하면 커밋 뒤 그 아바타 폴더도 지운다(공개 주소는 이미 404 라 남겨 두면 디스크만 쓴다).
  private final AvatarService avatarService;
  // WP-1707: 이 릴리스의 플러그인 버전 — AI 목록·상세 응답에 실어 웹이 「업데이트 필요」를 판정한다.
  private final AgentRuntimeProperties agentRuntimeProperties;

  /** AI 실행 도구 조회(WP-2245) — 난이도 도구 기본값용. */
  private final AgentToolLookup agentToolLookup;

  /** kind 미지정 호출부(설정 > 사용자 관리 등 기존 호출) — HUMAN 만 노출하는 기존 동작 유지. */
  @Transactional(readOnly = true)
  public PageResponse<UserResponse> getUsers(String search, int page, int size) {
    return getUsers(search, page, size, UserKind.HUMAN);
  }

  /**
   * kind 필터를 명시하는 사용자 목록 조회. DM/멘션 등 에이전트를 포함해야 하는 검색은 {@link UserKind#AGENT} 또는 {@link
   * UserKind#ALL_FILTER} 를 넘긴다.
   */
  @Transactional(readOnly = true)
  public PageResponse<UserResponse> getUsers(String search, int page, int size, String kind) {
    Long tenantId = requireTenant();
    // 검색어 앞뒤 공백은 떼고, 공백뿐이면 조건 없음 — 「 bob」처럼 붙은 공백 때문에 있는 사람도 결과가 없었다(WP-930).
    // 이슈 목록 검색과 같게 맞춘다. 화면·MCP(search_members) 등 모든 호출에 같이 적용되도록 서비스에서 정리한다.
    String query = search == null || search.isBlank() ? null : search.strip();
    List<UserResponse> content = userRepository.findAllPaginated(tenantId, query, page, size, kind);
    long totalElements = userRepository.countByTenant(tenantId, query, kind);
    int totalPages = (int) Math.ceil((double) totalElements / size);
    return new PageResponse<>(content, page, size, totalElements, totalPages);
  }

  /**
   * 설정 › 구성원 목록(GET /users)용 — 사용자 한 페이지에 역할 이름을 붙이고 {@code roleId} 로 거를 수 있다(WP-2633). 역할은 페이지의
   * 사용자 id 들로 한 번에 읽어(행마다 조회하지 않는다) 붙인다. 총 인원은 같은 역할 조건으로 센다.
   */
  @Transactional(readOnly = true)
  public PageResponse<UserListItemResponse> getUserList(
      String search, int page, int size, String kind, Long roleId) {
    Long tenantId = requireTenant();
    // NFC 로 맞춘다 — macOS 에서 붙여 넣은 NFD 한글도 찾게(WP-554, 옛 MemberDirectoryService 와 동일)
    String query = search == null || search.isBlank() ? null : UnicodeNames.toNfc(search.strip());
    List<UserResponse> users =
        userRepository.findAllPaginated(tenantId, query, page, size, kind, roleId);
    Map<Long, List<RoleNameResponse>> rolesByUser =
        roleRepository.findRoleNamesByUserIds(
            tenantId, users.stream().map(UserResponse::id).toList());
    List<UserListItemResponse> content =
        users.stream()
            .map(u -> UserListItemResponse.of(u, rolesByUser.getOrDefault(u.id(), List.of())))
            .toList();
    long totalElements = userRepository.countByTenant(tenantId, query, kind, roleId);
    int totalPages = (int) Math.ceil((double) totalElements / size);
    return new PageResponse<>(content, page, size, totalElements, totalPages);
  }

  /**
   * 사용자 목록 계열 조회의 active 테넌트를 확정한다. user 는 전역 테이블이라 RLS 로 자동 격리되지 않으므로, 인증된 요청의 테넌트 컨텍스트를 명시적으로 읽어
   * 멤버만 노출한다(다른 테넌트 사용자 누출 방지). 인증된 ADMIN 경로라 컨텍스트가 반드시 있어야 한다.
   */
  private Long requireTenant() {
    return TenantContext.require();
  }

  /** 단건 조회/변경계 API 공통 가드 (#811) — 대상이 현재 테넌트 멤버가 아니면 404. 상세는 {@link WorkspaceMemberGuard}. */
  private String requireMember(Long userId) {
    return memberGuard.require(userId);
  }

  /** {@link #requireMember(Long)} 의 테넌트를 이미 받은 호출용. */
  private String requireMember(Long userId, Long tenantId) {
    return memberGuard.require(userId, tenantId);
  }

  /**
   * ADMIN 등 타인 조회용(`GET /{id}`) — 대상이 현재 active 테넌트 멤버인지 검증한다 (#811). 비멤버 조회는 404 로 응답해 존재 자체를 숨긴다.
   */
  @Transactional(readOnly = true)
  public UserDetailResponse getUserById(Long id) {
    // WP-417: 관리 화면의 active 는 "이 워크스페이스에서 활성"(공용 정의) — 정지된 멤버도 조회는 된다.
    String status = requireMember(id);
    UserResponse user = loadUser(id);
    return loadUserDetail(user, WorkspaceActive.of(user.isActive(), status));
  }

  /**
   * 본인 프로필 조회용(`GET /me`) — 인증된 principal 이 곧 대상이므로 멤버십 검증이 필요 없다(자기 자신 조회는 항상 허용). AGENT 가 API 키로
   * 인증했지만 아직 어떤 테넌트에도 활성 멤버십이 없어 active 테넌트 컨텍스트가 없는 경우에도(#811 이전부터의 기존 동작) 자기 신원 조회는 막지 않는다.
   */
  @Transactional(readOnly = true)
  public UserDetailResponse getMyProfile(Long userId) {
    // WP-417: active 테넌트가 있으면 그 워크스페이스 기준(실제 멤버십 상태, 비멤버면 비활성), 없으면(테넌트 없는 AGENT 등) 판정할
    // 워크스페이스가 없어 전역 값.
    UserResponse user = loadUser(userId);
    Long tenantId = TenantContext.get();
    boolean active =
        tenantId == null
            ? user.isActive()
            : WorkspaceActive.of(
                user.isActive(), membershipRepository.findStatus(userId, tenantId).orElse(null));
    return loadUserDetail(user, active);
  }

  private UserResponse loadUser(Long id) {
    return userRepository.findById(id).orElseThrow(() -> UserNotFoundException.ofId(id));
  }

  /**
   * @param active 응답 isActive — 호출측이 워크스페이스 기준(WP-417)으로 계산해 넘긴다.
   */
  private UserDetailResponse loadUserDetail(UserResponse user, boolean active) {
    Long id = user.id();
    List<RoleResponse> roles = roleRepository.findByUserId(id);
    // AI 가용성 — 개인 또는 공통 비서(active token) 보유 여부. 프론트가 AI affordance 게이트에 사용.
    boolean aiAvailable = assistantResolver.hasAssistant(id);
    // 비밀번호 유무·아바타 해시를 한 번에 읽는다(WP-1222) — 아바타 때문에 /users/me 에 조회가 하나 더 늘지 않게.
    UserRepository.PasswordAndAvatar credentials = userRepository.findPasswordAndAvatar(id);
    return new UserDetailResponse(
        user.id(),
        user.username(),
        user.email(),
        user.name(),
        active,
        user.createdAt(),
        roles,
        user.kind(),
        aiAvailable,
        credentials.hasPassword(),
        AvatarService.urlOf(id, credentials.avatarHash()));
  }

  /** Phase 5a — kind 별 사용자 목록 (AGENT 관리 화면 등). active 테넌트 멤버로 스코프된다. */
  @Transactional(readOnly = true)
  public List<UserResponse> listByKind(String kind) {
    return userRepository.findByKind(requireTenant(), kind);
  }

  /**
   * AGENT 목록 — 워크스페이스 에이전트 관리용. includePersonal=false(기본)면 개인 비서(자동 생성 AGENT)를 제외한다. 개인 비서는 사용자별
   * 비공개라 기본 목록에서 숨기고, 토글로만 포함한다.
   */
  @Transactional(readOnly = true)
  public List<AgentResponse> listAgents(boolean includePersonal) {
    return withDifficulties(
        userRepository.findAgents(
            requireTenant(), includePersonal, agentRuntimeProperties.pluginVersion()));
  }

  /**
   * 에이전트 목록 순서를 저장한다(WP-2915). 요청은 개인 비서를 뺀 이 워크스페이스의 모든 에이전트(사용 중지 포함)를 중복 없이 한 번씩 담아야 하고, 아니면 순서를
   * 그대로 둔 채 {@link AgentOrderMismatchException}(409) — 일부만 저장하면 순서가 어긋나서다. "user" 행(KEY SHARE)에 이어
   * 멤버십 행을 잠근 채(삭제와 같은 잠금 순서) 검사·저장해 기존 에이전트의 제거·변경은 직렬화된다(그 사이 새로 추가된 에이전트는 이번 저장에 들지 않고 맨 끝에 놓이며,
   * 다음 저장은 409). 저장 뒤 정렬된 목록을 돌려준다.
   */
  @Transactional
  public List<AgentResponse> reorderAgents(
      Long callerId, List<Long> agentIds, List<Long> groupIds) {
    Long tenantId = requireTenant();
    List<Long> current = userRepository.lockOrderableAgentIds(tenantId);
    // 개수가 같고 집합도 같아야 「전부를 한 번씩」이다(집합은 중복을 합치므로 개수 비교가 중복 거절을 맡는다)
    if (agentIds.size() != current.size() || !Set.copyOf(agentIds).equals(Set.copyOf(current))) {
      throw new AgentOrderMismatchException();
    }
    // 감사 기록의 「바꾸기 전」 순서 — 잠근 집합(current)만 저장된 순서로 늘어놓는다(그사이 생긴 에이전트가 섞이지 않게, id 만 읽는 가벼운 조회)
    List<Long> previous = userRepository.currentAgentOrder(tenantId, current);
    // WP-2916: 소속을 함께 저장할 때 — 길이가 다르면 400, 없는 그룹 id 는 404(다른 워크스페이스 그룹은 없는 것과 같다). 그룹은 에이전트 잠금 뒤에
    // 잠근다.
    if (groupIds != null) {
      if (groupIds.size() != agentIds.size()) {
        throw new IllegalArgumentException("groupIds 는 agentIds 와 같은 길이여야 합니다");
      }
      Set<Long> existing = Set.copyOf(agentGroupRepository.lockGroups(tenantId));
      for (Long gid : groupIds) {
        if (gid != null && !existing.contains(gid)) {
          throw new AgentGroupNotFoundException();
        }
      }
    }
    userRepository.replaceAgentOrder(tenantId, agentIds, groupIds);
    // 에이전트가 하나도 없으면 바꿀 순서도 남길 기록도 없다
    if (!agentIds.isEmpty()) {
      Map<String, String> meta = new LinkedHashMap<>();
      meta.put("previous_agent_ids", previous.toString());
      meta.put("agent_ids", agentIds.toString());
      // 소속을 함께 저장한 때만 그룹 열을 싣는다
      if (groupIds != null) meta.put("group_ids", groupIds.toString());
      // 대상은 한 에이전트가 아니라 목록 전체라 대상 id 를 두지 않는다 — 첫 에이전트를 대상으로 두면 움직이지 않은 에이전트를 가리킨다(WP-2915
      // 리뷰 후속). 바꾸기 전·후 전체 순서를 메타로 실어 무엇이 움직였는지는 둘을 견줘 본다.
      auditUserAction(
          callerId,
          userRepository.findById(callerId).map(UserResponse::username).orElse(null),
          "AGENT_REORDERED",
          null,
          "에이전트 목록 순서 변경",
          meta);
    }
    return listAgents(false);
  }

  /**
   * 에이전트를 그룹(null = 그룹 없음)으로 옮겨 그 그룹의 맨 끝에 둔다(WP-2916). 개인 비서는 400, 이 워크스페이스에 없는 에이전트는 404, 없는 그룹은
   * 404. 잠금은 순서 저장과 같은 순서(에이전트 → 그룹)로 잡아 교착을 피한다. 옮긴 뒤 정렬된 목록을 돌려준다.
   */
  @Transactional
  public List<AgentResponse> setAgentGroup(Long callerId, long agentId, Long groupId) {
    Long tenantId = requireTenant();
    List<Long> orderable = userRepository.lockOrderableAgentIds(tenantId);
    if (!orderable.contains(agentId)) {
      // 순서 대상이 아니다 — 개인 비서면 400, 이 워크스페이스의 에이전트가 아니면 404
      userRepository
          .findAgent(tenantId, agentId, null)
          .orElseThrow(() -> UserNotFoundException.ofId(agentId));
      throw new IllegalArgumentException("개인 비서는 그룹에 넣을 수 없습니다");
    }
    List<Long> existing = agentGroupRepository.lockGroups(tenantId);
    if (groupId != null && !existing.contains(groupId)) {
      throw new AgentGroupNotFoundException();
    }
    Long previousGroupId = userRepository.groupIdOf(tenantId, agentId);
    userRepository.moveAgentToEnd(tenantId, agentId, groupId);
    Map<String, String> meta = new LinkedHashMap<>();
    meta.put("previous_group_id", String.valueOf(previousGroupId));
    meta.put("group_id", String.valueOf(groupId));
    auditUserAction(
        callerId,
        userRepository.findById(callerId).map(UserResponse::username).orElse(null),
        "AGENT_GROUP_CHANGED",
        agentId,
        "에이전트 소속 그룹 변경",
        meta);
    return listAgents(false);
  }

  /** AGENT 한 명 — 관리 상세 화면용(WP-1281). 개인 비서·사용 중지 AI 도 열린다. 이 워크스페이스의 AI 가 아니면 404. */
  @Transactional(readOnly = true)
  public AgentResponse getAgent(long userId) {
    return userRepository
        .findAgent(requireTenant(), userId, agentRuntimeProperties.pluginVersion())
        .map(a -> withDifficulties(List.of(a)).getFirst())
        .orElseThrow(() -> UserNotFoundException.ofId(userId));
  }

  /**
   * 관리 목록 행에 맡을 수 있는 난이도(WP-2245)를 붙인다 — 저장 값과 도구 기본값을 합친다. 도구는 목록의 AI 들을 모아 한 번에 읽는다(행마다 읽지 않게).
   */
  private List<AgentResponse> withDifficulties(List<AgentResponse> rows) {
    if (rows.isEmpty()) return rows;
    Map<Long, String> tools =
        agentToolLookup.toolsOf(rows.stream().map(AgentResponse::id).toList());
    return rows.stream()
        .map(a -> withResolved(a, ResolvedDifficulty.resolve(a.maxDifficulty(), tools.get(a.id()))))
        .toList();
  }

  /** 저장 값을 담은 행에 적용 난이도(값·출처·기본값·도구)를 채운다(WP-2245). */
  private static AgentResponse withResolved(AgentResponse a, ResolvedDifficulty d) {
    return a.withMaxDifficulty(d.value())
        .withMaxDifficultySource(d.source())
        .withDefaultMaxDifficulty(d.defaultValue())
        .withDifficultyTool(d.tool());
  }

  /** 감사 로그용 username 조회 — caller 사용자가 없는 테스트 환경에서는 "system" 으로 대체. */
  /** WP-600: 에이전트 아이디에 쓸 수 있는 글자 — 글자(한글 포함)·숫자와 . _ @ + -. 공백·꺾쇠·따옴표·보이지 않는 문자는 막는다. */
  private static final Pattern AGENT_USERNAME = Pattern.compile("[\\p{L}\\p{N}._@+-]+");

  /**
   * 에이전트 아이디를 다듬고 형식을 검사한다(WP-600). 앞뒤 공백이 그대로 저장되면 같은 아이디로 보이는 계정이 생기고, 꺾쇠·보이지 않는 문자는 목록·멘션에서 아이디를
   * 알아볼 수 없게 만든다.
   */
  private static String normalizeAgentUsername(String raw) {
    String username = raw.strip();
    if (!AGENT_USERNAME.matcher(username).matches()) {
      throw new IllegalArgumentException("아이디에는 글자·숫자와 . _ @ + - 만 쓸 수 있습니다");
    }
    return username;
  }

  /** 관리자 변경의 선택 글 칸(설명·지시) — 빠지면(null) 이전 값, 공백뿐이면 지움(null), 그 밖엔 앞뒤 공백을 뗀 값. */
  private static String keepOrReplace(String previous, String requested) {
    return requested == null ? previous : Texts.blankToNull(requested.strip());
  }

  /**
   * 관리자 변경의 난이도 칸(WP-2245) — null 이면 이전 값 유지, 빈 문자열이면 지움(null), 정확히 대문자 HIGH|MID|LOW 면 그 값. 그
   * 밖(소문자·공백뿐인 값 포함)은 저장하지 않고 400(IllegalArgumentException).
   */
  private static String resolveMaxDifficulty(String previous, String requested) {
    if (requested == null) return previous;
    if (requested.isEmpty()) return null;
    return AgentDifficulty.parse(requested)
        .map(AgentDifficulty::name)
        .orElseThrow(() -> new IllegalArgumentException("맡을 수 있는 난이도는 HIGH·MID·LOW 중 하나여야 합니다"));
  }

  /**
   * 긴 글 칸(설명·지시)의 변경 감사 기록 — 문구엔 「<라벨> 변경」만 남기고, 전후 값(없으면 빈 문자열)은 메타 old·new<키> 에 둔다. 같으면 아무것도 남기지
   * 않는다.
   */
  private static void recordTextChange(
      List<String> changes,
      Map<String, String> meta,
      String label,
      String metaKey,
      String before,
      String after) {
    if (Objects.equals(before, after)) return;
    changes.add(label + " 변경");
    meta.put("old" + metaKey, Objects.requireNonNullElse(before, ""));
    meta.put("new" + metaKey, Objects.requireNonNullElse(after, ""));
  }

  private String resolveUsername(Long callerId) {
    if (callerId == null) return "system";
    return userRepository.findById(callerId).map(UserResponse::username).orElse("system");
  }

  /**
   * 사용자 관리 행위의 성공 감사 로그 — AGENT 관리(생성·삭제·이름 변경·실행 방식 변경)와 구성원 관리(WP-567: 역할 변경·정지·정지 해제·비밀번호 변경).
   * resource=user, resource_id=대상 사용자 id 로 형식을 맞춘다. callerUsername 은 호출자가 넘긴다: 삭제처럼 대상 행이 사라지기 전에
   * 미리 읽어 둬야 하는 경로가 있어서다.
   */
  private void auditUserAction(
      Long callerId,
      String callerUsername,
      String actionType,
      Long agentId,
      String description,
      Map<String, String> metadata) {
    auditLogService.log(
        callerId,
        callerUsername,
        actionType,
        "user",
        // 대상이 목록 전체인 기록(순서 변경 등)은 대상 id 를 두지 않는다 — "null" 글자로 남지 않게
        agentId == null ? null : String.valueOf(agentId),
        description,
        null,
        null,
        "SUCCESS",
        null,
        metadata);
  }

  /**
   * Phase 5a — AGENT 유저 생성. ADMIN 권한은 컨트롤러의 @RequirePermission 으로 가드한다. password=NULL, kind='AGENT'
   * 로 저장되며, 기본 AGENT 역할을 부여한다(WP-252) — 역할 0개면 project:read/issue:write 등 권한이 전무해 담당 이슈 조회·처리가 403
   * 으로 막히기 때문. 개인 비서 생성 경로(PersonalAssistantService)와 동일한 방식이며, 추가 역할은 ADMIN 이 개별 설정한다.
   */
  @Transactional
  public UserResponse createAgent(Long callerId, CreateAgentRequest req) {
    String username = normalizeAgentUsername(req.username());
    // WP-600: 대소문자 무시로 중복 검사 — SSO 첫 연결 매칭이 대소문자 무시라, 사람 아이디의 대소문자 변형 에이전트가 생기면 그 사람의 연결이 막힌다.
    if (!userRepository.findIdsByUsernameIgnoreCase(username).isEmpty()) {
      throw new UsernameAlreadyExistsException("이미 사용 중인 아이디입니다.");
    }
    if (userRepository.existsByEmail(req.email())) {
      throw new EmailAlreadyExistsException("이미 사용 중인 이메일입니다.");
    }
    // 표시 이름은 구성원과 같은 사람 이름 규칙 — 제로폭 문자만 있는 이름이 그대로 저장됐다(WP-671).
    UserResponse created =
        userRepository.createAgent(username, req.email(), PersonNames.normalize(req.name()));
    // 에이전트를 현재 active 테넌트에 귀속 — 콜백 시 단일-멤버십으로 RLS 컨텍스트가 해석되도록.
    // 인증된 ADMIN 경로이므로 active 테넌트가 반드시 있어야 한다(테넌트 없는 고아 에이전트 방지).
    Long tenantId = TenantContext.get();
    if (tenantId == null) {
      throw new IllegalStateException("에이전트 생성에는 active 테넌트 컨텍스트가 필요합니다.");
    }
    membershipRepository.create(created.id(), tenantId, "ACTIVE");
    // WP-252: 기본 AGENT 역할 부여 — user_role.tenant_id 는 요청 tx 의 GUC(active 테넌트)로 자동 충전된다.
    // AGENT 역할은 테넌트별로 시드돼 있다(V75 + 신규 테넌트 프로비저닝).
    roleRepository
        .findByName("AGENT")
        .ifPresent(role -> userRepository.addRole(created.id(), role.id()));
    String callerUsername = resolveUsername(callerId);
    // 감사 로그 — AGENT_CREATED (action_type, resource=user, resource_id=신규 user id)
    auditUserAction(
        callerId,
        callerUsername,
        "AGENT_CREATED",
        created.id(),
        "AGENT 유저 생성: " + created.username(),
        Map.of("username", created.username(), "name", created.name()));
    return created;
  }

  /**
   * 테넌트 관리자가 새 구성원을 추가한다(고객 콘솔 셀프서비스).
   *
   * <p>계정 생성 + 멤버십(MEMBER) + RBAC 역할(관리자=ADMIN/일반=USER)을 단일 트랜잭션으로 처리한다. 멤버십 직위는 항상 MEMBER — 워크스페이스
   * OWNER 는 셀프서비스로 부여하지 않는다. RBAC 역할 부여(user_role insert)는 현재 테넌트 GUC 하에서 일어난다(RLS). 계정 생성 + 역할 부여는
   * 민감 작업이라 createAgent 와 동일하게 감사 로그를 남긴다. 부여할 역할은 {@link RoleGrantGuard} 로 호출자 권한 안인지
   * 검증한다(WP-2819).
   */
  @Transactional
  public MemberResponse createMember(CreateMemberRequest req, Long callerId) {
    // 인증된 ADMIN 경로이므로 active 테넌트가 반드시 있어야 한다(테넌트 없는 고아 계정 방지) — createAgent 동일 가드.
    Long tenantId = TenantContext.get();
    if (tenantId == null) {
      throw new IllegalStateException("구성원 추가에는 active 테넌트 컨텍스트가 필요합니다.");
    }
    // 아이디 이메일 형식은 CreateMemberRequest 가 검증한다(WP-181).
    String username = req.username().trim();
    // WP-48: 비밀번호를 비우면 SSO 전용 구성원. 워크스페이스 SSO 가 켜져 있어야 한다(아니면 로그인 불가 계정이 생김).
    boolean ssoOnly = req.password() == null || req.password().isBlank();
    if (ssoOnly) {
      if (!tenantRepository.isSsoEnabled(tenantId)) {
        throw new IllegalStateException("SSO 로그인이 꺼져 있어 비밀번호 없이 구성원을 추가할 수 없습니다.");
      }
      // SSO 전용만 소문자 정규화 — 비밀번호 로그인은 아이디 정확 일치라 비밀번호 구성원은 입력값 그대로 둔다.
      username = username.toLowerCase(Locale.ROOT);
    }
    // 아이디(로그인 ID) 중복 → 409. WP-48: SSO 매칭이 대소문자 무시이므로 두 경로 모두 대소문자 무시로 검사한다
    // (대소문자만 다른 계정이 생기면 SSO 매칭이 모호해져 거부된다).
    if (!userRepository.findIdsByUsernameIgnoreCase(username).isEmpty()) {
      throw new UsernameAlreadyExistsException("이미 사용 중인 아이디입니다.");
    }
    // 이메일은 선택값. 공백/널이면 null 로 저장하고, 값이 있으면 중복 검사.
    String email = Texts.blankToNull(req.email());
    if (email != null && userRepository.existsByEmail(email)) {
      throw new EmailAlreadyExistsException("이미 사용 중인 이메일입니다.");
    }
    // WP-2819: 역할을 먼저 조회해 부여 가드를 통과시킨다. WP-599(setUserRoles)와 같은 기준 — ADMIN 이 아니면 자기에게 없는 권한이
    // 담긴 역할(예: ADMIN)로는 구성원을 만들 수 없다. 계정 저장 전에 거절해 롤백에 기대지 않는다(계정 행이 남지 않음).
    Long roleId =
        roleRepository
            .findByName(req.role())
            .orElseThrow(() -> new IllegalStateException("역할이 없습니다: " + req.role()))
            .id();
    roleGrantGuard.requireCanChangeRoles(callerId, List.of(), List.of(roleId));
    // 계정 생성 — 로그인이 검증하는 동일 인코더로. SSO 전용은 password=NULL(비밀번호 로그인 불가).
    String encoded = ssoOnly ? null : passwordEncoder.encode(req.password());
    // WP-572: 이름 앞뒤 공백·보이지 않는 문자를 다듬고, 비거나 제어 문자가 섞인 이름은 거절한다.
    UserResponse user =
        userRepository.save(username, email, encoded, PersonNames.normalize(req.name()));

    // 멤버십 직위는 항상 MEMBER.
    membershipRepository.createWithRole(user.id(), tenantId, "ACTIVE", "MEMBER");

    // RBAC 역할 부여 — 현재 테넌트 GUC 하 user_role insert. 역할 검증은 위에서 끝났다.
    userRepository.setRoles(user.id(), List.of(roleId));

    // 감사 로그 — MEMBER_CREATED (createAgent 의 AGENT_CREATED 와 동형).
    auditLogService.log(
        callerId,
        resolveUsername(callerId),
        "MEMBER_CREATED",
        "user",
        String.valueOf(user.id()),
        "구성원 계정 생성: " + user.username() + " (역할 " + req.role() + ")",
        null,
        null,
        "SUCCESS",
        null,
        Map.of(
            "username",
            user.username(),
            "role",
            req.role(),
            "loginMethod",
            ssoOnly ? "SSO" : "PASSWORD"));

    return new MemberResponse(
        user.id(), user.username(), user.name(), user.email(), req.role(), "ACTIVE");
  }

  /**
   * 관리자가 지울 수 있는 AGENT 인지 확인한다(WP-705) — 현재 워크스페이스 멤버(아니면 404), AGENT 종류(아니면 400), 개인 비서가 아님(403 —
   * 사용자별 비공개라 소유자 것이고, 사용자 행이 개인 비서로 가리키고 있다).
   */
  @Transactional(readOnly = true)
  public UserResponse requireRemovableAgent(Long userId) {
    // user 는 전역 테이블 — 다른 테넌트 에이전트를 건드리지 못하도록 현재 테넌트 멤버만 허용(비멤버는 404).
    requireMember(userId);
    UserResponse user =
        userRepository.findById(userId).orElseThrow(() -> UserNotFoundException.ofId(userId));
    if (!UserKind.isAgent(user.kind())) {
      throw new IllegalArgumentException("AGENT 유저만 삭제할 수 있습니다");
    }
    if (AgentUsernames.isPersonalAssistant(user.username())) {
      throw new PersonalAssistantDeleteForbiddenException("개인 비서는 관리자가 삭제할 수 없습니다");
    }
    return user;
  }

  /**
   * Phase 5a — AGENT 유저 완전 삭제. agent_api_key 는 ON DELETE CASCADE 로 함께 제거된다. ADMIN 가드는 컨트롤러에서 처리.
   * 안전상 AGENT 만 삭제 허용. 기록이 남아 FK 에 막히면 DataIntegrityViolationException — 관리자 삭제는 {@code
   * AgentRemovalService} 가 사용 중지로 대신한다(WP-705).
   */
  @Transactional
  public void deleteAgent(Long callerId, Long userId) {
    UserResponse user = requireRemovableAgent(userId);
    String callerUsername = resolveUsername(callerId);
    // WP-3512: 리스너가 노트 멤버 행을 잠그기 전에 소속 행을 먼저 잠근다 — 이 AI 의 노트 쓰기와 같은 순서(소속 행 → 멤버 행)라야 끝의 CASCADE 가
    // 교착하지 않는다. 여기(AgentRemovalService 의 savepoint 안)에서 잠가야 삭제가 FK 에 막혀 되돌아가면 함께 풀린다.
    membershipRepository.lockForUpdate(userId, TenantContext.require());
    // 행을 지우기 전에 알린다 — 지운 뒤엔 FK CASCADE 가 이 에이전트의 노트 공유 등을 조용히 지워 감사·재검증이 남지 않고, 노트 스페이스
    // 멤버십은 NO ACTION FK 가 삭제를 막는다. 리스너는 같은 트랜잭션에서 동기로 돌아 정상 경로(공유 해제의 기록·감사·재검증, 멤버 제거의 마지막
    // OWNER 보호·변경 알림)를 태운다. 리스너가 거부하면(마지막 OWNER 409) 예외가 그대로 올라가 삭제 전체가 롤백된다.
    publisher.publishEvent(new AgentDeleted(TenantContext.require(), userId, callerId));
    // 남은 참조(이슈·댓글·메시지 등 작성자 NOT NULL FK)가 막으면 DataIntegrityViolationException 이 그대로 올라간다 —
    // AgentRemovalService 가 savepoint 를 되돌려 위 리스너가 한 공유 해제·멤버 제거도 함께 되돌리고 사용 중지로 이어 간다(WP-705).
    userRepository.deleteById(userId);
    auditUserAction(
        callerId, callerUsername, "AGENT_DELETED", userId, "AGENT 유저 삭제: " + user.username(), null);
    // 맨 끝에 등록한다 — 위에서 던지면(FK 로 막힘 → AgentRemovalService 가 savepoint 만 되돌리고 사용 중지로 이어 감) 바깥 트랜잭션은
    // 커밋되므로, 그 전에 등록했다면 살아 있는 AI 의 아바타가 지워진다. 삭제가 끝까지 간 경우에만 커밋 뒤 폴더를 지운다.
    avatarService.deleteAllAfterCommit(userId);
  }

  /**
   * Phase 5a — ADMIN 의 AGENT 이름/식별자/설명(역할, WP-455) 변경. 공통 비서·일반 AGENT 만 대상이며, 개인 비서는 거부(403)한다(소유자만
   * 프로필에서 변경). email 은 변경하지 않는다. 설명은 앞뒤 공백을 걷고, 비었으면 지운다(null).
   *
   * <p>username·name 이 빠지면(null) 저장된 값을 그대로 둔다(WP-2381) — 화면의 각 절이 자기가 고친 칸만 보내, 화면을 연 뒤 다른 곳에서 바뀐
   * 아이디·이름을 옛 값으로 되돌리지 않게. 빠진 username 은 형식·중복 검사를, 빠진 name 은 정규화를 건너뛴다.
   *
   * <p>가드 순서: 존재 → AGENT 종류 → 개인 비서 거부 → 예약 접두어(__assistant_u) 차단 → username 중복(자신 제외).
   */
  @Transactional
  public void renameAgent(Long callerId, Long userId, RenameAgentRequest req) {
    // user 는 전역 테이블 — 다른 테넌트 에이전트를 건드리지 못하도록 현재 테넌트 멤버만 허용(비멤버는 404).
    requireMember(userId);
    UserResponse user =
        userRepository.findById(userId).orElseThrow(() -> UserNotFoundException.ofId(userId));
    if (!UserKind.isAgent(user.kind())) {
      throw new IllegalArgumentException("AGENT 유저만 이름을 변경할 수 있습니다");
    }
    // 개인 비서는 관리자가 변경 불가 — 소유자가 자신의 프로필(/settings/assistant)에서만 변경.
    if (AgentUsernames.isPersonalAssistant(user.username())) {
      throw new PersonalAssistantRenameForbiddenException(
          "개인 비서는 관리자가 변경할 수 없습니다. 소유자가 프로필에서 변경할 수 있어요.");
    }
    // username 을 바꿀 때만 형식·중복을 본다 — 이름만 바꾸는 경우 기존 아이디는 그대로 통과(옛 규칙으로 만든 아이디 포함).
    // WP-2381: username 이 빠지면(null) 그대로 두고 형식·중복 검사도 건너뛴다.
    String username = req.username() == null ? user.username() : req.username().strip();
    if (!username.equals(user.username())) {
      username = normalizeAgentUsername(username);
      // 예약 접두어로 username 을 바꾸면 목록에서 사라지고(개인 비서로 오인) 이후 rename 도 막히므로 차단.
      if (AgentUsernames.isPersonalAssistant(username)) {
        throw new IllegalArgumentException("사용할 수 없는 아이디입니다.");
      }
      // 중복 검사(자신 제외)는 대소문자 무시(WP-600) — 자기 아이디의 대소문자만 바꾸는 것은 허용.
      if (userRepository.findIdsByUsernameIgnoreCase(username).stream()
          .anyMatch(id -> !id.equals(userId))) {
        throw new UsernameAlreadyExistsException("이미 사용 중인 아이디입니다.");
      }
    }
    // 설명·지시: 빠지면(null) 그대로 둔다 — 그 칸을 모르는 옛 화면(배포 중·캐시된 PWA)이나 지시 칸을 숨긴 내부 AI 화면이 저장해도
    // 지워지지 않게. 공백뿐이면 지운다.
    UserRepository.AgentTexts old = userRepository.findAgentTexts(userId);
    String description = keepOrReplace(old.description(), req.description());
    String instructions = keepOrReplace(old.instructions(), req.instructions());
    // 맡을 수 있는 난이도(WP-2245): 빠지면 그대로, 빈 문자열이면 지움(기본으로), 대문자 HIGH|MID|LOW 만 저장 — 그 밖은 400.
    String maxDifficulty = resolveMaxDifficulty(old.maxDifficulty(), req.maxDifficulty());
    // 표시 이름은 만들 때와 같은 사람 이름 규칙(WP-671).
    // WP-2381: name 이 빠지면(null) 옛 값을 정규화 없이 그대로 둔다.
    String name = req.name() == null ? user.name() : PersonNames.normalize(req.name());
    // 감사 로그 — AGENT_RENAMED (이전/이후 username·name 메타).
    // 설명 문구엔 실제로 바뀐 필드만 반영한다 — username 이 그대로인 채 name 만 바뀌면
    // "username → 동일 username" 만 찍혀 변경이 없었던 것처럼 보이는 오해를 방지(#796).
    List<String> changes = new ArrayList<>();
    Map<String, String> meta = new LinkedHashMap<>();
    meta.put("oldUsername", user.username());
    meta.put("newUsername", username);
    meta.put("oldName", user.name());
    meta.put("newName", name);
    if (!user.username().equals(username)) {
      changes.add("아이디 " + user.username() + " → " + username);
    }
    if (!user.name().equals(name)) {
      changes.add("이름 " + user.name() + " → " + name);
    }
    recordTextChange(changes, meta, "설명", "Description", old.description(), description);
    recordTextChange(changes, meta, "지시", "Instructions", old.instructions(), instructions);
    recordTextChange(
        changes, meta, "맡을 수 있는 난이도", "MaxDifficulty", old.maxDifficulty(), maxDifficulty);
    // WP-2381 리뷰 후속: 바뀐 칸이 없으면(빈 PUT({})·같은 값으로 다시 저장) 행을 다시 쓰지 않고 감사 기록도 남기지 않는다 —
    // 화면이 바뀐 칸만 보내게 되면서 아무것도 안 바꾼 저장이 updated_at 만 올리고 「변경 없음」 기록을 쌓지 않게.
    if (changes.isEmpty()) return;
    userRepository.renameAgentIdentity(
        userId, username, name, description, instructions, maxDifficulty);
    auditUserAction(
        callerId,
        resolveUsername(callerId),
        "AGENT_RENAMED",
        userId,
        "AGENT 유저 변경: " + String.join(", ", changes),
        meta);
  }

  /**
   * WP-371 — AGENT 실행 방식(INTERNAL|EXTERNAL) 변경.
   *
   * <p>가드: 현재 테넌트 멤버가 아니거나 AGENT 가 아니면 404(사람은 대상이 아님). EXTERNAL 로 바꾸려는데 공통 비서이거나 누군가의 개인 비서이면 409
   * — 둘 다 AI Chat 을 서버(ai-agent)가 실행해야 하기 때문(판정·락은 {@link AgentRuntimePolicy}). INTERNAL 로의 변경은 항상
   * 허용. 변경 시 AgentRuntimeChanged 이벤트를 발행하고 감사 로그 AGENT_RUNTIME_CHANGED 를 남긴다.
   */
  @Transactional
  public void setAgentRuntime(Long callerId, Long userId, String runtime) {
    // user 는 전역 테이블 — 현재 테넌트 멤버가 아닌 에이전트는 존재 자체를 숨겨 404.
    requireMember(userId);
    // 공통 비서 지정(WorkspaceAssistantService.setAgent)과 같은 에이전트 행 락으로 직렬화 — 검사와 변경 사이 경합 방지.
    agentRuntimePolicy.lock(userId);
    UserResponse user =
        userRepository.findById(userId).orElseThrow(() -> UserNotFoundException.ofId(userId));
    if (!UserKind.isAgent(user.kind())) {
      throw UserNotFoundException.ofId(userId);
    }
    // INTERNAL 로의 변경은 불변식을 깨지 않으므로 항상 허용한다.
    if (AgentRuntime.EXTERNAL.equals(runtime)) {
      agentRuntimePolicy.requireMayBeExternal(userId);
    }
    // 값이 실제로 바뀐 경우에만 true — 같은 값으로의 호출(재시도·중복 클릭)이면 변경 이벤트를 내지 않는다(리스너의 작업 기록 정리·생성이 헛돌지 않게).
    boolean changed = userRepository.updateAgentRuntime(userId, runtime);
    // 같은 트랜잭션 안에서 동기 처리되는 리스너가 이 에이전트의 AI 작업 기록을 실행 방식에 맞게 정리한다(EXTERNAL→INTERNAL 이면 "시작 전" 취소, 반대면
    // 담당 이슈마다 생성).
    // 감사 기록도 바뀐 경우에만 — 같은 값으로의 호출(AI 실행 설정 저장마다 EXTERNAL 로 맞추는 호출 등)이 기록을 쌓지 않게.
    if (!changed) return;
    publisher.publishEvent(new AgentRuntimeChanged(userId, runtime, callerId));
    auditUserAction(
        callerId,
        resolveUsername(callerId),
        "AGENT_RUNTIME_CHANGED",
        userId,
        "AGENT 실행 방식 변경: " + user.username() + " → " + runtime,
        Map.of("username", user.username(), "runtime", runtime));
  }

  @Transactional
  public void updateProfile(Long userId, String rawName, String rawEmail) {
    // WP-572: 이름 앞뒤 공백·보이지 않는 문자를 다듬고, 비거나 제어 문자가 섞인 이름은 거절한다.
    String name = PersonNames.normalize(rawName);
    // WP-1098: 빈 이메일은 「이메일 없음」(null) — 구성원 생성·가입과 같은 규칙. '' 가 그대로 저장돼 다음에 지우는 사람이 '' 끼리 겹쳐 409 를
    // 받았다.
    String email = Texts.blankToNull(rawEmail);
    UserResponse user =
        userRepository.findById(userId).orElseThrow(() -> UserNotFoundException.ofId(userId));

    if (email != null && !email.equals(user.email())) {
      if (userRepository.existsByEmailExcludingUser(email, userId)) {
        // WP-571: 다른 사람이 쓰는 이메일을 문구에 되돌려 싣지 않는다.
        throw new EmailAlreadyExistsException("이미 사용 중인 이메일입니다");
      }
    }

    userRepository.update(userId, name, email);
    // WP-2898: 연락처 목록에 보이는 이름·이메일이 실제로 달라졌을 때만 알린다(공백만 다른 저장·같은 값 재저장은 제외).
    if (!Objects.equals(name, user.name()) || !Objects.equals(email, user.email())) {
      publisher.publishEvent(new MemberProfileChanged(TenantContext.require(), userId));
    }
  }

  /**
   * 본인 비밀번호 변경·최초 설정.
   *
   * @param sessionId 호출한 access 토큰의 세션 id({@code sid}). 최초 설정에서만 살아 있는 로그인인지 확인한다(WP-3542) — 끝난
   *     세션이면 401. 세션 표식 없는 토큰(null)은 확인 없이 받는다. 일반 변경은 확인하지 않는다 — 현재 비밀번호가 본인 확인이다
   * @return 일반 변경이면 바꾼 브라우저 세션이 이어 쓸 새 refresh 토큰(WP-566 — 옛 세션은 모두 폐기된다), 브라우저 세션이 아니거나 SSO 전용 계정의
   *     최초 설정이면 null
   * @throws CurrentPasswordMismatchException 현재 비밀번호가 틀렸거나, 겹친 다른 요청이 먼저 바꾸거나 정했으면(400, WP-3520).
   *     현재 비밀번호 없이 보냈는데 이미 정해져 있으면 같은 400 이지만 새로고침을 안내한다(WP-3542)
   */
  @Transactional(noRollbackFor = CurrentPasswordMismatchException.class)
  public String changePassword(
      Long userId, String currentPassword, String newPassword, String authMethod, UUID sessionId) {
    if (!userRepository.existsById(userId)) throw UserNotFoundException.ofId(userId);
    Optional<String> storedPassword = userRepository.findPasswordById(userId);

    // WP-48: 비밀번호 없는(SSO 전용) 계정의 최초 설정 — 현재 비밀번호 대신 "지금 SSO 로 로그인한 세션"이 본인 확인이다.
    // PAT(swp_)·Internal 인증은 amr 이 없으므로 거부 — 유출된 PAT 가 영구 비밀번호 로그인으로 바뀌는 경로를 막는다.
    if (storedPassword.isEmpty()) {
      if (!AuthDetails.SSO.equals(authMethod)) {
        throw new IllegalArgumentException("SSO 로 로그인한 상태에서만 비밀번호를 설정할 수 있습니다");
      }
      // 해시는 일부러 느린 계산이라 잠그기 전에 해 둔다 — 잠근 채 하면 겹친 로그아웃·갱신이 그만큼 더 기다린다.
      String encodedPassword = passwordEncoder.encode(newPassword);
      // WP-3520: 겹친 최초 설정은 먼저 끝난 것만 남긴다. 이 UPDATE 가 사용자 행을 먼저 잠가 「사용자 행 → 세션」 순서가 된다(WP-3542).
      if (!userRepository.updatePassword(userId, null, encodedPassword)) {
        auditPasswordChangeFailed(userId, resolveUsername(userId), "다른 변경이 먼저 완료됨");
        throw CurrentPasswordMismatchException.alreadySet();
      }
      // WP-3542: 로그아웃으로 끊긴 SSO 로그인의 access 토큰은 만료 전이어도 최초 비밀번호를 정하지 못한다 — 끝난 세션이면 예외로 위 저장까지
      // 롤백된다. 세션을 트랜잭션 끝까지 잠가, 겹친 로그아웃과 차례로 돈다.
      if (sessionId != null) {
        loginSessions.lockAndRequireAlive(sessionId);
      }
      auditLogService.log(
          userId,
          resolveUsername(userId),
          "PASSWORD_SET",
          "user",
          String.valueOf(userId),
          "SSO 전용 계정 비밀번호 설정",
          null,
          null,
          "SUCCESS",
          null,
          null);
      return null;
    }
    // WP-3542: 다른 탭에서 이미 정한 뒤 낡은 「비밀번호 설정」 화면이 보낸 요청이다. 비밀번호를 맞혀 본 것이 아니므로 실패 횟수도 감사도 남기지 않는다.
    if (currentPassword == null) {
      throw CurrentPasswordMismatchException.alreadySet();
    }
    // WP-626: 현재 비밀번호 확인이 대입 창구가 되지 않게 로그인과 같은 계정별 실패 카운터(5회·15분)를 함께 쓴다 — 탈취한 토큰으로
    // 현재 비밀번호를 무제한 추측해 바꿔 계정을 가져가거나, 로그인 잠금을 우회해 비밀번호를 맞혀 보는 길을 막는다.
    String username = resolveUsername(userId);
    if (loginAttemptService.isBlocked(username)) {
      throw new AccountLockedException("비밀번호를 여러 번 틀려 잠시 막았습니다. 15분 뒤 다시 시도해 주세요.");
    }
    // 현재 비밀번호 불일치 시 400 Bad Request로 명확한 한국어 메시지 반환 (#27)
    if (!passwordEncoder.matches(currentPassword, storedPassword.get())) {
      // 카운터와 실패 감사는 불일치 예외에 롤백하지 않는 이 트랜잭션에 함께 남긴다 — 별도 트랜잭션(REQUIRES_NEW)으로 두 번째 커넥션을 빌리면
      // 동시 요청이 풀을 교착시킨다(WP-752).
      loginAttemptService.loginFailed(username);
      auditPasswordChangeFailed(userId, username, "현재 비밀번호 불일치");
      throw new CurrentPasswordMismatchException();
    }
    // WP-3520: 확인한 해시가 그대로일 때만 바꾼다 — 그사이 다른 변경이 끝났으면 입력한 값은 더 이상 현재 비밀번호가 아니다. 틀리게 입력한 것은 아니라
    // 실패 횟수는 건드리지 않고, 횟수 지우기는 바뀐 것이 확정된 뒤에 한다.
    if (!userRepository.updatePassword(
        userId, storedPassword.get(), passwordEncoder.encode(newPassword))) {
      auditPasswordChangeFailed(userId, username, "다른 변경이 먼저 완료됨");
      throw new CurrentPasswordMismatchException();
    }
    loginAttemptService.loginSucceeded(username);
    // WP-567: 본인 비밀번호 변경 기록(행위자=대상=본인).
    auditUserAction(userId, username, "PASSWORD_CHANGED", userId, "비밀번호 변경", null);
    // WP-566: 다른 기기·브라우저 세션을 끊는다(바꾼 브라우저 세션은 돌려준 새 refresh 토큰으로 이어진다).
    return authService.revokeSessionsAfterPasswordChange(userId, TenantContext.get(), authMethod);
  }

  /** 비밀번호 변경 실패 감사 — 틀린 입력과 겹친 변경은 reason 으로 구분한다. */
  private void auditPasswordChangeFailed(Long userId, String username, String reason) {
    auditLogService.log(
        userId,
        username,
        "PASSWORD_CHANGE_FAILED",
        "user",
        String.valueOf(userId),
        "비밀번호 변경 실패 — " + reason,
        null,
        null,
        "FAILURE",
        null,
        null);
  }

  /**
   * 역할 교체(기대값 비교 없음) — AI 확인 카드·내부 호출용. 화면 저장은 4인자 오버로드를 쓴다. 같은 클래스 안 호출은 프록시를 거치지 않으므로 이 오버로드에도
   * {@code @Transactional} 을 둔다(잠금·쓰기가 한 트랜잭션이어야 한다).
   */
  @Transactional
  public void setUserRoles(Long userId, List<Long> roleIds, Long callerId) {
    setUserRoles(userId, roleIds, callerId, null);
  }

  /**
   * 역할 교체. WP-2919: expectedRoleIds(화면이 본 역할 id 집합, 순서 무관)가 서버의 지금 역할과 다르면 {@link
   * MemberConflictException}(409)으로 막는다 — 비교 순서와 기준은 {@link #checkSetRoles}. null 이면 비교하지 않는다.
   */
  @Transactional
  public void setUserRoles(
      Long userId, List<Long> roleIds, Long callerId, List<Long> expectedRoleIds) {
    // WP-420: 판정 전에 테넌트 관리자 잠금(동시 정지·역할 변경과 직렬화).
    Long tenantId = lockTenantAdmins();
    checkSetRoles(userId, roleIds, callerId, tenantId, expectedRoleIds);
    replaceRoles(userId, roleIds, callerId);
  }

  /**
   * WP-420: 현재 테넌트를 확정하고 테넌트 관리자 잠금을 잡은 뒤 그 테넌트 id 를 돌려준다. 마지막 활성 ADMIN 판정 전에 실행 경로(역할 교체·활성 전환)의
   * 첫머리에서 부른다 — 두 관리자가 서로를 동시에 정지·강등하면 둘 다 "2명"을 보고 통과해 0명이 되던 write skew 를 직렬화로 막는다. 사전검증(확인 카드
   * 미리보기)은 잠금 없이 판정한다.
   */
  private Long lockTenantAdmins() {
    Long tenantId = requireTenant();
    userRepository.acquireTenantAdminLock(tenantId);
    return tenantId;
  }

  /**
   * WP-420: 대상이 이 워크스페이스의 활성 ADMIN 이고 그런 ADMIN 이 그 하나뿐인지. 정지·ADMIN 역할 제거가 활성 ADMIN 수를 0으로 만드는지 판정하는
   * 공용 술어 — 대상이 지금 활성 ADMIN 일 때만 수가 줄어드므로 그때만 센다.
   */
  private boolean isLastActiveAdmin(Long userId, Long tenantId) {
    return userRepository.isWorkspaceActiveAdmin(userId, tenantId)
        && userRepository.countActiveAdmins(tenantId) <= 1;
  }

  /**
   * 역할 교체 술어 본체(쓰기 없음) — 존재·테넌트 멤버십·자기 잠금 방지·마지막 활성 ADMIN 보호. 실행/사전검증 양쪽이 공유한다 (#842). 잠금은 실행 경로만
   * 잡는다(사전검증은 확인 카드 미리보기라 잠금 없이 판정한다). expectedRoleIds 가 있으면(화면 저장, WP-2919) 존재·멤버십 검증 바로 뒤에 충돌을 본다
   * — 권한·가드 판정이 낡은 화면 값 기준의 오류를 내기 전에 409 로 다시 읽게 하려는 것이다.
   */
  private void checkSetRoles(
      Long userId, List<Long> roleIds, Long callerId, Long tenantId, List<Long> expectedRoleIds) {
    if (!userRepository.existsById(userId)) {
      throw UserNotFoundException.ofId(userId);
    }
    // 대상이 현재 테넌트 멤버가 아니면 타 테넌트 사용자의 전역 역할을 바꿀 수 없다 (#811).
    requireMember(userId, tenantId);
    List<Long> newRoleIds = roleIds == null ? List.of() : roleIds;
    List<Long> currentRoleIds =
        roleRepository.findByUserId(userId).stream().map(RoleResponse::id).toList();
    // WP-2919: 잠금 안에서 비교하므로 비교와 쓰기 사이에 다른 관리자의 변경이 끼어들지 못한다.
    // 지금 역할이 이미 요청한 역할과 같으면(다른 관리자가 같은 변경을 먼저 함) 덮어쓸 것이 없으니 충돌로 보지 않는다.
    if (expectedRoleIds != null) {
      Set<Long> current = new HashSet<>(currentRoleIds);
      if (!current.equals(new HashSet<>(expectedRoleIds))
          && !current.equals(new HashSet<>(newRoleIds))) {
        throw MemberConflictException.roles();
      }
    }
    // WP-570: 이 워크스페이스에 없는 역할 id(없는 id·다른 테넌트 역할)는 FK 위반(영어 409)이 되기 전에 한국어로 거절한다.
    // role 은 RLS 대상이라 findAll 은 현재 테넌트 역할만 돌려준다.
    if (roleIds != null) {
      Set<Long> known =
          roleRepository.findAll().stream().map(RoleResponse::id).collect(Collectors.toSet());
      if (!known.containsAll(roleIds)) {
        throw new IllegalArgumentException("없는 역할이 포함되어 있습니다");
      }
    }
    // WP-599: ADMIN 이 아니면 자기 권한 안의 역할만 주고뺄 수 있다(role:assign 만으로 자기에게 ADMIN 을 주던 권한 상승 차단).
    roleGrantGuard.requireCanChangeRoles(callerId, currentRoleIds, newRoleIds);
    // WP-728: AI 에게 ADMIN·관리 권한 역할, 사람에게 AGENT 역할을 새로 주지 못한다(이미 가진 것은 그대로 둔다).
    roleKindGuard.requireAssignable(
        userRepository.findById(userId).map(UserResponse::kind).orElse(null),
        currentRoleIds,
        newRoleIds);
    Optional<RoleResponse> adminRole = roleRepository.findByName("ADMIN");
    if (adminRole.isEmpty()) return;
    boolean wouldRemoveAdmin = roleIds == null || !roleIds.contains(adminRole.get().id());
    if (!wouldRemoveAdmin) return;
    // 자기 자신의 ADMIN 역할 제거 차단 — 자기 잠금(self-lockout) 방지 (#57)
    if (userId.equals(callerId)) {
      boolean hasAdminNow =
          roleRepository.findByUserId(userId).stream()
              .anyMatch(r -> r.id().equals(adminRole.get().id()));
      if (hasAdminNow) {
        throw new IllegalArgumentException("자신의 ADMIN 역할은 제거할 수 없습니다");
      }
    }
    // WP-420: 다른 사람이 마지막 활성 ADMIN 의 ADMIN 역할을 빼도 워크스페이스 관리가 불가능해진다 — 정지와 같은 규칙(409).
    // 대상이 지금 이 워크스페이스의 활성 ADMIN 일 때만 수가 줄어드므로 그때만 센다(정지된 ADMIN 의 역할 정리는 허용).
    if (isLastActiveAdmin(userId, tenantId)) {
      throw new IllegalStateException("마지막 활성 ADMIN 의 ADMIN 역할은 제거할 수 없습니다");
    }
  }

  /**
   * 역할명(ADMIN/USER)으로 역할을 교체한다 (#833). AI 확인 카드 경로용 — 에이전트는 roleId 를 알 수 없고, 역할 목록 조회에는 role:read 가
   * 필요해 에이전트에 권한을 더 주게 된다. 이름→id 해석을 서버(=사람 권한으로 실행되는 실행기)에서 수행해 에이전트 권한을 조회 전용으로 유지한다.
   */
  @Transactional
  public void setUserRolesByNames(Long userId, List<String> roleNames, Long callerId) {
    // WP-420: 실행 경로만 판정 전에 테넌트 관리자 잠금(사전검증 validateSetRolesByNames 는 잠금 없음).
    Long tenantId = lockTenantAdmins();
    List<Long> roleIds = resolveRolesByNames(userId, roleNames, callerId, tenantId);
    replaceRoles(userId, roleIds, callerId);
  }

  /**
   * 역할 집합을 통째로 바꾸고, 실제로 달라졌으면 감사 로그를 남긴다(WP-567 — ADMIN 부여 같은 권한 상승을 나중에 추적할 수 있게). 화면(roleId)·AI
   * 확인카드(역할명) 두 실행 경로가 함께 쓴다.
   */
  private void replaceRoles(Long userId, List<Long> roleIds, Long callerId) {
    List<String> before = roleNamesOf(userId);
    userRepository.setRoles(userId, roleIds);
    List<String> after = roleNamesOf(userId);
    if (before.equals(after)) return;
    String beforeText = before.isEmpty() ? "없음" : String.join(", ", before);
    String afterText = after.isEmpty() ? "없음" : String.join(", ", after);
    auditUserAction(
        callerId,
        resolveUsername(callerId),
        "MEMBER_ROLES_CHANGED",
        userId,
        "구성원 역할 변경: " + resolveUsername(userId) + " (" + beforeText + " → " + afterText + ")",
        Map.of("before", String.join(",", before), "after", String.join(",", after)));
  }

  /** 현재 테넌트에서 사용자가 가진 역할 이름(정렬) — 역할 변경 전후 비교용. */
  private List<String> roleNamesOf(Long userId) {
    return roleRepository.findByUserId(userId).stream().map(RoleResponse::name).sorted().toList();
  }

  /**
   * 역할명 기반 역할 교체의 사전검증(dry-run) 진입점 (#842). 확인 카드가 승인 전에 실패를 드러내도록, 쓰기({@code setRoles}) 직전까지의 모든
   * 검증을 수행하되 아무것도 쓰지 않는다. {@link #setUserRolesByNames} 와 같은 {@link #resolveRolesByNames} 를 호출하므로
   * 술어가 두 벌이 되지 않는다.
   *
   * @throws IllegalArgumentException 역할 목록 비어 있음 · 다룰 수 없는 역할 손실 · 역할명 해석 실패 · 자기 ADMIN 제거
   * @throws IllegalStateException 마지막 활성 ADMIN 의 ADMIN 역할 제거 (WP-420)
   * @throws UserNotFoundException 사용자 없음 · 현재 테넌트 비멤버
   */
  @Transactional(readOnly = true)
  public void validateSetRolesByNames(Long userId, List<String> roleNames, Long callerId) {
    resolveRolesByNames(userId, roleNames, callerId, requireTenant());
  }

  /** 역할명 → roleId 해석 + 전체 검증(쓰기 없음). 실행 경로는 반환된 roleIds 로 setRoles 만 수행한다 (#842). */
  private List<Long> resolveRolesByNames(
      Long userId, List<String> roleNames, Long callerId, Long tenantId) {
    if (roleNames == null || roleNames.isEmpty()) {
      throw new IllegalArgumentException("역할이 비어 있습니다");
    }
    // requireMember/존재 검증은 아래 checkSetRoles 가 수행한다 — 여기서 또 부르면 같은 쿼리를 두 번 돈다.
    // setUserRoles 는 역할 집합을 통째로 교체한다. AI 경로는 ADMIN/USER 두 이름만 다룰 수 있으므로,
    // 대상이 그 밖의 역할(업무별 에이전트의 AGENT 역할, 관리자가 부여한 커스텀 역할)을 갖고 있으면
    // 조용히 사라진다 — 개인 비서가 AGENT 역할을 잃고 기능이 멈추는 식이다. 손실이 생길 상황이면
    // 아예 거부하고 설정 화면으로 안내한다(확인 카드 summary 는 LLM 이 쓰는 자유 텍스트라 손실을 못 드러낸다).
    Set<String> keepable = Set.of("ADMIN", "USER");
    List<String> dropped =
        roleRepository.findByUserId(userId).stream()
            .map(RoleResponse::name)
            .filter(name -> !keepable.contains(name) && !roleNames.contains(name))
            .toList();
    if (!dropped.isEmpty()) {
      throw new IllegalArgumentException(
          "이 사용자는 여기서 다룰 수 없는 역할("
              + String.join(", ", dropped)
              + ")을 갖고 있어 역할을 바꿀 수 없습니다. 설정 > 구성원 화면에서 변경하세요.");
    }
    List<Long> roleIds =
        roleNames.stream()
            .map(
                name ->
                    roleRepository
                        .findByName(name)
                        .orElseThrow(() -> new IllegalArgumentException("역할이 없습니다: " + name))
                        .id())
            .toList();
    // 존재·멤버십·자기 잠금 검증은 실행 경로(setUserRoles)와 동일한 술어를 공유한다.
    checkSetRoles(userId, roleIds, callerId, tenantId, null);
    return roleIds;
  }

  /**
   * WP-417: 워크스페이스 관리자의 「활성 상태」 토글 — 전역 계정(user.is_active)이 아니라 <b>현재 워크스페이스 멤버십</b>만
   * 정지(SUSPENDED)·재개(ACTIVE)한다. 전역 값을 바꾸면 한 워크스페이스에서 끈 사용자가 다른 워크스페이스·운영자 콘솔 로그인까지 막혔다. 정지된 멤버는 이
   * 워크스페이스 선택·토큰 갱신·구성원 검색·담당자 지정에서 빠지고(ACTIVE 멤버십 술어), 다른 워크스페이스는 그대로 쓴다.
   */
  @Transactional
  public void setUserActive(Long userId, boolean active, Long callerId) {
    setUserActive(userId, active, callerId, null);
  }

  /**
   * 활성 전환. WP-2919: expectedActive(화면이 본 활성 여부)가 서버의 지금 값과 다르면 {@link
   * MemberConflictException}(409)으로 막는다 — 비교 순서와 기준은 {@link #checkSetActive}. null 이면 비교하지 않는다.
   */
  @Transactional
  public void setUserActive(Long userId, boolean active, Long callerId, Boolean expectedActive) {
    // WP-420: 판정 전에 테넌트 관리자 잠금(사전검증 validateSetActive 는 잠금 없음).
    Long tenantId = lockTenantAdmins();
    checkSetActive(userId, active, callerId, tenantId, expectedActive);
    int changed =
        membershipRepository.updateStatus(
            userId,
            tenantId,
            active ? MembershipRepository.STATUS_ACTIVE : MembershipRepository.STATUS_SUSPENDED);
    // WP-420: 실제로 ACTIVE→SUSPENDED 로 바뀐 경우에만 커밋 후 그 사용자의 열린 연결(SSE·노트 공동편집)을 닫거나 재검증하게 알린다.
    // 이미 정지된 멤버를 다시 끄는 멱등 호출은 아무것도 내보내지 않는다. 새 요청은 JWT 필터가 멤버십으로 막는다.
    if (!active && changed > 0)
      publisher.publishEvent(new WorkspaceMembershipSuspended(tenantId, userId));
    // WP-1058: 정지를 풀면(SUSPENDED→ACTIVE) 그 사람이 다시 부서 구성원으로 세어진다 — 부서 구성원을 사람 행으로 펼쳐 두는 채널이 다시 넣게,
    // 그 사람이 직접 속한 조직도 부서와 상위 부서의 구성원이 늘었다고 알린다(정지 때 부서로만 들어와 있던 채널에서 빠졌다).
    if (active && changed > 0) {
      List<Long> departments = userGroupRepository.findDepartmentIdsWithAncestorsOf(userId);
      if (!departments.isEmpty()) {
        publisher.publishEvent(new DepartmentMembersGrown(tenantId, departments, List.of(userId)));
      }
    }
    // WP-567: 실제로 상태가 바뀐 경우에만 정지·정지 해제를 기록한다(멱등 호출은 남기지 않는다).
    if (changed > 0) {
      String target = resolveUsername(userId);
      auditUserAction(
          callerId,
          resolveUsername(callerId),
          active ? "MEMBER_REACTIVATED" : "MEMBER_SUSPENDED",
          userId,
          (active ? "구성원 정지 해제: " : "구성원 정지: ") + target,
          null);
    }
  }

  /**
   * 활성/비활성 전환 가능 여부만 판정한다(쓰기 없음). #842 — 확인 카드 사전검증(dry-run)과 실행 경로가 공유하는 술어. {@link
   * #setUserActive} 도 같은 본체(checkSetActive)를 호출하므로 술어 포크가 없다.
   *
   * @throws UserNotFoundException 사용자 없음 · 현재 테넌트 비멤버(정지된 멤버는 멤버로 본다 — 재활성화 가능, WP-417)
   * @throws IllegalStateException 마지막 활성 ADMIN 을 비활성화하려 함 · 계정 자체가 비활성이라 활성화할 수 없음(WP-2921)
   */
  @Transactional(readOnly = true)
  public void validateSetActive(Long userId, boolean active, Long callerId) {
    checkSetActive(userId, active, callerId, requireTenant(), null);
  }

  /**
   * {@link #validateSetActive} 술어 본체 — 실행 경로는 잠금과 함께 이미 확정한 테넌트를 넘긴다. expectedActive 가 있으면(화면 저장,
   * WP-2919) 멤버십 검증 바로 뒤에 충돌을 본다 — 위임 상한·공통 비서·마지막 ADMIN 판정이 낡은 화면 값 기준의 오류를 내기 전에 409 로 다시 읽게 하려는
   * 것이다.
   *
   * @throws IllegalStateException 계정 자체가 비활성이라 활성화할 수 없음(WP-2921)
   */
  private void checkSetActive(
      Long userId, boolean active, Long callerId, Long tenantId, Boolean expectedActive) {
    UserResponse target = loadUser(userId); // 존재하지 않으면 UserNotFoundException — 기존 existsById 자리
    // WP-568: 자기 자신 정지 차단 — 자기 ADMIN 제거(#57)와 같은 자기 잠금 방지. 화면만 막으면 API·AI 확인카드 경로로 잠길 수 있었다.
    if (!active && userId.equals(callerId)) {
      throw new IllegalArgumentException("자기 자신은 정지할 수 없습니다");
    }
    // 대상이 현재 테넌트 멤버가 아니면 타 테넌트 사용자를 비활성화할 수 없다 (#811).
    String membershipStatus = requireMember(userId, tenantId);
    // WP-2919: 잠금 안 비교 — 화면의 isActive 와 같은 기준(WorkspaceActive.of: 계정 활성 && 멤버십 ACTIVE)으로 지금 값을 만든다.
    // 멤버십만 보면 계정이 꺼진 채 멤버십이 ACTIVE 인 구성원은 화면(false)과 늘 어긋나 영구 409 가 된다.
    // 지금 값이 이미 요청한 값과 같으면(다른 관리자가 같은 변경을 먼저 함) 덮어쓸 것이 없으니 충돌로 보지 않는다.
    if (expectedActive != null) {
      boolean currentlyActive = WorkspaceActive.of(target.isActive(), membershipStatus);
      if (currentlyActive != expectedActive && currentlyActive != active) {
        throw MemberConflictException.active();
      }
    }
    // WP-2921: 계정 자체가 꺼져 있으면 멤버십만 바꿔도 아무것도 안 바뀐다 — 성공으로 가장하지 않고 거절한다.
    // 확인 카드 사전검증(validateSetActive)도 같은 술어를 쓰므로 실행 전에 같은 이유로 막힌다.
    // 위치는 멤버십·충돌 검사(WP-2919) 바로 뒤 — 대상의 상태에 관한 판정이라 호출자 권한 검사(roleGrantGuard) 전에 둔다.
    if (active && !target.isActive()) {
      throw new IllegalStateException("계정 자체가 비활성이라 워크스페이스 활성 상태를 켜 수 없습니다");
    }
    // WP-729: 역할 할당(WP-599)과 같은 위임 상한 — 자기보다 넓은 권한을 가진 구성원(관리자 등)은 정지·해제하지 못한다.
    // 호출자 없음(null)은 사람 요청이 아닌 내부 호출이다 — API·확인 카드·AI 삭제 경로는 늘 로그인한 호출자를 넘긴다.
    if (callerId != null) roleGrantGuard.requireCanManageUser(callerId, userId);
    // WP-1075: 공통 비서는 지정을 먼저 풀어야 끌 수 있다 — 지정을 둔 채 정지하면 개인 비서 없는 구성원 모두의 AI 대화가 정지된 AI 로 돈다.
    // 에이전트 삭제(AgentRemovalService)가 지정을 먼저 푸는 것과 같은 불변식이다.
    if (!active && workspaceAssistantRepository.findAgentId().filter(userId::equals).isPresent()) {
      throw new IllegalStateException("공통 비서는 지정을 해제한 뒤 비활성화할 수 있습니다");
    }
    // 마지막 활성 ADMIN 비활성화 방지 — 모든 ADMIN이 잠기면 시스템 관리 불가 (#146).
    // WP-417: 활성 ADMIN 수는 현재 워크스페이스 기준 — 다른 워크스페이스의 정지는 영향 없다. 대상이 지금 이 워크스페이스의 활성 ADMIN 일 때만
    // 끄기가 그 수를 줄이므로 그때만 검사한다(이미 정지된 대상을 다시 끄는 것은 멱등 no-op).
    if (!active && isLastActiveAdmin(userId, tenantId)) {
      throw new IllegalStateException("마지막 활성 ADMIN 계정은 비활성화할 수 없습니다");
    }
  }
}
