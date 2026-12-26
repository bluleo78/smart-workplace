package com.workplace.project.service;

import static com.workplace.global.realtime.ResourceChangedEvent.OP_CREATED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_DELETED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_UPDATED;

import com.workplace.global.dto.PageResponse;
import com.workplace.global.security.PermissionChecker;
import com.workplace.global.tenant.MembershipGuard;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.WorkspaceActive;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.overview.status.ProjectStatusSummaryRepository;
import com.workplace.issue.overview.status.StatusSummaryInterval;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.EpicChildDetacher;
import com.workplace.issue.service.IssueTypeService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.MemberAgentGroup;
import com.workplace.project.dto.MemberResponse;
import com.workplace.project.dto.MemberRow;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.dto.UpdateMemberRoleRequest;
import com.workplace.project.dto.UpdateProjectRequest;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.exception.ProjectConflictException;
import com.workplace.project.exception.ProjectCopySourceException;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.outbound.ProjectChangeNotifier;
import com.workplace.project.repository.ProjectIssueSequenceRepository;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.repository.ProjectMemberRepository.MemberPreview;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.user.dto.UserKind;
import com.workplace.user.exception.UserNotFoundException;
import com.workplace.user.repository.UserRepository;
import java.time.OffsetDateTime;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 프로젝트 도메인 서비스. 프로젝트 CRUD + 멤버십 관리. 모든 쓰기 메서드는 단일 트랜잭션 내에서 (생성/시퀀스 초기화, 역할 변경 + OWNER 보호 등) 일관성 유지.
 */
@Service
@RequiredArgsConstructor
@Transactional
public class ProjectService {

  /** 프로젝트 카드에 보이는 멤버 이름 수 — 나머지는 「외 N명」으로 센다. */
  private static final int MEMBER_PREVIEW_NAMES = 3;

  private final ProjectRepository projectRepository;
  private final ProjectMemberRepository memberRepository;
  private final PersonalAssigneeGuard personalAssigneeGuard;
  private final ProjectIssueSequenceRepository sequenceRepository;
  private final ProjectAccessGuard accessGuard;
  private final PermissionChecker permissionChecker;
  private final IssueTypeService issueTypeService;
  private final PersonalProjectProvisioner provisioner;
  private final UserRepository userRepository;
  private final IssueRepository issueRepository;
  private final IssueAssigneeRepository issueAssigneeRepository;
  private final ProjectMemberDeparture departure;
  private final ProjectMemberLocks memberLocks;
  private final MembershipGuard membershipGuard;
  private final ProjectChangeNotifier changeNotifier;

  /** 원본 프로젝트의 설정을 새 프로젝트로 복사한다(WP-2975). */
  private final ProjectSettingsCopier settingsCopier;

  private final ProjectStatusSummaryRepository
      statusSummaryRepository; // 간격 변경 시 다음 실행 시각을 당긴다(WP-1479)

  /** WP-1038 프로젝트 삭제 때 다른 프로젝트와 걸린 에픽 부모 관계를 뗀다. */
  private final EpicChildDetacher epicChildDetacher;

  /**
   * 프로젝트 생성. typeOrDefault() 가 PERSONAL 이면 개인 프로젝트(key 자동 생성) 경로, TEAM/OPEN 이면 공유 프로젝트 경로. 공유
   * 프로젝트(TEAM·OPEN)는 key 필수·OWNER 등록·이슈 시퀀스 초기화·시스템 유형 4종(TASK/BUG/STORY/CHORE) 시드로 구조가 동일하며, 저장되는
   * type 값만 다르다. 지원하지 않는 유형(TEAM/PERSONAL/OPEN 외)은 입력 오류라 IllegalArgumentException(400)으로
   * 거부(WP-1595).
   */
  public ProjectResponse create(Long callerId, CreateProjectRequest req) {
    // 원본까지 확인한 결과를 그대로 받아 복사에 쓴다 — 원본을 두 번 읽지 않는다(WP-2975).
    Optional<ProjectRow> source = validateCreatable(callerId, req);
    if ("PERSONAL".equals(req.typeOrDefault())) {
      return provisioner.createPersonal(callerId, req.name(), req.description(), false);
    }
    // TEAM/OPEN 공통 경로 — 구조 동일, 저장되는 type 만 다르다.
    String type = req.typeOrDefault();
    ProjectRow row =
        projectRepository.insert(req.key(), req.name(), req.description(), callerId, type, false);
    memberRepository.insert(row.id(), callerId, "OWNER");
    sequenceRepository.initialize(row.id());
    // TEAM/OPEN 공유 프로젝트 — EPIC 포함 6종 시드.
    issueTypeService.seedSystemTypes(row.id(), true);
    // 원본 설정 가져오기(WP-2975) — 시스템 유형 시드 뒤·생성 이벤트 앞, 같은 트랜잭션. 실패하면 프로젝트도 만들어지지 않는다.
    source.ifPresent(src -> settingsCopier.copy(row, src, req.effectiveCopyItems(), callerId));
    // 멤버 등록 이후에 발행해야 수신자(생성자)가 명단에 포함된다. PERSONAL 경로는 호출자 본인만 쓰므로 발행하지 않는다.
    changeNotifier.changed(
        ProjectChangeNotifier.RESOURCE_PROJECT, OP_CREATED, row, row.id(), callerId);
    // 생성자는 항상 OWNER — viewerIsMember=true
    // 버전 변경 가능 여부(WP-2264) — 생성자는 OWNER 라 회사 역할 project:manage 또는 version:manage 가 있으면 true.
    return ProjectResponse.from(
        row, true, "OWNER", accessGuard.canManageVersionsAs("OWNER", callerId));
  }

