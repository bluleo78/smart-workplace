package com.workplace.project.service;

import static com.workplace.jooq.Tables.*;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.component.dto.CreateComponentRequest;
import com.workplace.component.dto.UpdateComponentRequest;
import com.workplace.component.service.ComponentService;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.issue.dto.CreateIssueFieldDefRequest;
import com.workplace.issue.dto.CreateIssueTypeRequest;
import com.workplace.issue.dto.CreateProjectStatusRequest;
import com.workplace.issue.dto.IssueTypeResponse;
import com.workplace.issue.dto.ProjectStatusResponse;
import com.workplace.issue.dto.SaveIssueTemplateRequest;
import com.workplace.issue.dto.UpdateProjectStatusRequest;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueFieldDefService;
import com.workplace.issue.service.IssueTemplateService;
import com.workplace.issue.service.IssueTypeService;
import com.workplace.issue.service.ProjectStatusService;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.issue.workflow.domain.WorkflowModelJson;
import com.workplace.issue.workflow.dto.CreateWorkflowRequest;
import com.workplace.issue.workflow.dto.UpdateAssignmentsRequest;
import com.workplace.issue.workflow.service.WorkflowDefinitionService;
import com.workplace.label.dto.CreateLabelRequest;
import com.workplace.label.service.LabelService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectCopyItem;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

/**
 * 원본 프로젝트의 설정을 새 프로젝트로 복사한다(WP-2975) — {@link ProjectSettingsCopier} 의 8가지 설정(멤버·상태·유형·라벨·구성
 * 요소·필드·템플릿·워크플로우) 복사. 원본 「DEMO」 는 실제 서비스로 만들어 현실적인 데이터를 깔고, 새 프로젝트는 {@code projectService.create}
 * 로 만들어 검증한다.
 */
@Transactional
@RecordApplicationEvents
class ProjectSettingsCopyTest extends IntegrationTestBase {

  @Autowired private ProjectService projectService;
  @Autowired private ProjectMemberGroupService memberGroupService;
  @Autowired private ProjectStatusService statusService;
  @Autowired private IssueTypeService issueTypeService;
  @Autowired private LabelService labelService;
  @Autowired private ComponentService componentService;
  @Autowired private IssueFieldDefService fieldDefService;
  @Autowired private IssueTemplateService templateService;
  @Autowired private IssueRepository issueRepository;
  @Autowired private WorkflowDefinitionService workflowService;
  @Autowired private DSLContext dsl;
  @Autowired private ApplicationEvents events;

  private long ownerId;

  @BeforeEach
  void setUp() {
    ownerId = createUser();
  }

  /**
   * 원본 DEMO 가 가진 것.
   *
   * @param key 원본 프로젝트 키
   * @param projectId 원본 프로젝트 id
   * @param memberId 원본 MEMBER 한 명
   * @param coOwnerId 원본 OWNER 한 명(만든 사람 말고)
   * @param groupId 원본에 둔 조직도 부서
   * @param workflowId 원본의 켜진 게시 워크플로우 「라벨 흐름」
   */
  record DemoSource(
      String key, long projectId, long memberId, long coOwnerId, long groupId, long workflowId) {}

  /**
   * 원본 DEMO 를 서비스로 만들고 설정을 깐다 — 상태 5개(기본 4개를 이름·색을 바꾸고 하나 더함), 사용자 정의 유형 1개, 라벨 3개, 멤버 둘(MEMBER
   * 1·OWNER 1)과 멤버 부서 1개, 구성 요소 3개(활성 2·보관 1 — 활성 하나는 MEMBER 가 기본 담당자), 필드 1개(선택지 3), 템플릿 2개(시스템 유형
   * TASK 의 기본 템플릿 — 라벨 2·우선순위 HIGH — 와 사용자 정의 유형 「디자인」의 템플릿), 워크플로우 3개(켜진 게시 「라벨 흐름」 — 시작 조건·트리거에
   * 라벨을 쓰고 역할·노드 담당에 MEMBER·OWNER 를 지정 — 와 게시 없는 초안 「초안만」, 게시 뒤 지운 「지운 흐름」).
   */
  private DemoSource seedDemo(long owner) {
    String key = uniqueProjectKey("DEMO");
    projectService.create(owner, new CreateProjectRequest(key, "원본", "원본 프로젝트"));
    long projectId = projectId(key);

    // 상태 — 기본 4개(할 일·진행 중·완료·취소)를 새 이름·색으로 바꾸고, 진행 중 범주에 「리뷰」를 더해 5개로 만든다.
    List<ProjectStatusResponse> defaults = statusService.list(owner, key);
    renameStatus(owner, key, defaults, "TODO", "백로그", "PURPLE");
    renameStatus(owner, key, defaults, "IN_PROGRESS", "개발 중", "ORANGE");
    renameStatus(owner, key, defaults, "DONE", "배포됨", "TEAL");
    renameStatus(owner, key, defaults, "CANCELED", "폐기", "RED");
    long inProgressId =
        defaults.stream().filter(s -> s.category().equals("IN_PROGRESS")).findFirst().get().id();
    statusService.create(
        owner, key, new CreateProjectStatusRequest("리뷰", "IN_PROGRESS", inProgressId, "INDIGO"));

    // 사용자 정의 유형 1개
    IssueTypeResponse designType =
        issueTypeService.create(owner, key, new CreateIssueTypeRequest("디자인", "PURPLE", "Circle"));

    // 라벨 3개
    labelService.create(owner, key, new CreateLabelRequest("프론트", "BLUE"));
    labelService.create(owner, key, new CreateLabelRequest("백엔드", "GREEN"));
    labelService.create(owner, key, new CreateLabelRequest("긴급", "RED"));

    // 멤버 둘 + 조직도 부서 1개
    long memberId = createUser();
    long coOwnerId = createUser();
    projectService.addMember(owner, key, new AddMemberRequest(memberId, "MEMBER"));
    projectService.addMember(owner, key, new AddMemberRequest(coOwnerId, "OWNER"));
    long groupId =
        dsl.insertInto(USER_GROUP)
            .set(USER_GROUP.NAME, "개발팀-" + UUID.randomUUID().toString().substring(0, 8))
            .set(USER_GROUP.VISIBILITY, "SHARED")
            .returning(USER_GROUP.ID)
            .fetchOne()
            .getId();
    memberGroupService.add(owner, key, groupId, null);

    // 구성 요소 — 활성 2개(하나는 MEMBER 가 기본 담당자) + 보관 1개
    componentService.create(owner, key, new CreateComponentRequest("API", "백엔드 서버", memberId));
    componentService.create(owner, key, new CreateComponentRequest("웹", null, null));
    long oldComponentId =
        componentService.create(owner, key, new CreateComponentRequest("레거시", "옛 모듈", null)).id();
    componentService.update(
        owner, key, oldComponentId, new UpdateComponentRequest(null, null, null, null, true));

    // 사용자 정의 필드 — 선택지 3개
    fieldDefService.create(
        owner,
        key,
        new CreateIssueFieldDefRequest(
            "플랫폼", "SELECT", JsonMapper.builder().build().readTree("[\"iOS\",\"Android\",\"웹\"]")));

    // 이슈 템플릿 — 시스템 유형 TASK(라벨 2·우선순위 HIGH·기본)와 사용자 정의 유형 「디자인」
    long taskTypeId = typeId(projectId, "TASK");
    List<Long> twoLabels =
        dsl.select(LABEL.ID)
            .from(LABEL)
            .where(LABEL.PROJECT_ID.eq(projectId).and(LABEL.NAME.in("프론트", "긴급")))
            .fetch(LABEL.ID);
    templateService.create(
        owner,
        key,
        new SaveIssueTemplateRequest(
            taskTypeId, "작업 템플릿", "## 할 일\n- [ ] ", "HIGH", true, twoLabels));
    templateService.create(
        owner,
        key,
        new SaveIssueTemplateRequest(designType.id(), "시안 템플릿", "시안 링크:", null, null, null));

    long workflowId = seedWorkflows(owner, projectId, memberId, coOwnerId);

    return new DemoSource(key, projectId, memberId, coOwnerId, groupId, workflowId);
  }

