package com.workplace.project.service;

import com.workplace.global.security.PermissionChecker;
import com.workplace.project.dto.MemberRow;
import com.workplace.project.dto.ProjectRoles;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.repository.ProjectRepository;
import java.util.Collection;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/**
 * 프로젝트 접근/역할 보장 가드. 컨트롤러 단의 {@code @RequirePermission} 외에 프로젝트별 멤버십/역할 체크가 필요할 때 서비스에서 호출한다. ADMIN
 * 역할은 팀(TEAM) 프로젝트 접근을 우회하지만, 개인(PERSONAL) 프로젝트는 완전 비공개라 소유자만 접근할 수 있다(ADMIN도 제외).
 */
@Service
@RequiredArgsConstructor
public class ProjectAccessGuard {

  private final ProjectRepository projectRepository;
  private final ProjectMemberRepository memberRepository;
  private final PermissionChecker permissionChecker;

  /**
   * 보기 전용 멤버 역할(WP-3065) — 프로젝트를 읽기만 하고 데이터를 바꾸지 못한다. 순위는 OWNER > MEMBER > VIEWER 지만 {@link
   * #assertWithRole} 의 역할 비교는 순위가 아니라 같은 값 비교다.
   */
  public static final String VIEWER = ProjectRoles.VIEWER;

  /**
   * 쓸 수 있는 멤버 역할인가 — 역할이 있고(멤버) 보기 전용이 아니면 true. 가드를 거치지 않고 역할 문자열만 보는 판정이 한 곳을 쓰게 한다. 멤버가
   * 아니면(null) 거짓이다. ADMIN 은 호출자가 따로 본다.
   */
  public static boolean isWriterRole(String role) {
    return role != null && !VIEWER.equals(role);
  }

  /**
   * 프로젝트가 존재하고, 호출자가 멤버(또는 ADMIN)인지 확인. 통과 시 프로젝트 row 반환.
   *
   * @throws ProjectNotFoundException 프로젝트가 없거나 soft-deleted 이거나, 볼 수 없는 프로젝트인 경우(WP-629)
   * @throws ProjectAccessDeniedException 볼 수는 있지만(OPEN) 멤버가 아닌 경우
   */
  public ProjectRow assertMember(String projectKey, Long userId) {
    return assertWithRole(projectKey, userId, null);
  }

  /**
   * 프로젝트 존재만 확인하고 row 반환 (멤버십 미검증). 멤버십 분기 전에 프로젝트를 먼저 resolve 해야 하는 경우 사용한다 (예: #418 — 이슈 담당자면
   * 비멤버여도 상세 조회 허용). 이 뒤에 이슈를 찾아 없다고 답하면 볼 수 없는 프로젝트의 번호가 드러나므로, 이슈 쓰기 진입점은 {@link
   * #assertReadable}·{@link #assertMember} 로 시작한다(WP-3338). 예외는 이슈 삭제(IssueService.checkDeletable)
   * — 볼 수 없는 프로젝트의 자기 제보를 지울 수 있어 스스로 canRead 로 숨긴다.
   *
   * @throws ProjectNotFoundException 프로젝트가 없거나 soft-deleted 인 경우
   */
  public ProjectRow resolve(String projectKey) {
    return projectRepository.findByKey(projectKey).orElseThrow(ProjectNotFoundException::hidden);
  }

  /**
   * 프로젝트 멤버십을 보장하며, requiredRole 이 지정되면 해당 역할 보유까지 검증. ADMIN 은 모든 검증을 우회. requiredRole 이 null 이면 「쓸
   * 수 있는 멤버」를 뜻해 보기 전용(VIEWER) 멤버는 403 이다(WP-3065, fail-closed) — 읽기 진입점은 {@link
   * #assertProjectReader} 를 쓴다.
   *
   * @param projectKey 프로젝트 key
   * @param userId 호출자 ID
   * @param requiredRole 요구 역할 (null 이면 멤버십만 검증)
   * @return 검증된 프로젝트 row
   */
  public ProjectRow assertWithRole(String projectKey, Long userId, String requiredRole) {
    ProjectRow project = resolve(projectKey);
    // ADMIN 은 멤버십/역할 검증을 우회 — 단, PERSONAL 은 소유자만 접근 (완전 비공개)
    if (adminBypass(project, userId)) {
      return project;
    }
    MemberRow member = loadMember(project, userId);
    if (requiredRole == null && VIEWER.equals(member.role())) {
      throw new ProjectAccessDeniedException("보기 전용 멤버는 바꿀 수 없습니다");
    }
    if (requiredRole != null && !requiredRole.equals(member.role())) {
      throw new ProjectAccessDeniedException("권한이 부족합니다: " + requiredRole + " 필요");
    }
    return project;
  }