  /**
   * 프로젝트 생성 가능 여부만 판정한다(쓰기 없음). #842 — 확인 카드 사전검증(dry-run)과 실행 경로가 같은 술어를 공유해, 승인 후에야 드러나던 실패를 카드
   * 표시 시점에 미리 잡기 위한 공개 진입점. {@link #create} 가 그대로 호출하므로 술어가 두 벌이 되지 않는다.
   *
   * <p>PERSONAL 은 provisioner 가 key 를 자동 생성하므로 key/중복 검증 대상이 아니다 — 원본 지정 검사만 하고 통과시킨다.
   *
   * <p>검증 순서(WP-2975): 입력 오류 400(원본·가져올 설정 짝, 유형) → 키 충돌 409 → 원본 확인 404·403. 원본 권한은 호출자 기준이라 호출자
   * id 를 받는다.
   *
   * @return 가져올 원본 프로젝트(권한 확인을 마친 행). 원본을 지정하지 않았으면 비어 있다
   * @throws IllegalArgumentException 지원하지 않는 유형 · 공유 프로젝트의 key 누락 · 원본·가져올 설정 짝 오류 — 입력 오류라
   *     400(WP-1595)
   * @throws ProjectConflictException key 중복 · 삭제된 프로젝트의 key — 기존 데이터와의 충돌이라 409
   * @throws ProjectCopySourceException 원본이 없음(404) · 개인 프로젝트이거나 호출자가 원본 멤버도 관리자도 아님(403)
   */
  @Transactional(readOnly = true)
  public Optional<ProjectRow> validateCreatable(Long callerId, CreateProjectRequest req) {
    String type = req.typeOrDefault();
    validateCopyRequest(req, type);
    if ("PERSONAL".equals(type)) {
      return Optional.empty();
    }
    // 잘못된 type·key 누락은 요청 자체의 입력 오류다 — 409(충돌)로 내면 빈 key(@Pattern → 400)와 같은 부류인데 상태 코드가
    // 갈렸다. IllegalArgumentException 은 GlobalExceptionHandler 가 메시지 그대로 400 으로 돌려준다(WP-1595).
    if (!"TEAM".equals(type) && !"OPEN".equals(type)) {
      throw new IllegalArgumentException(
          "지원하지 않는 프로젝트 유형입니다: " + type + " — TEAM·OPEN·PERSONAL 중 하나여야 합니다");
    }
    if (req.key() == null || req.key().isBlank()) {
      // 화면은 서버 message 를 「프로젝트 키」 칸 밑에 그대로 보여 주므로 영문 key 대신 화면 라벨과 같은 말로 적는다(WP-2959).
      throw new IllegalArgumentException("공유 프로젝트는 프로젝트 키가 필요합니다");
    }
    if (projectRepository.existsByKey(req.key())) {
      // 삭제된 프로젝트의 key 도 예약해 둔다(옛 이슈 키 참조가 새 프로젝트를 가리키지 않게) — 목록에 없는 프로젝트라
      // 「이미 사용 중」만으로는 이유를 알 수 없으니 삭제된 프로젝트 몫임을 알린다(WP-692). 두 문구 모두 영문 key 대신 화면 라벨 「프로젝트
      // 키」로 적는다(WP-2959).
      if (projectRepository.existsDeletedByKey(req.key())) {
        throw new ProjectConflictException(
            "삭제된 프로젝트가 쓰던 프로젝트 키라 다시 쓸 수 없습니다: " + req.key() + " — 다른 키를 써 주세요");
      }
      throw new ProjectConflictException("이미 사용 중인 프로젝트 키입니다: " + req.key());
    }
    return resolveSource(callerId, req);
  }

  /**
   * 원본·가져올 설정 짝 검사(WP-2975) — 모두 요청 자체의 입력 오류라 400. copyItems 만 있고 원본이 없거나, 원본이 있는데 설정을 비워 보냈거나, 개인
   * 프로젝트에 원본을 지정한 경우를 한국어 문구로 거절한다.
   */
  private void validateCopyRequest(CreateProjectRequest req, String type) {
    if (!req.hasSource()) {
      if (req.copyItems() != null) {
        throw new IllegalArgumentException("가져올 원본 프로젝트를 고르세요");
      }
      return;
    }
    if ("PERSONAL".equals(type)) {
      throw new IllegalArgumentException("개인 프로젝트는 설정을 가져올 수 없습니다");
    }
    if (req.copyItems() != null && req.effectiveCopyItems().isEmpty()) {
      throw new IllegalArgumentException("가져올 설정을 하나 이상 고르세요");
    }
  }

  /**
   * 원본 프로젝트를 찾아 호출자가 가져올 수 있는지 확인한다(WP-2975). 없거나 삭제됨 → 404, 개인 프로젝트이거나 호출자가 멤버(보기 전용 포함)도 ADMIN 도
   * 아님 → 403. {@code assertMember}/{@code assertReadable} 은 TEAM 비멤버에게 숨김 404 를 내므로 쓰지 않고 직접 판정한다 —
   * 화면이 「권한 없음」과 「없음」을 구별해 안내해야 한다.
   */
  private Optional<ProjectRow> resolveSource(Long callerId, CreateProjectRequest req) {
    if (!req.hasSource()) {
      return Optional.empty();
    }
    ProjectRow source =
        projectRepository
            .findByKey(req.sourceKey())
            .orElseThrow(() -> new ProjectCopySourceException(HttpStatus.NOT_FOUND));
    // 가져오기는 원본을 읽기만 하므로 보기 전용(VIEWER) 멤버도 된다(WP-3065 리뷰) — 쓸 수 있는 멤버만 보는 isMemberOrAdmin 대신 역할 유무로
    // 본다.
    if (source.isPersonal() || accessGuard.viewerRole(source, callerId) == null) {
      throw new ProjectCopySourceException(HttpStatus.FORBIDDEN);
    }
    return Optional.of(source);
  }