  /** 라벨 「프론트」를 시작 조건에, 「백엔드」를 라벨 추가 트리거에 쓰는 사람 작업 정의(라벨 이름은 프로젝트마다 id 가 다르다). */
  private static final String LABEL_FLOW_YAML =
      """
      schema: genia/workflow@1
      roles:
        owner: {}
      nodes:
        start: { type: start }
        work: { type: human_task, role: owner, outcomes: { done: { to: pick, name: 완료 } } }
        pick: { type: human_task, assign: direct, outcomes: { done: { to: end, name: 완료 } } }
        end: { type: end }
      start:
        - { when: { issueLabel: 프론트 }, to: work }
      triggers:
        - { on: labelAdded, label: 백엔드 }
      """;

  /**
   * 원본에 워크플로우 3개를 서비스로 만든다 — 켜진 게시 「라벨 흐름」(역할 owner 와 노드 work 의 담당이 MEMBER·OWNER 한 명씩), 게시 없는 초안
   * 「초안만」, 게시한 뒤 지운 「지운 흐름」. 켜진 게시 워크플로우 id 를 돌려준다.
   */
  private long seedWorkflows(long owner, long projectId, long memberId, long coOwnerId) {
    long published =
        workflowService
            .create(projectId, new CreateWorkflowRequest("라벨 흐름", LABEL_FLOW_YAML), owner)
            .id();
    workflowService.updateAssignments(
        published,
        new UpdateAssignmentsRequest("ROLE", "owner", List.of(memberId, coOwnerId), null),
        owner);
    workflowService.updateAssignments(
        published, new UpdateAssignmentsRequest("NODE", "pick", List.of(memberId), null), owner);
    workflowService.publish(published, null, true, owner);

    workflowService.create(projectId, new CreateWorkflowRequest("초안만", LABEL_FLOW_YAML), owner);

    long deleted =
        workflowService
            .create(projectId, new CreateWorkflowRequest("지운 흐름", LABEL_FLOW_YAML), owner)
            .id();
    // 게시하려면 지정이 있어야 한다.
    workflowService.updateAssignments(
        deleted, new UpdateAssignmentsRequest("ROLE", "owner", List.of(memberId), null), owner);
    workflowService.updateAssignments(
        deleted, new UpdateAssignmentsRequest("NODE", "pick", List.of(memberId), null), owner);
    workflowService.publish(deleted, null, false, owner);
    workflowService.delete(deleted, owner);
    return published;
  }

  /** 범주가 같은 기본 상태의 이름·색을 바꾼다. */
  private void renameStatus(
      long owner,
      String key,
      List<ProjectStatusResponse> defaults,
      String category,
      String name,
      String color) {
    long id = defaults.stream().filter(s -> s.category().equals(category)).findFirst().get().id();
    statusService.update(owner, key, id, new UpdateProjectStatusRequest(name, color));
  }

  /** 새 프로젝트를 원본에서 설정을 가져와 만들고 새 프로젝트 키를 돌려준다. */
  private String copyInto(long caller, DemoSource demo, Set<ProjectCopyItem> items) {
    String key = uniqueProjectKey("IOS");
    projectService.create(
        caller, new CreateProjectRequest(key, "새것", null, null, demo.key(), List.copyOf(items)));
    return key;
  }

  /** 8가지 모두. */
  private static Set<ProjectCopyItem> all() {
    return Set.of(ProjectCopyItem.values());
  }

  // ───── 조회 도우미 ─────