  /**
   * 읽기 진입점용 멤버 가드(WP-3065) — {@link #assertMember} 와 같되 보기 전용(VIEWER) 멤버도 통과한다. 멤버 목록처럼 「멤버면 볼 수
   * 있다」인 진입점만 쓴다. 쓰기 경로에 쓰면 VIEWER 가 쓰기를 하게 되므로 쓰지 않는다.
   */
  public ProjectRow assertProjectReader(String projectKey, Long userId) {
    ProjectRow project = resolve(projectKey);
    if (!adminBypass(project, userId)) {
      loadMember(project, userId); // 역할은 보지 않는다 — 멤버이기만 하면 VIEWER 도 통과
    }
    return project;
  }

  /** 호출자의 멤버 행을 읽는다 — 멤버가 아니면 던진다(볼 수 없는 프로젝트면 404, OPEN 의 비멤버만 403). */
  private MemberRow loadMember(ProjectRow project, Long userId) {
    return memberRepository
        .find(project.id(), userId)
        .orElseThrow(
            () -> {
              // 볼 수조차 없는 프로젝트면 없는 프로젝트와 같은 404(WP-629) — 쓰기 경로가 403 이면 키를 바꿔 넣어 비공개 프로젝트의 존재를 알 수
              // 있다.
              // 볼 수 있는 프로젝트(OPEN)의 비멤버만 403.
              if (!isReadable(project, userId)) {
                return ProjectNotFoundException.hidden();
              }
              return new ProjectAccessDeniedException("프로젝트 멤버가 아닙니다");
            });
  }

  /**
   * 조회 가드. OPEN 은 테넌트 전원 조회 허용(RLS 가 테넌트 경계 보장) — 멤버십 불필요. TEAM 은 멤버 또는 ADMIN, PERSONAL 은 소유자만(완전
   * 비공개). 조회/목록/댓글목록/스레드 조회 등 read 진입점에서 assertMember 대신 사용한다.
   */
  public ProjectRow assertReadable(String projectKey, Long userId) {
    ProjectRow project =
        projectRepository.findByKey(projectKey).orElseThrow(ProjectNotFoundException::hidden);
    if (!isReadable(project, userId)) {
      // 볼 수 없는 프로젝트는 없는 프로젝트와 같은 404 로 돌려준다(WP-588) — 403 이면 비공개 프로젝트 키의 존재가 드러난다.
      throw ProjectNotFoundException.hidden();
    }
    return project;
  }

  /**
   * {@link #assertReadable} 의 boolean 판정(같은 규칙). projectId 로 찾고, 프로젝트가 없으면(삭제 포함) false. threadId 만
   * 아는 호출부(이슈 챗 스레드 경유 이슈 첨부 조회, WP-244)가 이슈 첨부 API 와 같은 조회 규칙을 쓰게 한다.
   */
  public boolean canRead(long projectId, Long userId) {
    return projectRepository.findById(projectId).map(p -> canRead(p, userId)).orElse(false);
  }

  /**
   * 출력 가림용 읽기 판정(WP-1038) — 조회자가 있으면 {@link #canRead(ProjectRow, Long)}, 없으면(null — 특정 조회자 없는 출력)
   * OPEN 만. 다른 프로젝트 부모 요약 가림(ParentRefReader)과 관계·부모 이력 가림(IssueRelationService)이 같은 규칙을 쓰게 한 곳에
   * 둔다.
   */
  public boolean canReadForViewer(ProjectRow project, Long viewerId) {
    return viewerId == null ? "OPEN".equals(project.type()) : canRead(project, viewerId);
  }