  /**
   * 사용자에게 보이는 프로젝트 목록 페이지 조회. 조회 전에 기본 개인 프로젝트가 없으면 지연 프로비저닝(HUMAN 한정)한다 — provisioner 의
   * REQUIRES_NEW 서브 트랜잭션이 먼저 커밋되므로 본 readOnly 조회가 깨끗한 커넥션에서 기본 프로젝트를 볼 수 있다. ADMIN 은 전체, 일반 사용자는 본인
   * 멤버 프로젝트만. 배치 집계(N+1 회피): 상태별 이슈 수·멤버 이름·(멤버 없는 경우용) 소유자 이름을 한 쿼리씩 조회.
   */
  @Transactional(readOnly = true)
  public PageResponse<ProjectResponse> list(Long callerId, int page, int size) {
    // 이미 있으면(대부분) 이 readOnly 트랜잭션의 커넥션으로 확인만 하고 끝낸다 — 매번 REQUIRES_NEW 로 두 번째 커넥션을 빌리면 동시 목록 조회가 풀
    // 크기를 넘을 때 서로를 기다리며 멈춘다(WP-751). 없을 때(첫 방문)만 별도 트랜잭션으로 만든다.
    if (provisioner.needsDefaultPersonal(callerId))
      provisioner.ensureDefaultPersonalInNewTx(callerId);
    return queryProjects(callerId, page, size);
  }

  /**
   * 프로젝트 목록 조회·집계 — 지연 프로비저닝({@link PersonalProjectProvisioner#ensureDefaultPersonal})과 분리한 순수 조회
   * 경로. 프로비저닝은 readOnly 외부 트랜잭션에서 쓰기를 위해 REQUIRES_NEW 로 커밋되므로 테스트의 롤백으로 격리되지 않는다 — 집계/RLS 동작은 이
   * 메서드를 @Transactional 테스트에서 직접 호출해 커밋 없이 검증한다.
   */
  @Transactional(readOnly = true)
  public PageResponse<ProjectResponse> queryProjects(Long callerId, int page, int size) {
    boolean isAdmin = permissionChecker.userHasRole(callerId, "ADMIN");
    long total = projectRepository.countForUser(callerId, isAdmin);
    List<ProjectRow> rows = projectRepository.findAllForUser(callerId, isAdmin, page, size);

    // 배치 집계(N+1 회피): 상태별 이슈 수 + 멤버 이름 + 소유자 이름(멤버 없는 프로젝트 폴백용)
    List<Long> projectIds = rows.stream().map(ProjectRow::id).toList();
    var statusCounts = issueRepository.countByStatusForProjects(projectIds);
    var memberPreviews =
        memberRepository.findMemberPreviewsByProjects(projectIds, MEMBER_PREVIEW_NAMES);
    // 내 역할도 한 번에(WP-1129) — 행마다 멤버 행·부서 상위 재귀를 다시 보지 않게.
    var roles = memberRepository.findRolesByProjects(projectIds, callerId);
    var ownerNames = userRepository.findNamesByIds(rows.stream().map(ProjectRow::ownerId).toList());
    // 버전 변경 판정용 호출자 권한은 한 번만 읽는다(WP-2264) — 행마다 권한을 다시 조회하지 않게.
    boolean hasProjectManage = permissionChecker.hasPermission(callerId, "project:manage");
    boolean hasVersionManage = permissionChecker.hasPermission(callerId, "version:manage");

    List<ProjectResponse> content =
        rows.stream()
            .map(
                row -> {
                  var byStatus = statusCounts.getOrDefault(row.id(), Map.of());
                  int all = byStatus.values().stream().mapToInt(Integer::intValue).sum();
                  int canceled = byStatus.getOrDefault(IssueStatuses.CANCELED, 0);
                  int done = byStatus.getOrDefault(IssueStatuses.DONE, 0);
                  int issueTotal = all - canceled; // 취소는 진행률 분모에서 제외

                  var preview = memberPreviews.get(row.id());
                  if (preview == null) {
                    // 멤버 행이 없으면 소유자로 폴백(개인 프로젝트 등)
                    String owner = ownerNames.get(row.ownerId());
                    preview =
                        owner == null
                            ? new MemberPreview(0, List.of())
                            : new MemberPreview(
                                1, List.of(new MemberPreview.Member(row.ownerId(), owner)));
                  }
                  // 이름과 id 는 같은 명단에서 꺼내 순서가 같다(WP-3643)
                  List<String> topNames =
                      preview.top().stream().map(MemberPreview.Member::name).toList();
                  List<Long> topIds = preview.top().stream().map(MemberPreview.Member::id).toList();
                  // 목록은 findAllForUser 가 이미 "멤버이거나 OPEN" 행만 반환.
                  // OPEN 비멤버는 목록에는 노출되지 않으므로 여기 도달한 행은 멤버로 간주해도 무방.
                  // role 은 실효 멤버 역할(직접·부서)만이다 — ADMIN 의 비멤버 프로젝트는 null 이고, ADMIN 열람은 viewerIsMember
                  // 가 따로 본다.
                  String role = roles.get(row.id());
                  return ProjectResponse.from(
                      row,
                      issueTotal,
                      done,
                      preview.count(),
                      topNames,
                      topIds,
                      viewerIsMember(row, role, isAdmin),
                      role,
                      ProjectAccessGuard.viewerCanManageVersions(
                          row, role, isAdmin, () -> hasProjectManage, () -> hasVersionManage));
                })
            .toList();

    int totalPages = (size == 0) ? 0 : (int) Math.ceil((double) total / size);
    return new PageResponse<>(content, page, size, total, totalPages);
  }

  /** 단일 프로젝트 조회. read 진입점 — OPEN 은 테넌트 전원, TEAM/PERSONAL 은 멤버/소유자만(assertReadable). */
  @Transactional(readOnly = true)
  public ProjectResponse get(Long callerId, String projectKey) {
    ProjectRow project = accessGuard.assertReadable(projectKey, callerId);
    // viewerIsMember: 멤버 여부를 서버에서 계산해 프론트 재파생 방지.
    String role = memberRole(project, callerId);
    boolean isAdmin = permissionChecker.userHasRole(callerId, "ADMIN");
    return ProjectResponse.from(
        project,
        viewerIsMember(project, role, isAdmin),
        role,
        canManageVersions(project, role, isAdmin, callerId));
  }