  /** 프로젝트의 이름으로 유형 id. */
  private long typeId(long projectId, String name) {
    return dsl.select(ISSUE_TYPE_DEF.ID)
        .from(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId).and(ISSUE_TYPE_DEF.NAME.eq(name)))
        .fetchOne(ISSUE_TYPE_DEF.ID);
  }

  /** 구성 요소 「이름|설명|기본 담당자 id|보관 여부」(자바 문자열 순). */
  private List<String> components(String key) {
    return dsl
        .select(
            PROJECT_COMPONENT.NAME,
            PROJECT_COMPONENT.DESCRIPTION,
            PROJECT_COMPONENT.DEFAULT_ASSIGNEE_ID,
            PROJECT_COMPONENT.ARCHIVED_AT.isNotNull())
        .from(PROJECT_COMPONENT)
        .where(PROJECT_COMPONENT.PROJECT_ID.eq(projectId(key)))
        .fetch(ProjectSettingsCopyTest::joined)
        .stream()
        .sorted() // DB 정렬은 로캘 의존이라 자바 문자열 순으로 고정한다
        .toList();
  }

  /** 필드 「이름|유형|선택지 JSON|순서」. */
  private List<String> fields(String key) {
    return dsl.select(
            ISSUE_FIELD_DEF.NAME,
            ISSUE_FIELD_DEF.TYPE,
            ISSUE_FIELD_DEF.OPTIONS,
            ISSUE_FIELD_DEF.POSITION)
        .from(ISSUE_FIELD_DEF)
        .where(ISSUE_FIELD_DEF.PROJECT_ID.eq(projectId(key)))
        .orderBy(ISSUE_FIELD_DEF.POSITION.asc(), ISSUE_FIELD_DEF.ID.asc())
        .fetch(ProjectSettingsCopyTest::joined);
  }

  /** 템플릿 「유형 이름|이름|본문|우선순위|기본 여부|순서」(유형·순서순). */
  private List<String> templates(String key) {
    return dsl.select(
            ISSUE_TYPE_DEF.NAME,
            ISSUE_TEMPLATE.NAME,
            ISSUE_TEMPLATE.BODY,
            ISSUE_TEMPLATE.DEFAULT_PRIORITY,
            ISSUE_TEMPLATE.IS_DEFAULT,
            ISSUE_TEMPLATE.POSITION)
        .from(ISSUE_TEMPLATE)
        .join(ISSUE_TYPE_DEF)
        .on(ISSUE_TYPE_DEF.ID.eq(ISSUE_TEMPLATE.TYPE_ID))
        .where(ISSUE_TEMPLATE.PROJECT_ID.eq(projectId(key)))
        .orderBy(ISSUE_TYPE_DEF.NAME.asc(), ISSUE_TEMPLATE.POSITION.asc())
        .fetch(ProjectSettingsCopyTest::joined);
  }

  /** 템플릿에 달린 라벨 id 집합(템플릿 이름으로). */
  private Set<Long> templateLabelIds(String key, String templateName) {
    return dsl.select(ISSUE_TEMPLATE_LABEL.LABEL_ID)
        .from(ISSUE_TEMPLATE_LABEL)
        .join(ISSUE_TEMPLATE)
        .on(ISSUE_TEMPLATE.ID.eq(ISSUE_TEMPLATE_LABEL.TEMPLATE_ID))
        .where(
            ISSUE_TEMPLATE.PROJECT_ID.eq(projectId(key)).and(ISSUE_TEMPLATE.NAME.eq(templateName)))
        .fetchSet(ISSUE_TEMPLATE_LABEL.LABEL_ID);
  }

  /** 프로젝트에서 이름으로 라벨 id 집합. */
  private Set<Long> labelIds(String key, String... names) {
    return dsl.select(LABEL.ID)
        .from(LABEL)
        .where(LABEL.PROJECT_ID.eq(projectId(key)).and(LABEL.NAME.in(names)))
        .fetchSet(LABEL.ID);
  }

  private long projectId(String key) {
    return dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
  }

  /** 상태를 「이름|범주|색|순서」 문자열 목록으로(범주 순서·position 순). */
  private List<String> statuses(String key) {
    return dsl.select(
            PROJECT_STATUS.NAME,
            PROJECT_STATUS.CATEGORY,
            PROJECT_STATUS.COLOR,
            PROJECT_STATUS.POSITION)
        .from(PROJECT_STATUS)
        .where(PROJECT_STATUS.PROJECT_ID.eq(projectId(key)))
        .orderBy(PROJECT_STATUS.POSITION.asc(), PROJECT_STATUS.ID.asc())
        .fetch(ProjectSettingsCopyTest::joined);
  }

  /** 사용자 정의(is_system=false) 유형 「이름|색|아이콘」. */
  private List<String> customTypes(String key) {
    return dsl.select(ISSUE_TYPE_DEF.NAME, ISSUE_TYPE_DEF.COLOR_TOKEN, ISSUE_TYPE_DEF.ICON)
        .from(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId(key)).and(ISSUE_TYPE_DEF.IS_SYSTEM.isFalse()))
        .orderBy(ISSUE_TYPE_DEF.POSITION.asc(), ISSUE_TYPE_DEF.ID.asc())
        .fetch(ProjectSettingsCopyTest::joined);
  }

  /** 시스템 유형 이름 집합. */
  private Set<String> systemTypeNames(String key) {
    return dsl.select(ISSUE_TYPE_DEF.NAME)
        .from(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId(key)).and(ISSUE_TYPE_DEF.IS_SYSTEM.isTrue()))
        .fetchSet(ISSUE_TYPE_DEF.NAME);
  }

  /** 라벨 「이름|색」(이름순). */
  private List<String> labels(String key) {
    return dsl.select(LABEL.NAME, LABEL.COLOR_TOKEN)
        .from(LABEL)
        .where(LABEL.PROJECT_ID.eq(projectId(key)))
        .orderBy(LABEL.NAME.asc())
        .fetch(ProjectSettingsCopyTest::joined);
  }

  /** 직접 멤버 「사용자 id|역할」 집합. */
  private Set<String> members(String key) {
    return dsl.select(PROJECT_MEMBER.USER_ID, PROJECT_MEMBER.ROLE)
        .from(PROJECT_MEMBER)
        .where(PROJECT_MEMBER.PROJECT_ID.eq(projectId(key)))
        .fetchSet(ProjectSettingsCopyTest::joined);
  }

  private List<Long> groups(String key) {
    return dsl.select(PROJECT_MEMBER_GROUP.GROUP_ID)
        .from(PROJECT_MEMBER_GROUP)
        .where(PROJECT_MEMBER_GROUP.PROJECT_ID.eq(projectId(key)))
        .fetch(PROJECT_MEMBER_GROUP.GROUP_ID);
  }

  // ───── 테스트 ─────

  /** 원본의 보기 전용(VIEWER) 조직 행은 복사해도 VIEWER 로 옮겨진다(WP-3225) — MEMBER 로 올라가면 보기 전용이 풀린다. */
  @Test
  void copies_viewer_department_role() {
    DemoSource demo = seedDemo(ownerId);
    dsl.update(PROJECT_MEMBER_GROUP)
        .set(PROJECT_MEMBER_GROUP.ROLE, "VIEWER")
        .where(PROJECT_MEMBER_GROUP.PROJECT_ID.eq(demo.projectId()))
        .and(PROJECT_MEMBER_GROUP.GROUP_ID.eq(demo.groupId()))
        .execute();

    String ios = copyInto(ownerId, demo, all());

    assertThat(
            dsl.select(PROJECT_MEMBER_GROUP.GROUP_ID, PROJECT_MEMBER_GROUP.ROLE)
                .from(PROJECT_MEMBER_GROUP)
                .where(PROJECT_MEMBER_GROUP.PROJECT_ID.eq(projectId(ios)))
                .fetch(r -> r.value1() + "|" + r.value2()))
        .containsExactly(demo.groupId() + "|VIEWER");
  }

  /** 8가지 모두로 만들면 멤버·상태·사용자 정의 유형·라벨이 원본과 같다. */
  @Test
  void copies_members_statuses_types_labels() {
    DemoSource demo = seedDemo(ownerId);
    assertThat(statuses(demo.key())).hasSize(5);

    String ios = copyInto(ownerId, demo, all());

    // 상태 — 이름·범주·색·순서까지 원본과 같고 기본 4개가 아니라 5개
    assertThat(statuses(ios)).hasSize(5).isEqualTo(statuses(demo.key()));
    assertThat(statuses(ios)).anyMatch(s -> s.startsWith("리뷰|IN_PROGRESS|INDIGO|"));
    // 사용자 정의 유형 1개 + 시스템 유형은 새 프로젝트 기본 그대로
    assertThat(customTypes(ios)).containsExactly("디자인|PURPLE|Circle");
    assertThat(systemTypeNames(ios)).isEqualTo(systemTypeNames(demo.key())).isNotEmpty();
    // 라벨 3개
    assertThat(labels(ios)).containsExactly("긴급|RED", "백엔드|GREEN", "프론트|BLUE");
    // 멤버 — 원본 멤버 둘(역할 그대로) + 만든 사람 OWNER
    assertThat(members(ios))
        .containsExactlyInAnyOrder(
            ownerId + "|OWNER", demo.memberId() + "|MEMBER", demo.coOwnerId() + "|OWNER");
    // 멤버 그룹 1개
    assertThat(groups(ios)).containsExactly(demo.groupId());
    // 라벨 작성자는 만든 사람
    assertThat(
            dsl.select(LABEL.CREATED_BY)
                .from(LABEL)
                .where(LABEL.PROJECT_ID.eq(projectId(ios)))
                .fetch(LABEL.CREATED_BY))
        .containsOnly(ownerId);
  }

  /** 원본의 보기 전용(VIEWER) 멤버는 새 프로젝트에도 VIEWER 로 옮긴다(WP-3065) — MEMBER 로 올라가지 않는다. */
  @Test
  void copies_viewer_member_as_viewer() {
    DemoSource demo = seedDemo(ownerId);
    long viewer = createUser();
    projectService.addMember(ownerId, demo.key(), new AddMemberRequest(viewer, "VIEWER"));

    String copy = copyInto(ownerId, demo, all());

    assertThat(members(copy)).contains(viewer + "|VIEWER");
  }

  /** 원본의 보기 전용(VIEWER) 멤버도 원본을 읽을 수 있으니 가져오기 원본으로 쓸 수 있다(WP-3065 리뷰) — 쓰기 권한은 필요 없다. */
  @Test
  void viewer_of_source_can_copy_from_it() {
    DemoSource demo = seedDemo(ownerId);
    long viewer = createUser();
    projectService.addMember(ownerId, demo.key(), new AddMemberRequest(viewer, "VIEWER"));

    String copy = copyInto(viewer, demo, all());

    assertThat(labels(copy)).containsExactly("긴급|RED", "백엔드|GREEN", "프론트|BLUE");
    assertThat(members(copy)).contains(viewer + "|OWNER");
  }

  /**
   * 리뷰 후속 — 복사로 더한 사람·부서는 기존 멤버 추가와 같은 변경 알림을 낸다. 사람은 project-member, 부서는 project-member-group 으로
   * 각각 한 번에 모아(만든 사람은 빼고) 새 프로젝트 범위로 낸다 — 같은 트랜잭션 리스너(노트 공간 멤버 맞추기)와 화면 갱신이 손으로 더한 멤버와 같게 돈다.
   */
  @Test
  void copied_members_publish_member_added_events() {
    DemoSource demo = seedDemo(ownerId);

    String ios = copyInto(ownerId, demo, all());

    List<ResourceChangedEvent> memberEvents = memberEvents(ios, "project-member");
    assertThat(memberEvents).hasSize(1);
    assertThat(memberEvents.get(0).op()).isEqualTo(ResourceChangedEvent.OP_CREATED);
    assertThat(memberEvents.get(0).ids())
        .containsExactlyInAnyOrder(demo.memberId(), demo.coOwnerId());
    assertThat(memberEvents.get(0).actorId()).isEqualTo(ownerId);
    List<ResourceChangedEvent> groupEvents = memberEvents(ios, "project-member-group");
    assertThat(groupEvents).hasSize(1);
    assertThat(groupEvents.get(0).op()).isEqualTo(ResourceChangedEvent.OP_CREATED);
    assertThat(groupEvents.get(0).ids()).containsExactly(demo.groupId());
  }

  /** 멤버를 끄면 새 프로젝트에 멤버 변경 알림이 나지 않는다(만든 사람 OWNER 는 생성 알림이 다룬다). */
  @Test
  void members_off_publishes_no_member_events() {
    DemoSource demo = seedDemo(ownerId);

    String ios = copyInto(ownerId, demo, Set.of(ProjectCopyItem.STATUSES, ProjectCopyItem.LABELS));

    assertThat(memberEvents(ios, "project-member")).isEmpty();
    assertThat(memberEvents(ios, "project-member-group")).isEmpty();
  }

  /** 새 프로젝트 범위로 난 해당 리소스의 변경 알림. */
  private List<ResourceChangedEvent> memberEvents(String key, String resource) {
    long id = projectId(key);
    return events.stream(ResourceChangedEvent.class)
        .filter(e -> e.resource().equals(resource) && e.scopeId() == id)
        .toList();
  }

  /** AC6 — 상태·라벨만 고르면 멤버는 만든 사람 하나, 사용자 정의 유형은 없다. */
  @Test
  void statuses_and_labels_only() {
    DemoSource demo = seedDemo(ownerId);

    String ios = copyInto(ownerId, demo, Set.of(ProjectCopyItem.STATUSES, ProjectCopyItem.LABELS));

    assertThat(statuses(ios)).isEqualTo(statuses(demo.key()));
    assertThat(labels(ios)).hasSize(3);
    assertThat(members(ios)).containsExactly(ownerId + "|OWNER");
    assertThat(groups(ios)).isEmpty();
    assertThat(customTypes(ios)).isEmpty();
  }

  /** 상태를 끄면 새 프로젝트는 트리거가 넣은 기본 4상태 그대로다. */
  @Test
  void statuses_off_keeps_default_four() {
    DemoSource demo = seedDemo(ownerId);

    String ios = copyInto(ownerId, demo, Set.of(ProjectCopyItem.LABELS));

    assertThat(statuses(ios))
        .containsExactly(
            "할 일|TODO|GRAY|0", "진행 중|IN_PROGRESS|BLUE|1", "완료|DONE|GREEN|2", "취소|CANCELED|GRAY|3");
  }

  /** 비활성(정지) 멤버는 건너뛴다 — 생성은 성공한다. */
  @Test
  void inactive_member_skipped() {
    DemoSource demo = seedDemo(ownerId);
    TestFixtures.suspendMember(dsl, demo.memberId(), 1L);

    String ios = copyInto(ownerId, demo, all());

    assertThat(members(ios))
        .containsExactlyInAnyOrder(ownerId + "|OWNER", demo.coOwnerId() + "|OWNER");
  }

  /** AC5 — 복사본은 원본과 독립이다. 새 프로젝트 라벨 이름을 바꿔도 원본은 그대로. */
  @Test
  void copy_is_independent() {
    DemoSource demo = seedDemo(ownerId);
    String ios = copyInto(ownerId, demo, all());
    long iosLabelId =
        dsl.select(LABEL.ID)
            .from(LABEL)
            .where(LABEL.PROJECT_ID.eq(projectId(ios)).and(LABEL.NAME.eq("긴급")))
            .fetchOne(LABEL.ID);

    labelService.update(ownerId, ios, iosLabelId, new CreateLabelRequest("아주긴급", "RED"));

    assertThat(labels(ios)).contains("아주긴급|RED");
    assertThat(labels(demo.key())).containsExactly("긴급|RED", "백엔드|GREEN", "프론트|BLUE");
  }

  /** 이슈는 복사하지 않는다. */
  @Test
  void no_issues_copied() {
    DemoSource demo = seedDemo(ownerId);
    IssueSeeds.insert(
        issueRepository, dsl, demo.projectId(), 1, "원본 이슈", null, "MID", null, ownerId);
    assertThat(dsl.fetchCount(ISSUE, ISSUE.PROJECT_ID.eq(demo.projectId()))).isEqualTo(1);

    String ios = copyInto(ownerId, demo, all());

    assertThat(dsl.fetchCount(ISSUE, ISSUE.PROJECT_ID.eq(projectId(ios)))).isZero();
  }

  /** 만든 사람이 원본에서는 MEMBER 여도 새 프로젝트에서는 OWNER 다. */
  @Test
  void caller_is_owner_even_if_member_in_source() {
    DemoSource demo = seedDemo(ownerId);

    String ios = copyInto(demo.memberId(), demo, all());

    assertThat(members(ios))
        .containsExactlyInAnyOrder(
            demo.memberId() + "|OWNER", ownerId + "|OWNER", demo.coOwnerId() + "|OWNER");
  }

  /** AC4 일부 — 구성 요소(보관 제외)·필드(선택지 3)·템플릿(시스템·사용자 정의 유형)이 같은 값으로 복사된다. */
  @Test
  void copies_components_fields_templates() {
    DemoSource demo = seedDemo(ownerId);
    assertThat(components(demo.key())).hasSize(3);

    String ios = copyInto(ownerId, demo, all());

    // 구성 요소 — 보관된 「레거시」는 빠지고 활성 2개만, 담당자(MEMBER 한 명)도 그대로
    assertThat(components(ios))
        .containsExactly("API|백엔드 서버|" + demo.memberId() + "|false", "웹|null|null|false");
    // 필드 1개·선택지 3개
    assertThat(fields(ios)).hasSize(1).isEqualTo(fields(demo.key()));
    assertThat(fields(ios).get(0)).contains("iOS", "Android", "웹");
    // 템플릿 2개 — 이름·본문·우선순위·기본 여부·순서가 같다
    assertThat(templates(ios)).hasSize(2).isEqualTo(templates(demo.key()));
    assertThat(templates(ios))
        .contains("TASK|작업 템플릿|## 할 일\n- [ ] |HIGH|true|0", "디자인|시안 템플릿|시안 링크:|null|true|0");
    // 템플릿 라벨은 새 프로젝트의 라벨 id
    assertThat(templateLabelIds(ios, "작업 템플릿")).isEqualTo(labelIds(ios, "프론트", "긴급")).hasSize(2);
    assertThat(templateLabelIds(ios, "시안 템플릿")).isEmpty();
    // 템플릿 유형은 원본이 아니라 새 프로젝트의 유형이다
    assertThat(
            dsl.select(ISSUE_TYPE_DEF.PROJECT_ID)
                .from(ISSUE_TEMPLATE)
                .join(ISSUE_TYPE_DEF)
                .on(ISSUE_TYPE_DEF.ID.eq(ISSUE_TEMPLATE.TYPE_ID))
                .where(ISSUE_TEMPLATE.PROJECT_ID.eq(projectId(ios)))
                .fetch(ISSUE_TYPE_DEF.PROJECT_ID))
        .containsOnly(projectId(ios));
  }

  /** AC7 — 라벨을 끄고 템플릿만 가져오면 템플릿은 라벨 없이 복사되고 생성은 성공한다. */
  @Test
  void template_without_labels_when_labels_off() {
    DemoSource demo = seedDemo(ownerId);

    String ios = copyInto(ownerId, demo, Set.of(ProjectCopyItem.TEMPLATES));

    assertThat(labels(ios)).isEmpty();
    assertThat(templates(ios)).hasSize(1).first().asString().startsWith("TASK|작업 템플릿|");
    assertThat(templateLabelIds(ios, "작업 템플릿")).isEmpty();
  }

  /** 유형을 끄면 사용자 정의 유형에 단 템플릿은 건너뛰고 시스템 유형(TASK) 템플릿은 복사한다. */
  @Test
  void template_on_custom_type_skipped_when_types_off() {
    DemoSource demo = seedDemo(ownerId);

    String ios = copyInto(ownerId, demo, Set.of(ProjectCopyItem.TEMPLATES));

    assertThat(templates(ios)).hasSize(1);
    assertThat(templates(ios).get(0)).startsWith("TASK|");
    // 유형을 켜면 사용자 정의 유형의 템플릿도 따라온다
    String withTypes =
        copyInto(ownerId, demo, Set.of(ProjectCopyItem.TEMPLATES, ProjectCopyItem.ISSUE_TYPES));
    assertThat(templates(withTypes)).hasSize(2);
  }

  /** 구성 요소 담당자는 새 프로젝트 멤버일 때만 남는다 — 멤버를 끄면 비우고, 모두 가져오면 유지한다. */
  @Test
  void component_assignee_cleared_when_not_member() {
    DemoSource demo = seedDemo(ownerId);

    String components = copyInto(ownerId, demo, Set.of(ProjectCopyItem.COMPONENTS));
    assertThat(components(components))
        .containsExactly("API|백엔드 서버|null|false", "웹|null|null|false");

    String everything = copyInto(ownerId, demo, all());
    assertThat(components(everything).get(0)).isEqualTo("API|백엔드 서버|" + demo.memberId() + "|false");
  }

  /** 원본 담당자가 만든 사람이면 멤버를 끄고도 유지한다 — 만든 사람은 새 프로젝트의 OWNER 다. */
  @Test
  void component_assignee_kept_when_caller() {
    DemoSource demo = seedDemo(ownerId);

    String ios = copyInto(demo.memberId(), demo, Set.of(ProjectCopyItem.COMPONENTS));

    assertThat(components(ios).get(0)).isEqualTo("API|백엔드 서버|" + demo.memberId() + "|false");
  }

  /** 워크플로우 「이름|켜짐|활성 버전 번호|초안 YAML == 활성 YAML 인가」(이름 순) — 지운 정의는 뺀다. */
  private List<String> workflows(String key) {
    return dsl.select(
            WORKFLOW.NAME,
            WORKFLOW.ENABLED,
            WORKFLOW_VERSION.VERSION_NO,
            WORKFLOW.DRAFT_YAML.eq(WORKFLOW_VERSION.SOURCE_YAML))
        .from(WORKFLOW)
        .leftJoin(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.ID.eq(WORKFLOW.ACTIVE_VERSION_ID))
        .where(WORKFLOW.PROJECT_ID.eq(projectId(key)).and(WORKFLOW.DELETED_AT.isNull()))
        .orderBy(WORKFLOW.NAME)
        .fetch(ProjectSettingsCopyTest::joined);
  }

  /** 프로젝트의 「라벨 흐름」 정의 id. */
  private long labelFlowId(String key) {
    return dsl.select(WORKFLOW.ID)
        .from(WORKFLOW)
        .where(WORKFLOW.PROJECT_ID.eq(projectId(key)).and(WORKFLOW.NAME.eq("라벨 흐름")))
        .fetchOne(WORKFLOW.ID);
  }

  /** 「라벨 흐름」 활성 버전의 모델 JSON. */
  private String activeModelJson(String key) {
    return dsl.select(WORKFLOW_VERSION.MODEL)
        .from(WORKFLOW)
        .join(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.ID.eq(WORKFLOW.ACTIVE_VERSION_ID))
        .where(WORKFLOW.ID.eq(labelFlowId(key)))
        .fetchOne(WORKFLOW_VERSION.MODEL)
        .data();
  }

  /** 「라벨 흐름」의 담당 지정 「종류|키|사용자 id」. */
  private Set<String> workflowAssignments(String key) {
    return dsl.select(
            WORKFLOW_ASSIGNMENT.KIND, WORKFLOW_ASSIGNMENT.KEY, WORKFLOW_ASSIGNMENT.USER_ID)
        .from(WORKFLOW_ASSIGNMENT)
        .where(WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(labelFlowId(key)))
        .fetchSet(ProjectSettingsCopyTest::joined);
  }

  /** AC4 일부 — 게시한 워크플로우만 꺼진 채 복사된다(게시 없는 초안·지운 것은 빠지고, 원본의 켜짐 상태는 따라오지 않는다). */
  @Test
  void copies_published_workflow_disabled() {
    DemoSource demo = seedDemo(ownerId);
    // 원본: 켜진 게시본 + 게시 없는 초안 + (지워서 안 보이는) 게시본
    assertThat(workflows(demo.key()))
        .containsExactlyInAnyOrder("라벨 흐름|true|1|true", "초안만|false|null|null");

    String ios = copyInto(ownerId, demo, all());

    // 새 프로젝트: 게시본 1개, 꺼짐, 활성 버전 1, 초안 YAML 이 활성 YAML 과 같다
    assertThat(workflows(ios)).containsExactly("라벨 흐름|false|1|true");
    String sourceYaml =
        dsl.select(WORKFLOW_VERSION.SOURCE_YAML)
            .from(WORKFLOW)
            .join(WORKFLOW_VERSION)
            .on(WORKFLOW_VERSION.ID.eq(WORKFLOW.ACTIVE_VERSION_ID))
            .where(WORKFLOW.ID.eq(demo.workflowId()))
            .fetchOne(WORKFLOW_VERSION.SOURCE_YAML);
    String copiedYaml =
        dsl.select(WORKFLOW.DRAFT_YAML)
            .from(WORKFLOW)
            .where(WORKFLOW.ID.eq(labelFlowId(ios)))
            .fetchOne(WORKFLOW.DRAFT_YAML);
    assertThat(copiedYaml).isEqualTo(sourceYaml);
    // 원본은 그대로 켜져 있다
    assertThat(workflows(demo.key())).contains("라벨 흐름|true|1|true");
  }

  /** 모델에 박힌 라벨 id(시작 조건·트리거)는 원본 라벨이 아니라 새 프로젝트의 같은 이름 라벨 id 로 바뀐다. */
  @Test
  void workflow_label_ids_remapped() {
    DemoSource demo = seedDemo(ownerId);

    String ios = copyInto(ownerId, demo, all());

    var copied = WorkflowModelJson.read(activeModelJson(ios));
    var original = WorkflowModelJson.read(activeModelJson(demo.key()));
    long iosFront = labelIds(ios, "프론트").iterator().next();
    long iosBack = labelIds(ios, "백엔드").iterator().next();
    long demoFront = labelIds(demo.key(), "프론트").iterator().next();
    assertThat(original.start().get(0).issueLabelId()).isEqualTo(demoFront);
    assertThat(copied.start().get(0).issueLabelId()).isEqualTo(iosFront).isNotEqualTo(demoFront);
    assertThat(copied.triggers().get(0).labelId()).isEqualTo(iosBack);
  }

  /**
   * 라벨을 끄고 워크플로우(와 담당 지정을 채울 멤버)만 가져오면 시작 조건·트리거가 쓰는 라벨이 새 프로젝트에 없어 게시 검사를 통과하지 못한다 — 존재하지 않는 라벨 id
   * 를 박은 게시본을 만들지 않고 초안으로만 옮겨진다(버전 없음).
   */
  @Test
  void workflow_draft_when_labels_off() {
    DemoSource demo = seedDemo(ownerId);

    String ios =
        copyInto(ownerId, demo, Set.of(ProjectCopyItem.WORKFLOWS, ProjectCopyItem.MEMBERS));

    assertThat(workflows(ios)).containsExactly("라벨 흐름|false|null|null");
    assertThat(dsl.fetchCount(WORKFLOW_VERSION, WORKFLOW_VERSION.WORKFLOW_ID.eq(labelFlowId(ios))))
        .isZero();
  }

  /** 담당 지정은 새 프로젝트의 실제 멤버만 따라온다 — 멤버를 끄면 비고, 모두 가져오면 역할·노드 담당이 그대로 있다. */
  @Test
  void workflow_assignments_filtered_to_members() {
    DemoSource demo = seedDemo(ownerId);
    String a = String.valueOf(demo.memberId());
    String b = String.valueOf(demo.coOwnerId());

    String noMembers =
        copyInto(
            ownerId,
            demo,
            Set.of(ProjectCopyItem.WORKFLOWS, ProjectCopyItem.LABELS, ProjectCopyItem.STATUSES));
    assertThat(workflowAssignments(noMembers)).isEmpty();
    // 역할에 사람이 없어 게시 검사를 통과하지 못하므로 게시하지 않고 초안으로만 옮겨진다.
    assertThat(workflows(noMembers)).containsExactly("라벨 흐름|false|null|null");

    String everything = copyInto(ownerId, demo, all());
    assertThat(workflowAssignments(everything))
        .containsExactlyInAnyOrder("ROLE|owner|" + a, "ROLE|owner|" + b, "NODE|pick|" + a);
  }

  /** 일정 트리거로 사용자 정의 유형 「디자인」 이슈를 만드는 정의 — 새 프로젝트에 그 유형이 없으면 게시 검사가 오류로 막는다. */
  private static final String SCHEDULE_FLOW_YAML =
      """
      schema: genia/workflow@1
      roles:
        owner: {}
      triggers:
        - on: schedule
          schedule:
            frequency: weekly
            time: '09:00'
            daysOfWeek: [MONDAY]
            issueTemplate: { title: 주간 시안 점검, type: 디자인 }
      nodes:
        start: { type: start }
        work: { type: human_task, role: owner, outcomes: { done: { to: end, name: 완료 } } }
        end: { type: end }
      start:
        - { when: { issueType: 디자인 }, to: work }
      """;

  /** 이름으로 워크플로우 id(지운 정의 제외). */
  private long workflowIdByName(String key, String name) {
    return dsl.select(WORKFLOW.ID)
        .from(WORKFLOW)
        .where(
            WORKFLOW
                .PROJECT_ID
                .eq(projectId(key))
                .and(WORKFLOW.NAME.eq(name))
                .and(WORKFLOW.DELETED_AT.isNull()))
        .fetchOne(WORKFLOW.ID);
  }

  /**
   * 새 프로젝트에서 게시 검사를 통과하지 못하는 정의(없는 사용자 정의 유형으로 일정 이슈를 만든다)는 게시하지 않고 초안으로만 옮긴다 — 활성 버전·버전 행이 없고 꺼져
   * 있으며 초안은 원본 게시 원문이다. 담당 지정은 그대로 옮기고, 같은 복사의 통과하는 정의(「라벨 흐름」)는 평소처럼 게시된다. 유형까지 가져오면 둘 다 게시된다.
   */
  @Test
  void workflow_copied_as_draft_when_invalid_in_target() {
    DemoSource demo = seedDemo(ownerId);
    long scheduleFlow =
        workflowService
            .create(
                demo.projectId(), new CreateWorkflowRequest("일정 흐름", SCHEDULE_FLOW_YAML), ownerId)
            .id();
    workflowService.updateAssignments(
        scheduleFlow,
        new UpdateAssignmentsRequest("ROLE", "owner", List.of(demo.memberId()), null),
        ownerId);
    workflowService.publish(scheduleFlow, null, false, ownerId);

    // 유형(ISSUE_TYPES)을 끄면 새 프로젝트에 「디자인」이 없다. 멤버·라벨은 가져와 「라벨 흐름」은 통과한다.
    String ios =
        copyInto(
            ownerId,
            demo,
            Set.of(ProjectCopyItem.WORKFLOWS, ProjectCopyItem.LABELS, ProjectCopyItem.MEMBERS));

    assertThat(workflows(ios))
        .containsExactlyInAnyOrder("라벨 흐름|false|1|true", "일정 흐름|false|null|null");
    long draftId = workflowIdByName(ios, "일정 흐름");
    var row =
        dsl.select(WORKFLOW.ENABLED, WORKFLOW.ACTIVE_VERSION_ID, WORKFLOW.DRAFT_YAML)
            .from(WORKFLOW)
            .where(WORKFLOW.ID.eq(draftId))
            .fetchOne();
    assertThat(row.value1()).isFalse();
    assertThat(row.value2()).isNull();
    assertThat(row.value3()).isEqualTo(SCHEDULE_FLOW_YAML);
    assertThat(dsl.fetchCount(WORKFLOW_VERSION, WORKFLOW_VERSION.WORKFLOW_ID.eq(draftId))).isZero();
    // 담당 지정은 초안에도 따라온다(멤버를 가져왔으므로).
    assertThat(
            dsl.fetch(WORKFLOW_ASSIGNMENT, WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(draftId)).stream()
                .map(r -> r.getKind() + "|" + r.getKey() + "|" + r.getUserId())
                .toList())
        .containsExactly("ROLE|owner|" + demo.memberId());

    // 유형까지 가져오면 새 프로젝트에서도 통과해 둘 다 게시된다.
    String full = copyInto(ownerId, demo, all());
    assertThat(workflows(full))
        .containsExactlyInAnyOrder("라벨 흐름|false|1|true", "일정 흐름|false|1|true");
  }

  /** AC4 — 8가지를 모두 가져오면 상태·라벨·구성 요소·필드·템플릿·멤버·꺼진 워크플로우가 갖춰지고 이슈·사이클은 없다. */
  @Test
  void full_copy_matches_ac4() {
    DemoSource demo = seedDemo(ownerId);

    String ios = copyInto(ownerId, demo, all());

    assertThat(statuses(ios)).hasSize(5);
    assertThat(labels(ios)).hasSize(3);
    assertThat(components(ios)).hasSize(2);
    assertThat(fields(ios)).hasSize(1);
    assertThat(fields(ios).get(0)).contains("iOS", "Android", "웹");
    assertThat(templates(ios)).hasSize(2);
    assertThat(members(ios)).hasSize(3); // 멤버 2 + 만든 사람 OWNER
    assertThat(workflows(ios)).containsExactly("라벨 흐름|false|1|true");
    long iosId = projectId(ios);
    assertThat(dsl.fetchCount(ISSUE, ISSUE.PROJECT_ID.eq(iosId))).isZero();
    assertThat(dsl.fetchCount(CYCLE, CYCLE.PROJECT_ID.eq(iosId))).isZero();
  }

  // ───── 시드 ─────

  /** 레코드의 모든 칼럼을 「|」 로 이어 비교용 문자열로 만든다(null 은 「null」). */
  private static String joined(Record r) {
    return Arrays.stream(r.intoArray()).map(String::valueOf).collect(Collectors.joining("|"));
  }

  /** 현재 테넌트의 ACTIVE 멤버인 사람(HUMAN) 한 명(addMember 가 테넌트 소속을 검증한다). */
  private long createUser() {
    return TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
  }
}