  /**
   * {@link #canRead(long, Long)} 를 여러 사람에게 한 번에 — 볼 수 있는 사람 id(WP-1129). 프로젝트 행·ADMIN 여부·실효 멤버를
   * 사람마다 다시 읽지 않는다. 프로젝트가 없으면(삭제 포함) 아무도 볼 수 없다.
   */
  public Set<Long> readableUserIds(long projectId, Collection<Long> userIds) {
    if (userIds.isEmpty()) return Set.of();
    var project = projectRepository.findById(projectId).orElse(null);
    if (project == null) return Set.of();
    if ("OPEN".equals(project.type())) return Set.copyOf(userIds);
    Set<Long> out =
        new HashSet<>(
            memberRepository
                .findMemberUserIdsByProjects(Map.of(projectId, userIds))
                .getOrDefault(projectId, Set.of()));
    // 비PERSONAL 이면 ADMIN 도 볼 수 있다(adminBypass 와 같은 규칙).
    if (!"PERSONAL".equals(project.type())) {
      Set<Long> rest = new HashSet<>(userIds);
      rest.removeAll(out);
      out.addAll(permissionChecker.usersWithRole(rest, "ADMIN"));
    }
    return out;
  }

  /** {@link #canRead(long, Long)} 의 행 버전 — 이미 프로젝트 행을 가진 호출부가 같은 행을 다시 읽지 않게 한다. */
  public boolean canRead(ProjectRow project, Long userId) {
    return isReadable(project, userId);
  }

  /**
   * {@link #canRead} 와 같은 규칙이되, 멤버라서 볼 수 있는 경우 그 멤버 행을 커밋까지 공유 잠금한다(WP-776). 볼 수 있음을 근거로 워처 같은 행을
   * 남기는 쓰기가 쓴다 — 잠그지 않으면 같은 순간의 멤버 제거와 둘 다 성공해, 제거 뒤 정리(WP-476)를 피한 행이 남는다. 제거가 먼저면 false, 이쪽이 먼저면
   * 제거가 커밋을 기다렸다가 남긴 행까지 정리한다. 쓰기 트랜잭션 안에서만 부른다.
   */
  public boolean lockReadable(ProjectRow project, Long userId) {
    if ("OPEN".equals(project.type()) || adminBypass(project, userId)) {
      return true;
    }
    return memberRepository.lockMember(project.id(), userId);
  }

  /** 조회 규칙 한 곳 — OPEN 은 테넌트 전원, TEAM 은 멤버 또는 ADMIN, PERSONAL 은 멤버(소유자)만. */
  private boolean isReadable(ProjectRow project, Long userId) {
    if ("OPEN".equals(project.type())) {
      return true; // OPEN: 테넌트 전원 허용 (RLS 가 타 테넌트 차단)
    }
    // 비PERSONAL 이고 ADMIN 이면 허용 (PERSONAL 은 소유자만)
    if (adminBypass(project, userId)) {
      return true;
    }
    return memberRepository.find(project.id(), userId).isPresent();
  }

  /**
   * 이슈 생성 가드. OPEN 은 테넌트 전원 이슈 생성 허용(생성자가 reporter 로 기록됨). 그 외는 assertReadable 과 동일 규칙. 멤버십 없이 생성된
   * 이슈의 수정은 assertContentWritable 이 별도 제어.
   */
  public ProjectRow assertIssueCreatable(String projectKey, Long userId) {
    ProjectRow project = assertReadable(projectKey, userId);
    // 보기 전용(VIEWER) 멤버는 접수함(OPEN) 밖에서 이슈를 만들 수 없다(WP-3065) — OPEN 에서는 비멤버와 같은 접수 권한을 유지한다.
    if (isViewerBlocked(project, userId)) {
      throw new ProjectAccessDeniedException("보기 전용 멤버는 이슈를 만들 수 없습니다");
    }
    return project;
  }

  /**
   * 호출자가 쓸 수 있는 프로젝트 멤버이거나 (비PERSONAL) ADMIN 인지 반환 — 보기 전용(VIEWER) 멤버는 false(WP-3065). 워크플로 필드 편집
   * 가능 여부 판단용 헬퍼로 assertContentWritable 내부에서도 사용한다.
   */
  public boolean isMemberOrAdmin(ProjectRow project, Long userId) {
    return adminBypass(project, userId) || isWriter(project.id(), userId);
  }

  /** 쓸 수 있는 멤버(보기 전용 아닌 멤버)인가 — ADMIN 우회 없이 멤버 행의 역할만 본다. 멤버가 아니면 false. */
  public boolean isWriter(Long projectId, Long userId) {
    return memberRepository.find(projectId, userId).map(m -> isWriterRole(m.role())).orElse(false);
  }