  /**
   * 응답 viewerCanManageVersions — {@link ProjectAccessGuard#canManageVersions} 와 같은 규칙을 이미 읽은
   * 역할·ADMIN 여부로 계산한다. 개인 프로젝트는 버전을 쓰지 않으므로(VERSION_PERSONAL_PROJECT) 늘 false — 버튼이 보였다가 400 으로 끝나지
   * 않게.
   */
  private boolean canManageVersions(
      ProjectRow project, String role, boolean isAdmin, Long callerId) {
    return ProjectAccessGuard.viewerCanManageVersions(
        project,
        role,
        isAdmin,
        () -> permissionChecker.hasPermission(callerId, "project:manage"),
        () -> permissionChecker.hasPermission(callerId, "version:manage"));
  }

  /**
   * 호출자의 실제 멤버 역할(OWNER/MEMBER/VIEWER, 아니면 null) — 응답 viewerRole(WP-1011). ADMIN 우회 없이 멤버 행 한 번만
   * 본다.
   */
  private String memberRole(ProjectRow project, Long callerId) {
    return memberRepository.find(project.id(), callerId).map(MemberRow::role).orElse(null);
  }

  /**
   * 응답 viewerIsMember — 멤버이거나 ADMIN(개인 프로젝트 제외, {@link ProjectAccessGuard#isMemberOrAdmin} 과 같은
   * 규칙). 이미 읽은 역할·ADMIN 여부로 계산해 목록 항목마다 멤버 행을 다시 읽지 않는다.
   */
  private static boolean viewerIsMember(ProjectRow project, String role, boolean isAdmin) {
    // 보기 전용(VIEWER)은 멤버이되 쓸 수 있는 멤버가 아니다 — 화면의 쓰기 버튼 게이트(WP-3065).
    return ProjectAccessGuard.isWriterRole(role) || (isAdmin && !project.isPersonal());
  }

  /**
   * 프로젝트 이름/설명 부분 수정(#858) — 넘어온 필드만 바꾼다. 메타데이터 변경은 OWNER(또는 ADMIN) 만 허용 — softDelete/멤버 관리와 일관.
   */
  public ProjectResponse update(Long callerId, String projectKey, UpdateProjectRequest req) {
    ProjectRow project = accessGuard.assertWithRole(projectKey, callerId, "OWNER");
    // 비멤버 댓글 허용(WP-1495)은 접수함(OPEN) 프로젝트에서만 켤 수 있다 — 다른 유형은 비멤버가 읽지도 못한다.
    if (Boolean.TRUE.equals(req.nonMemberComment()) && !"OPEN".equals(project.type())) {
      throw new IllegalArgumentException("접수함 프로젝트에서만 켤 수 있습니다.");
    }
    projectRepository.update(
        project.id(),
        req.name(),
        req.description(),
        Boolean.TRUE.equals(req.clearDescription()),
        req.repositoryUrl(),
        req.repositoryBranch(),
        req.nonMemberComment(),
        req.viewerComment(), // WP-3067 — 보기 전용 멤버 댓글, 위 OWNER 확인을 이미 통과했고 접수함도 허용
        req.statusSummaryInterval());
    // 간격을 바꾸면 다음 요약 시각을 새 간격 안으로 당긴다(WP-1479) — 간격을 줄였는데 옛 긴 간격이 끝나길 기다리지 않게.
    if (req.statusSummaryInterval() != null) {
      statusSummaryRepository.pullNextRunForward(
          project.id(),
          OffsetDateTime.now()
              .plus(StatusSummaryInterval.parse(req.statusSummaryInterval()).duration()));
    }
    ProjectRow updated =
        projectRepository
            .findById(project.id())
            // WP-2946 — 수정 직후 삭제 경합으로 사라진 경우도 키를 싣지 않고 같은 안내 문구로 404 를 낸다.
            .orElseThrow(ProjectNotFoundException::hidden);
    // 이름이 실제로 바뀌었는지 싣는다(WP-1480) — 프로젝트 노트 공간이 이름 변경일 때만 공간 이름을 따라 바꾸게(설명만 고친 수정에 사용자가 고른 공간
    // 이름이 덮이지 않게).
    boolean nameChanged = !java.util.Objects.equals(project.name(), updated.name());
    changeNotifier.changed(
        ProjectChangeNotifier.RESOURCE_PROJECT,
        OP_UPDATED,
        updated,
        updated.id(),
        callerId,
        Map.of("nameChanged", nameChanged));
    // update 는 OWNER(또는 ADMIN 우회)만 가능 — 업데이트 성공 시 항상 viewerIsMember. 역할은 실제 멤버 행으로.
    String role = memberRole(updated, callerId);
    boolean isAdmin = permissionChecker.userHasRole(callerId, "ADMIN");
    return ProjectResponse.from(
        updated, true, role, canManageVersions(updated, role, isAdmin, callerId));
  }

  /**
   * 프로젝트 soft-delete. OWNER 권한 필요. WP-1038 — 지우기 전에 다른 프로젝트와 걸린 에픽 부모 관계를 두 방향 모두 뗀다(이력·알림 포함). 지운
   * 프로젝트의 에픽을 가리키는 남의 하위가 사라진 에픽에 묶여 있거나, 지운 프로젝트 이슈가 남의 에픽 진행률에 계속 세지지 않게 한다.
   */
  public void softDelete(Long callerId, String projectKey) {
    ProjectRow project = checkDeletable(callerId, projectKey);
    // 프로젝트 행을 먼저 쓰기 잠금한다 — 이 프로젝트 에픽에 다른 프로젝트 하위를 붙이는 요청(프로젝트 공유 잠금)과 차례를 세워, 떼기 뒤에 커밋된 하위가 지운
    // 프로젝트 에픽에 묶여 남지 않게 한다. 그사이 다른 요청이 지웠으면 없는 프로젝트다.
    if (!projectRepository.lockForUpdate(project.id())) {
      // WP-2946 — 경합에 밀린 404 도 키를 싣지 않고 순차 재삭제와 같은 안내 문구로 낸다.
      throw ProjectNotFoundException.hidden();
    }
    epicChildDetacher.detachCrossProject(callerId, project.id());
    projectRepository.softDelete(project.id());
    changeNotifier.changed(
        ProjectChangeNotifier.RESOURCE_PROJECT, OP_DELETED, project, project.id(), callerId);
  }

  /**
   * 삭제 가능 여부만 판정한다(쓰기 없음). #842 — 확인 카드 사전검증(dry-run)과 실행 경로가 공유하는 술어. {@link #softDelete} 가 같은
   * {@link #checkDeletable} 을 호출하므로 술어 포크가 없다.
   *
   * @throws ProjectNotFoundException 프로젝트 없음
   * @throws ProjectAccessDeniedException OWNER 아님
   * @throws ProjectConflictException 기본 개인 프로젝트
   */
  @Transactional(readOnly = true)
  public void validateDeletable(Long callerId, String projectKey) {
    checkDeletable(callerId, projectKey);
  }

  /** 삭제 술어 본체 — 권한·기본 프로젝트 보호를 검사하고 대상 행을 돌려준다(실행 경로가 재조회하지 않도록). */
  private ProjectRow checkDeletable(Long callerId, String projectKey) {
    ProjectRow project = accessGuard.assertWithRole(projectKey, callerId, "OWNER");
    // 기본 개인 프로젝트는 사용자에게 항상 1개 보장되어야 하므로 삭제 차단
    if (project.isDefault()) {
      throw new ProjectConflictException("기본 개인 프로젝트는 삭제할 수 없습니다");
    }
    return project;
  }

  /**
   * 이 멤버가 담당 중인 (삭제되지 않은) 이슈 수 — 멤버 제거 확인창이 「담당 중인 이슈 N개에서 해제됩니다」를 알리는 데 쓴다(WP-488). 멤버 목록과 같은 읽기
   * 권한.
   *
   * <p>WP-1057 — 제거해도 멤버로 둔 조직도 부서로 여전히 멤버인 사람은 담당이 해제되지 않으므로({@link #removeMember}) 0 이다 — 확인창이
   * 해제되지 않을 담당을 해제된다고 알리지 않게.
   */
  @Transactional(readOnly = true)
  public int assignedIssueCount(Long callerId, String projectKey, Long memberUserId) {
    ProjectRow project = accessGuard.assertReadable(projectKey, callerId);
    if (memberRepository.isMemberViaDepartment(project.id(), memberUserId)) {
      return 0;
    }
    return issueAssigneeRepository.countByProjectAndUser(project.id(), memberUserId);
  }

  /**
   * 프로젝트 멤버 목록 조회. 멤버 권한 필요. 실효 멤버를 반환한다(WP-1057) — 직접 멤버 행과, 멤버로 둔 조직도 부서·하위 부서의 활성 사람
   * 구성원(direct=false). 담당자·멘션·필터 후보가 이 목록을 쓰므로 부서로 들어온 사람도 직접 멤버처럼 고른다. 합성 AGENT 주입 없음 — 개인 프로젝트에
   * AGENT 를 담당자로 쓰려면 addMember 로 실제 멤버 등록 후 issueService 에서 담당 지정한다 (#418 정책 통일).
   */
  @Transactional(readOnly = true)
  public List<MemberResponse> listMembers(Long callerId, String projectKey) {
    // read 진입점(담당자 picker·멤버 표시) — OPEN 은 테넌트 전원 허용(assertReadable).
    ProjectRow project = accessGuard.assertReadable(projectKey, callerId);
    List<MemberResponse> members =
        orderAgentsBySettings(memberRepository.findEffectiveByProject(project.id()));
    // 보기 전용(VIEWER) 멤버는 쓰기를 못 하므로 담당으로 새로 고를 수 없다(WP-3065) — 이미 담당인 이슈는 그대로 둔다.
    members =
        members.stream()
            .map(m -> ProjectAccessGuard.isWriterRole(m.role()) ? m : m.withAssignable(false))
            .toList();
    if (!project.isPersonal()) return members;
    // 개인 프로젝트는 담당으로 새로 고를 수 있는 AI 가 주인의 개인 비서·공용 비서뿐이다(WP-2639) — 허용 밖 AI 에 표시를 달아 화면이 후보에서 뺀다.
    List<Long> agentIds =
        members.stream()
            .filter(m -> UserKind.isAgent(m.kind()))
            .map(MemberResponse::userId)
            .toList();
    Set<Long> disallowed = personalAssigneeGuard.disallowedAgents(project, agentIds);
    if (disallowed.isEmpty()) return members;
    return members.stream()
        .map(m -> disallowed.contains(m.userId()) ? m.withAssignable(false) : m)
        .toList();
  }

  /**
   * 구성원 목록의 AI 를 에이전트 설정의 그룹·순서대로 놓고 그룹을 싣는다(WP-2917) — 담당자·멘션·필터 등 프로젝트 안의 모든 고르는 곳이 이 한 목록의 순서를
   * 그대로 따른다.
   *
   * <p>사람 행은 받은 순서 그대로 앞에 두고, AI 행은 그 뒤에 (그룹 있는 AI → 그룹 순서·그룹 id, 그룹 없는 AI 는 뒤) 다음 (위치 순서, 위치 행이
   * 없으면 맨 뒤) 다음 user id 로 정렬한다 — 마지막 동률(주로 위치 행이 없는 AI 끼리)을 설정 목록과 같은 id 순으로 끊어, 설정 화면과 고르는 곳의 순서가
   * 어긋나지 않게 한다(WP-2917 리뷰 후속). 같은 그룹 안 순서는 워크스페이스 전체 하나의 순서값을 그룹별로 거른 것이라 값 비교만으로 충분하다. AI 가 없으면 자리
   * 조회를 건너뛴다.
   */
  private List<MemberResponse> orderAgentsBySettings(List<MemberResponse> members) {
    Map<Boolean, List<MemberResponse>> byKind =
        members.stream().collect(Collectors.partitioningBy(m -> UserKind.isAgent(m.kind())));
    List<MemberResponse> agents = byKind.get(true);
    if (agents.isEmpty()) return members;
    Map<Long, ProjectMemberRepository.AgentPlacement> placements =
        memberRepository.findAgentPlacements(
            TenantContext.require(), agents.stream().map(MemberResponse::userId).toList());
    // 그룹 없는 AI 는 뒤(nullsLast), 그다음 위치 순서(위치 행 없음은 뒤), 마지막은 설정 목록과 같은 user id 순.
    Comparator<MemberResponse> bySettings =
        Comparator.comparing(
                MemberResponse::agentGroup,
                Comparator.nullsLast(
                    Comparator.comparingLong(MemberAgentGroup::sortOrder)
                        .thenComparingLong(MemberAgentGroup::id)))
            .thenComparing(
                m -> {
                  var placement = placements.get(m.userId());
                  return placement == null ? null : placement.positionSortOrder();
                },
                Comparator.nullsLast(Comparator.<Long>naturalOrder()))
            .thenComparingLong(MemberResponse::userId);
    Stream<MemberResponse> sortedAgents =
        agents.stream()
            .map(
                m -> {
                  var placement = placements.get(m.userId());
                  return placement == null ? m : m.withAgentGroup(placement.group());
                })
            .sorted(bySettings);
    return Stream.concat(byKind.get(false).stream(), sortedAgents).toList();
  }