  /** 보기 전용(VIEWER) 멤버인가 — ADMIN 우회 없이 멤버 행의 역할만 본다. 비멤버와 거절 문구를 가를 때 쓴다(WP-3065 리뷰 후속). */
  public boolean isViewerMember(Long projectId, Long userId) {
    return memberRepository.find(projectId, userId).map(m -> VIEWER.equals(m.role())).orElse(false);
  }

  /**
   * 보기 전용(VIEWER) 멤버라 쓰기가 막히는가(WP-3065) — 접수함(OPEN) 밖에서만 막는다(OPEN 에서는 비멤버와 같은 접수 권한을 유지). {@link
   * #viewerRole} 이 ADMIN 우회를 먼저 보므로 VIEWER 로 넣은 ADMIN 은 막히지 않는다.
   */
  public boolean isViewerBlocked(ProjectRow project, Long callerId) {
    return isViewerBlockedAs(project, viewerRole(project, callerId));
  }

  /** {@link #isViewerBlocked} 의 판정을 이미 읽은 viewerRole 로 한다 — 같은 멤버 행을 다시 읽지 않게. */
  public static boolean isViewerBlockedAs(ProjectRow project, String viewerRole) {
    return !"OPEN".equals(project.type()) && VIEWER.equals(viewerRole);
  }

  /**
   * 호출자가 프로젝트 OWNER 멤버인지. 이슈 삭제 권한(reporter or OWNER) 판정용 헬퍼로 사용한다 — {@code softDelete} 가
   * assertWithRole(OWNER) 로 멤버 테이블의 role 을 검사하므로, 플래그도 동일하게 멤버 테이블 role 로 판정해 write 경로와 일치시킨다.
   */
  public boolean isOwner(ProjectRow project, Long userId) {
    return memberRepository
        .find(project.id(), userId)
        .map(m -> "OWNER".equals(m.role()))
        .orElse(false);
  }

  /**
   * 요청자의 이 프로젝트 역할 — ADMIN 우회 대상이면 "ADMIN", 아니면 멤버 role("OWNER"·"MEMBER"·"VIEWER"), 멤버가 아니면 null.
   * assertWithRole 과 같은 규칙을 역할·멤버 조회 각 1회로 내 준다 — 목록 항목마다 권한 플래그를 계산하는 곳(라벨 수정·삭제 가능 여부, WP-394)이
   * 쓴다.
   */
  public String viewerRole(ProjectRow project, Long userId) {
    if (adminBypass(project, userId)) {
      return "ADMIN";
    }
    return memberRepository.find(project.id(), userId).map(MemberRow::role).orElse(null);
  }

  /** 버전 변경 거절 문구 — 웹·MCP 가 같은 문구를 안내한다(WP-2264). */
  static final String VERSION_MANAGE_DENIED =
      "버전을 다룰 권한이 없습니다 — 프로젝트 소유자이거나 version:manage 권한이 있는 멤버여야 합니다";

  /**
   * 버전 변경(만들기·수정·출시·출시 취소·삭제) 가드(WP-2264). 멤버십·404/403·ADMIN 우회는 {@link #assertMember} 와 같고, 멤버면
   * (프로젝트 OWNER ∧ 회사 역할 project:manage) 이거나 version:manage 권한이 있어야 한다. 마일스톤·사이클·구성요소·멤버 판정은 그대로
   * OWNER 다.
   *
   * @throws ProjectAccessDeniedException 멤버지만 자격이 없는 경우
   */
  public ProjectRow assertCanManageVersions(String projectKey, Long userId) {
    ProjectRow project = assertMember(projectKey, userId);
    if (!canManageVersions(project, userId)) {
      throw new ProjectAccessDeniedException(VERSION_MANAGE_DENIED);
    }
    return project;
  }

  /**
   * {@link #assertCanManageVersions} 의 boolean 판정 — 비멤버(ADMIN 우회 제외)는 false. 응답 플래그
   * viewerCanManageVersions 가 쓴다.
   */
  public boolean canManageVersions(ProjectRow project, Long userId) {
    return canManageVersionsAs(viewerRole(project, userId), userId);
  }