  /**
   * 멤버 추가. OWNER 권한 필요. 중복 시 409. 개인 프로젝트는 비공개 유지(HUMAN 멤버 불가), AGENT 는 담당자로 쓸 수 있도록 멤버 추가 허용
   * (#418). 비활성화(is_active=false)된 사용자는 신규 멤버로 추가할 수 없다 (#624). 대상이 현재 테넌트의 활성 멤버가 아니면 거부한다 — 테넌트
   * 경계를 넘는 프로젝트 멤버십 등록 차단(messaging ChannelMemberService.add() 와 동일 정책, #713).
   */
  public MemberResponse addMember(Long callerId, String projectKey, AddMemberRequest req) {
    ProjectRow project = checkAddMember(callerId, projectKey, req);
    // 개인 프로젝트의 AGENT 는 MEMBER 고정 — OWNER 역할 요청이 들어와도 무시한다.
    // (판정은 checkAddMember 가 끝냈고, 여기서는 실행에 쓸 role 만 보정한다.)
    String roleToInsert = "PERSONAL".equals(project.type()) ? "MEMBER" : req.role();
    memberRepository.insert(project.id(), req.userId(), roleToInsert);
    changeNotifier.changed(
        ProjectChangeNotifier.RESOURCE_PROJECT_MEMBER, OP_CREATED, project, req.userId(), callerId);
    // username/name 채워서 응답 (단건 조회로 N+1 회피)
    return memberRepository
        .findMemberWithUser(project.id(), req.userId())
        .orElseThrow(() -> new IllegalStateException("멤버 추가 직후 조회 실패"));
  }

  /**
   * 멤버 추가 가능 여부만 판정한다(쓰기 없음). #842 — 확인 카드 사전검증(dry-run)과 실행 경로가 공유하는 술어. {@link #addMember} 가 같은
   * {@link #checkAddMember} 를 호출하므로 예외 종류·메시지·검사 순서가 두 벌로 갈리지 않는다.
   *
   * @throws ProjectNotFoundException 프로젝트 없음
   * @throws ProjectAccessDeniedException OWNER 아님
   * @throws UserNotFoundException 대상 사용자 없음 · 타 테넌트 사용자(404 로 통일)
   * @throws ProjectConflictException 비활성 사용자 · 개인 프로젝트에 사람 추가 · 이미 멤버
   */
  @Transactional(readOnly = true)
  public void validateAddMember(Long callerId, String projectKey, AddMemberRequest req) {
    checkAddMember(callerId, projectKey, req);
  }

  /** 멤버 추가 술어 본체 — 검사 순서를 고정하고, 실행 경로가 재조회하지 않도록 해석된 프로젝트를 돌려준다. */
  private ProjectRow checkAddMember(Long callerId, String projectKey, AddMemberRequest req) {
    ProjectRow project = accessGuard.assertWithRole(projectKey, callerId, "OWNER");
    // #843: 없는 사용자와 타 테넌트 사용자를 같은 404 로 응답한다. 예전엔 멤버십 검사가 먼저라 없는 id 도 403
    // "테넌트 멤버가 아닙니다" 가 되어 AI 가 권한 문제로 오해했다. 테넌트 입장에선 둘 다 "여기 없는 사용자" 이고,
    // 타 테넌트 사용자 존재를 403/404 차이로 드러내지 않는 편이 격리에도 맞다.
    // WP-417: 테넌트 멤버 여부는 상태 무관으로 본다 — 정지(SUSPENDED)된 구성원은 "여기 없는 사용자(404)"가 아니라 아래 비활성 409 로
    // 안내한다(테넌트 비멤버는 그대로 404).
    var membershipStatus = membershipGuard.membershipStatus(req.userId());
    var added =
        userRepository
            .findById(req.userId())
            .filter(u -> membershipStatus.isPresent())
            .orElseThrow(() -> new UserNotFoundException("현재 테넌트에 해당 사용자가 없습니다: " + req.userId()));
    // 비활성 사용자는 신규 멤버 추가 chokepoint에서 차단 (#624) — 전역 비활성·이 워크스페이스 정지(WP-417) 모두. 담당자 지정 경로는
    // AssigneePolicy 에서 별도 검증.
    if (!WorkspaceActive.of(added.isActive(), membershipStatus.get())) {
      throw new ProjectConflictException("비활성화된 사용자는 멤버로 추가할 수 없습니다");
    }
    // 보기 전용(VIEWER)은 사람이 팀·접수함 프로젝트에서만 쓴다(WP-3065) — AI·개인 프로젝트는 400.
    checkViewerAllowed(project, added.kind(), req.role());
    // 개인 프로젝트: AGENT 만 멤버로 추가 허용 (담당자 지정용). HUMAN 은 비공개 유지 정책으로 차단.
    if ("PERSONAL".equals(project.type()) && !UserKind.isAgent(added.kind())) {
      throw new ProjectConflictException("개인 프로젝트에는 사람 멤버를 추가할 수 없습니다");
    }
    // 직접 멤버 행만 본다 — 조직도 부서로 들어온 사람도 직접 멤버(예: 소유자)로 더할 수 있다(WP-1057).
    if (memberRepository.isDirectMember(project.id(), req.userId())) {
      throw new ProjectConflictException("이미 멤버입니다");
    }
    return project;
  }