  /**
   * 이미 계산한 viewerRole("ADMIN"·"OWNER"·"MEMBER"·"VIEWER"·null)로 버전 변경 여부를 판정한다. 권한 코드는 필요할 때만
   * 읽는다(ADMIN·비멤버는 조회 없음, OWNER 가 project:manage 를 가지면 version:manage 는 읽지 않음).
   */
  public boolean canManageVersionsAs(String viewerRole, Long userId) {
    return versionManageAllowed(
        viewerRole,
        () -> permissionChecker.hasPermission(userId, "project:manage"),
        () -> permissionChecker.hasPermission(userId, "version:manage"));
  }

  /**
   * 응답 플래그 viewerCanManageVersions — 이미 읽은 멤버 역할·ADMIN 여부로 계산한다(목록처럼 행마다 멤버 행을 다시 읽지 않게). 개인 프로젝트는
   * 버전을 쓰지 않으므로(VERSION_PERSONAL_PROJECT) 늘 false — 버튼이 보였다가 400 으로 끝나지 않게. 쓰기 가드는 400 을 그대로 내도록 이
   * 제외를 두지 않는다.
   */
  public static boolean viewerCanManageVersions(
      ProjectRow project,
      String memberRole,
      boolean isAdmin,
      BooleanSupplier hasProjectManage,
      BooleanSupplier hasVersionManage) {
    return !project.isPersonal()
        && versionManageAllowed(isAdmin ? "ADMIN" : memberRole, hasProjectManage, hasVersionManage);
  }

  /**
   * 버전 변경 판정의 순수 규칙 한 곳 — ADMIN 이면 통과, 비멤버(null)와 보기 전용(VIEWER)은 거절(회사 권한 version:manage 가 있어도,
   * WP-3065), 멤버면 (OWNER ∧ project:manage) ∨ version:manage. 권한은 공급자로 받아 필요할 때만 읽는다. viewerRole 은
   * {@link #viewerRole} 의 값.
   */
  public static boolean versionManageAllowed(
      String viewerRole, BooleanSupplier hasProjectManage, BooleanSupplier hasVersionManage) {
    if ("ADMIN".equals(viewerRole)) {
      return true;
    }
    if (!isWriterRole(viewerRole)) {
      return false;
    }
    return ("OWNER".equals(viewerRole) && hasProjectManage.getAsBoolean())
        || hasVersionManage.getAsBoolean();
  }

  /**
   * 이슈 보고자를 바꿀 수 있는지(WP-944) — 프로젝트 OWNER·ADMIN, 또는 지금 보고자 본인(넘겨주기). 보고자는 내용 쓰기·삭제 권한에 쓰여
   * (canWriteContent·softDelete) 일반 멤버에게는 열지 않는다. 바꾸기 API 와 상세 화면 플래그가 이 한 곳의 판정을 쓴다. 보기 전용(VIEWER)
   * 멤버는 보고자 본인이어도 접수함(OPEN) 에서만 넘길 수 있다 — 비멤버와 같은 취급(WP-3065).
   */
  public boolean canChangeReporter(ProjectRow project, Long reporterId, Long callerId) {
    String role = viewerRole(project, callerId);
    if (reporterId != null && reporterId.equals(callerId)) {
      return !isViewerBlockedAs(project, role);
    }
    return "OWNER".equals(role) || "ADMIN".equals(role);
  }

  /** ADMIN 우회 규칙 한 곳 — 비PERSONAL 프로젝트에서 ADMIN 이면 멤버십·역할 검사를 건너뛴다(PERSONAL 은 소유자만, 완전 비공개). */
  private boolean adminBypass(ProjectRow project, Long userId) {
    return !"PERSONAL".equals(project.type()) && permissionChecker.userHasRole(userId, "ADMIN");
  }

  /**
   * 내용(제목/본문)·댓글 작성 가드. 멤버/ADMIN 이거나, OPEN 프로젝트에서 이슈 생성자(reporter) 본인이면 통과. 워크플로 필드 편집은 여기서 다루지
   * 않는다(호출부에서 isMemberOrAdmin 으로 별도 판정).
   */
  public void assertContentWritable(ProjectRow project, Long reporterId, Long callerId) {
    if (!canWriteContent(project, reporterId, callerId)) {
      // 볼 수조차 없는 프로젝트면 없는 프로젝트와 같은 404(WP-588) — 볼 수 있는데 쓸 자격만 없는 경우(OPEN 의 임의 reader)만 403.
      if (!isReadable(project, callerId)) {
        throw ProjectNotFoundException.hidden();
      }
      throw new ProjectAccessDeniedException("이 이슈를 수정할 권한이 없습니다");
    }
  }