  /** 멤버 역할 변경. OWNER 권한 필요. 마지막 OWNER 강등 · 개인 프로젝트 규칙 위반(WP-856) 시 409. */
  public void updateMemberRole(
      Long callerId, String projectKey, Long memberUserId, UpdateMemberRoleRequest req) {
    ProjectRow project = checkUpdateMemberRole(callerId, projectKey, memberUserId, req, true);
    memberRepository.updateRole(project.id(), memberUserId, req.role());
    changeNotifier.changed(
        ProjectChangeNotifier.RESOURCE_PROJECT_MEMBER, OP_UPDATED, project, memberUserId, callerId);
  }

  /**
   * 멤버 역할 변경 사전검증(#856) — 확인 카드 dry-run 과 {@link #updateMemberRole} 이 같은 {@link
   * #checkUpdateMemberRole} 를 쓴다.
   *
   * @throws ProjectAccessDeniedException OWNER 아님
   * @throws ProjectNotFoundException 프로젝트 없음 · 대상이 멤버 아님
   * @throws ProjectConflictException 마지막 OWNER 강등 · 개인 프로젝트의 주인 강등·주인 아닌 멤버 승격(WP-856)
   */
  @Transactional(readOnly = true)
  public void validateUpdateMemberRole(
      Long callerId, String projectKey, Long memberUserId, UpdateMemberRoleRequest req) {
    checkUpdateMemberRole(callerId, projectKey, memberUserId, req, false);
  }

  /**
   * 역할 변경 술어 — 현재 OWNER 가 OWNER 아닌 역할로 바뀌며 다른 OWNER 가 없으면 차단. lock 이면 소유자 행을 잠그고 센다(실행 경로, {@link
   * #ownerCount}).
   */
  private ProjectRow checkUpdateMemberRole(
      Long callerId,
      String projectKey,
      Long memberUserId,
      UpdateMemberRoleRequest req,
      boolean lock) {
    ProjectRow project = accessGuard.assertWithRole(projectKey, callerId, "OWNER");
    LockedTarget target = lockedTarget(project, memberUserId, lock);
    MemberRow current = target.member();
    if (ProjectAccessGuard.VIEWER.equals(req.role())) {
      // 대상은 멤버 행이 잠긴 실존 사용자다 — 없으면 데이터 불일치라 404 로 돌려준다.
      var targetUser =
          userRepository
              .findById(memberUserId)
              .orElseThrow(() -> new UserNotFoundException("사용자를 찾을 수 없습니다: " + memberUserId));
      checkViewerAllowed(project, targetUser.kind(), req.role());
    }
    if ("PERSONAL".equals(project.type())) {
      checkPersonalRoleChange(project, memberUserId, req.role());
    }
    if ("OWNER".equals(current.role()) && !"OWNER".equals(req.role()) && target.owners() <= 1) {
      throw new ProjectConflictException("소유자가 최소 1명 이상 있어야 합니다");
    }
    if (lock) requireStillOwner(callerId, projectKey);
    return project;
  }

  /** 보기 전용(VIEWER) 지정 규칙(WP-3065) — AI 멤버와 개인 프로젝트 멤버는 보기 전용으로 둘 수 없다(400). 다른 역할이면 검사하지 않는다. */
  private static void checkViewerAllowed(ProjectRow project, String userKind, String role) {
    if (ProjectAccessGuard.VIEWER.equals(role)
        && (project.isPersonal() || UserKind.isAgent(userKind))) {
      throw new IllegalArgumentException("AI 와 개인 프로젝트 멤버는 보기 전용으로 둘 수 없습니다");
    }
  }

  /**
   * 개인 프로젝트 역할 변경 규칙(WP-856). 개인 프로젝트의 소유자는 주인({@code project.ownerId}) 하나뿐이다 — 주인은 강등할 수 없고, 주인이
   * 아닌 멤버(담당자용 AGENT)는 OWNER 가 될 수 없다. 추가 경로의 「AGENT 는 MEMBER 고정」을 역할 변경에도 적용한 것으로, 막지 않으면 AGENT 를
   * OWNER 로 올린 뒤 주인을 내려 사람이 자기 공간의 권한을 되찾을 수 없게 된다.
   */
  private static void checkPersonalRoleChange(ProjectRow project, Long memberUserId, String role) {
    boolean owner = memberUserId.equals(project.ownerId());
    if (owner && !"OWNER".equals(role)) {
      throw new ProjectConflictException("개인 프로젝트 주인의 역할은 바꿀 수 없습니다");
    }
    if (!owner && "OWNER".equals(role)) {
      throw new ProjectConflictException("개인 프로젝트는 주인만 소유자가 될 수 있습니다");
    }
  }