  /**
   * {@link #assertContentWritable} 의 boolean 판정. 이슈 채팅(이슈 토크) 작성 권한도 댓글과 같은 규칙을 쓰도록(WP-213) 판정 로직을
   * 이 한 곳에 둔다 — 멤버/ADMIN 이거나, OPEN 프로젝트에서 이슈 생성자(reporter) 본인이면 true.
   */
  public boolean canWriteContent(ProjectRow project, Long reporterId, Long callerId) {
    if (isMemberOrAdmin(project, callerId)) {
      return true;
    }
    // OPEN 프로젝트에서 자신이 생성한 이슈(reporter == caller)는 내용 수정 허용
    return "OPEN".equals(project.type()) && reporterId != null && reporterId.equals(callerId);
  }

  /**
   * 댓글 작성·수정·삭제 판정(WP-1495). 내용 쓰기 권한이 있거나, OPEN 프로젝트가 「비멤버 댓글」 설정을 켰으면 true. 이슈 제목·본문 수정과 이슈 채팅은
   * 여전히 {@link #canWriteContent} 를 쓴다 — 댓글만 개방하는 것이 설정의 뜻이다.
   */
  public boolean canComment(ProjectRow project, Long reporterId, Long callerId) {
    // 메모리 값 판정을 먼저 — 설정이 켜진 OPEN 이면 멤버십 조회 없이 끝난다.
    return project.allowsNonMemberComment()
        || canWriteContent(project, reporterId, callerId)
        || viewerMayComment(project, callerId);
  }

  /**
   * 「보기 전용 멤버 댓글」 설정(WP-3067)이 켜진 프로젝트의 보기 전용(VIEWER) 멤버인가. 쓰기 권한(canWriteContent·isMemberOrAdmin)은
   * 건드리지 않고 댓글·반응·이슈 챗 글쓰기 판정에만 더하는 한 항이다 — 이슈 본문·상태·담당자·첨부는 계속 막힌다.
   */
  public boolean viewerMayComment(ProjectRow project, Long callerId) {
    return project.allowsViewerComment() && isViewerMember(project.id(), callerId);
  }

  /**
   * 이슈 챗 글쓰기·자기 글 고치기 판정(WP-3067) — 내용 쓰기 권한이 있거나 「보기 전용 멤버 댓글」이 켜진 보기 전용 멤버. 챗 첨부·멤버 관리는 이 판정이 아니라
   * {@link #canWriteContent} 를 그대로 쓴다.
   */
  public boolean canPostChat(ProjectRow project, Long reporterId, Long callerId) {
    return canWriteContent(project, reporterId, callerId) || viewerMayComment(project, callerId);
  }

  /** projectId 로 프로젝트를 찾아 {@link #canPostChat(ProjectRow, Long, Long)} 판정. 프로젝트가 없으면 false. */
  public boolean canPostChat(long projectId, Long reporterId, Long callerId) {
    return projectRepository
        .findById(projectId)
        .map(project -> canPostChat(project, reporterId, callerId))
        .orElse(false);
  }

  /** {@link #canComment} 가 거짓이면 던진다 — 볼 수 없으면 404(숨김), 볼 수 있는데 자격이 없으면 403. */
  public void assertCommentable(ProjectRow project, Long reporterId, Long callerId) {
    if (!canComment(project, reporterId, callerId)) {
      if (!isReadable(project, callerId)) {
        throw ProjectNotFoundException.hidden();
      }
      throw new ProjectAccessDeniedException("이 이슈에 댓글을 달 권한이 없습니다");
    }
  }

  /**
   * projectId 로 프로젝트를 찾아 {@link #canWriteContent(ProjectRow, Long, Long)} 판정. 프로젝트가 없으면(삭제 포함)
   * false.
   */
  public boolean canWriteContent(long projectId, Long reporterId, Long callerId) {
    return projectRepository
        .findById(projectId)
        .map(project -> canWriteContent(project, reporterId, callerId))
        .orElse(false);
  }
}