  /**
   * 멤버 제거. OWNER 권한 필요. 마지막 OWNER 제거 시 409. AssigneePolicy 불변식("담당자는 항상 프로젝트 멤버")을 멤버십 철회 시점에도 지키기
   * 위해, 같은 트랜잭션 내에서 해당 프로젝트 이슈들 중 이 사용자가 담당자로 걸린 issue_assignee 매핑을 함께 제거한다 (#714 — 정리하지 않으면 제거된
   * 사용자가 담당자로 남아 본인은 접근 불가한 유령 담당자 상태가 됨).
   *
   * <p>WP-1057 — 멤버로 둔 조직도 부서로 여전히 실효 멤버인 사람은 직접 행만 지우고 담당·AI 작업은 그대로 둔다(아직 프로젝트를 볼 수 있다). 워처·이슈 대화
   * 정리 리스너도 실효 멤버십으로 다시 판정해 남긴다.
   */
  public void removeMember(Long callerId, String projectKey, Long memberUserId) {
    // 조직도 변경과 줄 선다(WP-3564) — 다른 행·락보다 먼저. 아래 검사가 잠근 뒤의 OWNER 재확인이다.
    memberLocks.lockForRemoval(callerId, projectKey);
    ProjectRow project = checkRemoveMember(callerId, projectKey, memberUserId, true);
    memberRepository.delete(project.id(), memberUserId);
    // 담당 해제·이력(행위자 = 제거한 사람)·AI 작업 취소 — 부서로 여전히 멤버면 건너뛴다.
    if (!memberRepository.isMemberViaDepartment(project.id(), memberUserId)) {
      departure.unassign(project, memberUserId, callerId);
    }
    // 담당자가 빠진 이슈별 issue 이벤트는 발행하지 않는다 — 웹의 project-member 규칙이 이미 issueTargets(pk)
    // (목록·me-issues·홈 포함)를 무효화하므로 이슈 수만큼 fan-out 하는 것은 중복이다.
    // 제거된 멤버는 커밋 후 명단에서 빠지므로 extra 로 직접 받게 한다.
    changeNotifier.changed(
        ProjectChangeNotifier.RESOURCE_PROJECT_MEMBER,
        OP_DELETED,
        project,
        memberUserId,
        callerId,
        List.of(memberUserId));
  }

  /**
   * 멤버 제거 사전검증(#856) — 확인 카드 dry-run 과 {@link #removeMember} 가 같은 {@link #checkRemoveMember} 를 쓴다.
   *
   * @throws ProjectAccessDeniedException OWNER 아님
   * @throws ProjectNotFoundException 프로젝트 없음 · 대상이 멤버 아님
   * @throws ProjectConflictException 마지막 OWNER 제거 · 개인 프로젝트 주인 제거(WP-856)
   */
  @Transactional(readOnly = true)
  public void validateRemoveMember(Long callerId, String projectKey, Long memberUserId) {
    checkRemoveMember(callerId, projectKey, memberUserId, false);
  }

  /**
   * 멤버 제거 술어 — 마지막 OWNER 와 개인 프로젝트 주인(WP-856)은 제거할 수 없다. lock 이면 소유자 행을 잠그고 센다(실행 경로, {@link
   * #ownerCount}).
   */
  private ProjectRow checkRemoveMember(
      Long callerId, String projectKey, Long memberUserId, boolean lock) {
    ProjectRow project = accessGuard.assertWithRole(projectKey, callerId, "OWNER");
    LockedTarget target = lockedTarget(project, memberUserId, lock);
    MemberRow current = target.member();
    // 개인 프로젝트 주인은 제거할 수 없다(WP-856) — 다른 소유자가 남아 있어도(이전 결함으로 OWNER 가 된 AGENT) 사람이 자기 공간을 잃지 않게.
    if ("PERSONAL".equals(project.type()) && memberUserId.equals(project.ownerId())) {
      throw new ProjectConflictException("개인 프로젝트 주인은 제거할 수 없습니다");
    }
    if ("OWNER".equals(current.role()) && target.owners() <= 1) {
      throw new ProjectConflictException("소유자가 최소 1명 이상 있어야 합니다");
    }
    if (lock) requireStillOwner(callerId, projectKey);
    return project;
  }

  /**
   * 소유자 행을 잠근 뒤의 OWNER 재확인(WP-3564) — 그 잠금을 기다리는 사이 소유자에서 내려오거나 빠진 사람이 멤버를 빼거나 역할(자기 것 포함)을 바꾸지 못하게
   * 한다. 「마지막 소유자」 판정 뒤에 부른다 — 두 소유자가 서로를 빼거나 내리는 겹침에서 나중 요청이 권한 오류 대신 그 판정의 409 를 받게.
   */
  private void requireStillOwner(Long callerId, String projectKey) {
    accessGuard.assertWithRole(projectKey, callerId, "OWNER");
  }

  /** 역할 변경·제거 대상 멤버십과 그때의 소유자 수. */
  private record LockedTarget(MemberRow member, long owners) {}

  /**
   * 소유자 행을 잠근 <b>뒤에</b> 대상 멤버십을 읽는다(WP-1603) — 실행 경로(lock)에서 같은 프로젝트의 멤버 변경이 차례로 돌아, 앞 요청이 지웠거나 바꾼
   * 대상을 커밋 뒤 상태로 본다(없으면 순차 호출과 같은 404). 잠금 전에 읽으면 이미 지워진 대상을 OWNER 로 보고 사실과 다른 409 가 났다.
   * 사전검증(dry-run)은 잠그지 않으니 순서가 상관없다.
   */
  private LockedTarget lockedTarget(ProjectRow project, Long memberUserId, boolean lock) {
    long owners = ownerCount(project, lock);
    return new LockedTarget(requireMember(project, memberUserId), owners);
  }

  /**
   * 「마지막 소유자」 판정용 소유자 수. 실행 경로(lock)는 소유자 행을 잠근 뒤 센다(WP-753) — 두 소유자가 서로를 동시에 강등·제거하면 나중 요청이 앞 요청의
   * 커밋을 기다렸다 줄어든 소유자로 판정해 소유자 0명이 되지 않는다. 확인 카드 사전검증(dry-run)은 읽기 전용 트랜잭션이라 잠그지 않고 센다.
   */
  private long ownerCount(ProjectRow project, boolean lock) {
    return lock
        ? memberRepository.lockOwnersAndCount(project.id())
        : memberRepository.countOwners(project.id());
  }

  /** 대상 멤버십 조회 — 직접 멤버 행이 아니면 404(부서로만 들어온 사람은 역할 변경·제거 대상이 아니다, WP-1057). */
  private MemberRow requireMember(ProjectRow project, Long memberUserId) {
    return memberRepository
        .findDirect(project.id(), memberUserId)
        .orElseThrow(ProjectNotFoundException::memberNotFound);
  }
}
