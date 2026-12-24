package com.workplace.issue.workflow.service;

import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.domain.IssueTypeNames;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.dto.IssueTextLimits;
import com.workplace.issue.dto.IssueTypeRow;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.issue.service.IssueIntegrationStatusAdapter;
import com.workplace.issue.service.IssueService;
import com.workplace.issue.workflow.domain.ActiveMember;
import com.workplace.issue.workflow.domain.AssigneeResolution;
import com.workplace.issue.workflow.domain.AssigneeResolution.Resolution;
import com.workplace.issue.workflow.domain.RunRoleMembers;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Schedule;
import com.workplace.issue.workflow.domain.WorkflowModel.ScheduleFrequency;
import com.workplace.issue.workflow.domain.WorkflowModel.ScheduleOverlap;
import com.workplace.issue.workflow.domain.WorkflowModel.ScheduledIssueTemplate;
import com.workplace.issue.workflow.domain.WorkflowModel.Trigger;
import com.workplace.issue.workflow.domain.WorkflowModel.TriggerKind;
import com.workplace.issue.workflow.domain.WorkflowRouting;
import com.workplace.issue.workflow.domain.WorkflowRouting.Route;
import com.workplace.issue.workflow.domain.WorkflowRouting.StartMatch;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.repository.WorkflowRepository.EnabledPublishedInTenant;
import com.workplace.issue.workflow.repository.WorkflowScheduleRepository;
import com.workplace.issue.workflow.repository.WorkflowScheduleRepository.OpenScheduledRun;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.repository.ProjectRepository;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 워크플로우 일정 트리거(WP-2185) — 지금 KST 분에 해당하는 일정 회차마다 이슈를 하나 만들고 같은 트랜잭션에서 워크플로우 실행을 시작한다.
 *
 * <p>규칙:
 *
 * <ul>
 *   <li>지금 분만 처리한다 — 서버가 멈춰 지나간 회차는 따라잡지 않는다.
 *   <li>켜져 있고 게시된 정의의 활성 버전만 본다.
 *   <li>회차마다 (정의, KST 날짜, KST 시각) 유일 선점 행으로 이슈를 최대 하나만 만든다 — 여러 서버·재시작에도 안전하다. 같은 날 시각을 옮기면 다른 회차다.
 *   <li>시작 경로가 「시작하지 않음」이면 이슈도 실행도 만들지 않고 회차를 SKIPPED 로 남긴다.
 *   <li>이전 실행(같은 정의의 일정이 시작해 아직 활성)이 남아 있으면 일정의 overlap 대로 한다(WP-3364) — allow 는 그대로 만들고, skip 은
 *       회차를 SKIPPED 로 남기고, replace 는 이전 이슈·실행·AI 작업을 취소한 뒤 만든다. 다른 까닭으로 건너뛰는 회차(만들 이슈의 상위가 취소할 이슈인
 *       때 포함)는 취소하지 않고, 새 시작이 되지 않으면 취소도 되돌아간다.
 *   <li>보고자는 사람이 아니라 시스템(NULL)이다 — 사람으로 가장하지 않는다.
 * </ul>
 *
 * <p>트랜잭션: 스케줄러는 테넌트 컨텍스트만 세운다. 후보 조회는 짧은 읽기 트랜잭션, 회차 처리는 회차마다 따로 연 트랜잭션이다 — 한 회차의 실패는 그 회차만
 * 되돌린다(선점도 함께 사라진다). 폴러가 분 안에서 여러 번 돌므로 되돌아간 회차는 같은 분의 다음 틱이 다시 시도한다. 반대로 다시 해도 같은 까닭으로 실패할 설정
 * 문제(참조 없음·이슈 생성 규칙 위반)는 이슈를 만들기 전에 판정해 까닭과 함께 SKIPPED 로 커밋한다.
 */
@Slf4j
@Service
public class WorkflowScheduleService {

  /** 일정 시각의 기준 시간대 — 화면·YAML 의 시각은 KST 다. */
  static final ZoneId KST = ZoneId.of("Asia/Seoul");

  /** 시작 경로가 「시작하지 않음」인 회차의 건너뛴 까닭. */
  static final String NO_START_REASON = "시작 조건이 맞지 않음";

  /** 시작 노드의 담당을 정할 수 없는 회차의 건너뛴 까닭 앞머리 — 뒤에 배정 규칙 위반 문장(시작 API 오류와 같은 문장)을 붙인다. */
  static final String START_ASSIGNEE_REASON = "시작 담당을 정할 수 없음: ";

  /** 이전 실행이 남아 건너뛴 회차의 까닭 앞머리(WP-3364) — 뒤에 괄호로 남은 이슈 키를 붙인다. */
  static final String OVERLAP_REASON = "이전 실행이 남아 있음";

  /** 이전 실행을 취소한 이력의 행위자 라벨(WP-3364) — 라벨이 있으면 이 상태 변경이 새 실행을 시작시키지 않는다(WP-2367). */
  static final String OVERLAP_ACTOR_LABEL = "시스템 · 다음 회차 시작";

  private final WorkflowRepository workflowRepository;
  private final WorkflowScheduleRepository scheduleRepository;
  private final WorkflowModelLoader modelLoader;
  private final WorkflowMemberLookup memberLookup;
  private final WorkflowAssignmentLookup assignmentLookup;
  private final WorkflowRunService runService;
  private final IssueService issueService;
  private final IssueRepository issueRepository;
  private final IssueTypeRepository typeRepository;
  private final ProjectRepository projectRepository;
  private final ProjectMemberRepository memberRepository;
  private final IssueIntegrationStatusAdapter statusAdapter;

  /** 후보 조회용 읽기 트랜잭션. */
  private final TransactionTemplate readTx;

  /** 회차 하나의 처리 트랜잭션 — 선점·이슈 생성·실행 시작을 한 단위로 묶는다. */
  private final TransactionTemplate occurrenceTx;

  /** 후보 판정 안에서 정의 하나의 모델 읽기를 감싸는 저장점 — 그 정의의 SQL 오류가 바깥 읽기 트랜잭션을 중단 상태로 남기지 않게. */
  private final TransactionTemplate defTx;

  public WorkflowScheduleService(
      WorkflowRepository workflowRepository,
      WorkflowScheduleRepository scheduleRepository,
      WorkflowModelLoader modelLoader,
      WorkflowMemberLookup memberLookup,
      WorkflowAssignmentLookup assignmentLookup,
      WorkflowRunService runService,
      IssueService issueService,
      IssueRepository issueRepository,
      IssueTypeRepository typeRepository,
      ProjectRepository projectRepository,
      ProjectMemberRepository memberRepository,
      IssueIntegrationStatusAdapter statusAdapter,
      PlatformTransactionManager txManager) {
    this.workflowRepository = workflowRepository;
    this.scheduleRepository = scheduleRepository;
    this.modelLoader = modelLoader;
    this.memberLookup = memberLookup;
    this.assignmentLookup = assignmentLookup;
    this.runService = runService;
    this.issueService = issueService;
    this.issueRepository = issueRepository;
    this.typeRepository = typeRepository;
    this.projectRepository = projectRepository;
    this.memberRepository = memberRepository;
    this.statusAdapter = statusAdapter;
    this.readTx = new TransactionTemplate(txManager);
    this.readTx.setReadOnly(true);
    this.occurrenceTx = new TransactionTemplate(txManager);
    this.defTx = new TransactionTemplate(txManager);
    this.defTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
  }

  /**
   * 이번 분에 처리할 회차 한 건 — 정의와 그 활성 버전, 맞은 일정, 회차의 KST 날짜·분. 날짜·분은 폴 하나에서 한 번만 계산해 싣는다(후보 조회와 회차 처리가 같은
   * 분을 본다). 후보 조회와 회차 처리 사이에 정의가 바뀌는 경우를 시험이 재현할 수 있게 패키지 범위다.
   */
  record Due(
      EnabledPublishedInTenant def,
      WorkflowModel model,
      Schedule schedule,
      LocalDate date,
      LocalTime minute) {}

  /**
   * 현재 테넌트에서 지금 KST 분에 해당하는 일정 회차를 처리한다.
   *
   * @param now 지금 시각(초 이하는 버리고 분으로 본다)
   * @return 이번에 만든 이슈 수
   */
  public int runDue(Instant now) {
    int created = 0;
    for (Due due : dueAt(now)) {
      if (processDue(due)) created++;
    }
    return created;
  }

  /**
   * 지금 KST 분에 해당하는 회차 후보 — 읽기 트랜잭션 하나로 정의와 활성 버전 모델을 읽는다. KST 날짜·분은 여기서 한 번만 계산한다.
   *
   * <p>정의마다의 모델 읽기는 저장점(중첩 트랜잭션) 안에서 한다(WP-2185 리뷰 후속) — 한 정의의 버전 행 읽기가 SQL 오류로 실패하면 Postgres 가 그
   * 트랜잭션의 뒤 문장을 모두 거절하므로, 저장점으로 되돌려 같은 테넌트의 다른 정의 일정까지 그 분에 멈추지 않게 한다.
   */
  List<Due> dueAt(Instant now) {
    ZonedDateTime local = now.atZone(KST).truncatedTo(ChronoUnit.MINUTES);
    List<Due> dues = readTx.execute(s -> findDue(local.toLocalDate(), local.toLocalTime()));
    return dues == null ? List.of() : dues;
  }

  /**
   * 후보 회차 하나를 자기 트랜잭션에서 처리한다. 후보를 읽은 뒤 정의가 다시 게시되거나 꺼졌으면 실행 시작이 거절돼 이슈·선점이 모두 되돌아간다.
   *
   * @return 이슈를 만들었으면 참
   */
  boolean processDue(Due due) {
    LocalDate date = due.date();
    LocalTime minute = due.minute();
    try {
      return Boolean.TRUE.equals(occurrenceTx.execute(s -> process(due, s)));
    } catch (RuntimeException e) {
      // 한 회차의 실패는 다음 회차를 막지 않는다 — 그 트랜잭션(선점 포함)만 되돌아간다.
      log.warn(
          "[workflow-schedule] 정의 {} 회차 {} {} 처리 실패: {}",
          due.def().id(),
          date,
          minute,
          e.toString(),
          e);
      return false;
    }
  }

  /**
   * 켜지고 게시된 정의 중 이 날짜·분의 회차를 아직 처리하지 않은 것. 일정 트리거가 맞는지는 정의마다 {@link #dueOf} 가 본다(정의마다 한 회차 — 유일 선점
   * 열쇠가 정의·날짜·시각이다).
   *
   * <p>이 분의 회차 행이 이미 커밋된(CREATED·SKIPPED) 정의는 뺀다 — 분 안의 뒤 틱(:15·:30·:45)이 처리를 마친 회차를 다시 선점하려다 충돌로
   * 빈손이 되며 id 시퀀스만 쓰지 않게. 되돌아간 회차는 행이 남지 않으므로 그대로 다시 시도한다. 동시에 도는 폴러끼리의 경합은 여전히 유일 색인 선점이 막는다.
   */
  private List<Due> findDue(LocalDate date, LocalTime minute) {
    Set<Long> handled = scheduleRepository.findOccurredWorkflowIds(date, minute);
    List<Due> out = new ArrayList<>();
    for (EnabledPublishedInTenant def : workflowRepository.findEnabledPublishedInTenant()) {
      if (handled.contains(def.id())) {
        continue;
      }
      // 정의 하나의 모델을 읽거나 해석하다 실패해도(깨진 버전 행·일시 오류) 그 정의만 건너뛴다. 폴러가 분마다 여러 번 돌므로 스택은 DEBUG 로만 남긴다.
      try {
        Due due = defTx.execute(s -> dueOf(def, date, minute));
        if (due != null) {
          out.add(due);
        }
      } catch (RuntimeException e) {
        log.warn(
            "[workflow-schedule] 정의 {}({}) 버전 {} 후보 판정 실패 — 이 정의만 건너뜀: {}",
            def.id(),
            def.name(),
            def.activeVersionId(),
            e.toString());
        log.debug("[workflow-schedule] 정의 {} 후보 판정 실패 스택", def.id(), e);
      }
    }
    return out;
  }

  /** 정의 하나의 활성 버전 모델에서 이 날짜·분에 맞는 첫 일정 트리거로 회차를 만든다. 맞는 일정이 없으면 null. */
  private Due dueOf(EnabledPublishedInTenant def, LocalDate date, LocalTime minute) {
    WorkflowModel model = modelLoader.get(def.activeVersionId());
    for (Trigger t : model.effectiveTriggers()) {
      if (t.kind() == TriggerKind.SCHEDULE && matches(t.schedule(), date, minute)) {
        return new Due(def, model, t.schedule(), date, minute);
      }
    }
    return null;
  }

  /** 일정이 이 날짜·분에 해당하는지 — 시각이 같고, 매일이거나 매주 요일 목록에 그날 요일이 있다. */
  static boolean matches(Schedule schedule, LocalDate date, LocalTime minute) {
    if (schedule == null || schedule.time() == null || schedule.frequency() == null) {
      return false;
    }
    if (!schedule.time().truncatedTo(ChronoUnit.MINUTES).equals(minute)) {
      return false;
    }
    return schedule.frequency() == ScheduleFrequency.DAILY
        || schedule.daysOfWeek().contains(date.getDayOfWeek());
  }

  /**
   * 회차 하나 — 선점, 참조 해석, 시작 경로 미리 판정, 번호 매김, 이슈 생성, 실행 시작, 결과 기록. 실행 시작이 되지 않으면(그사이 정의가 꺼지거나 버전이 바뀜)
   * 트랜잭션 전체를 되돌려 이슈만 남지 않게 한다.
   *
   * @return 이슈를 만들었으면 참
   */
  private boolean process(Due due, org.springframework.transaction.TransactionStatus status) {
    EnabledPublishedInTenant def = due.def();
    LocalDate date = due.date();
    LocalTime minute = due.minute();
    ScheduledIssueTemplate template = due.schedule().issueTemplate();
    if (template == null || template.title() == null) {
      return false;
    }
    Optional<Long> claimed =
        scheduleRepository.claim(
            def.projectId(),
            def.id(),
            def.name(),
            def.activeVersionId(),
            date,
            minute,
            template.title());
    if (claimed.isEmpty()) {
      // 다른 서버·이전 폴이 이미 처리했다.
      return false;
    }
    long occurrenceId = claimed.get();
    ProjectRow project = projectRepository.findById(def.projectId()).orElse(null);
    if (project == null) {
      return skip(occurrenceId, def, "프로젝트를 찾을 수 없음");
    }

    // 참조 해석 — 정의 저장 때 검사했지만 그 뒤 지워지거나 빠질 수 있다. 못 찾으면 이 회차는 건너뛴다(같은 회차를 다시 시도하지 않는다).
    IssueTypeRow type = findType(project.id(), template.type()).orElse(null);
    IssueRow parent = null;
    if (template.parentIssueKey() != null && !template.parentIssueKey().isBlank()) {
      parent = findParent(project, template.parentIssueKey()).orElse(null);
      if (parent == null) {
        return skip(occurrenceId, def, "상위 이슈 " + template.parentIssueKey() + " 를 찾을 수 없음");
      }
    }
    if (type == null) {
      return skip(occurrenceId, def, "이슈 유형 " + template.type() + " 를 찾을 수 없음");
    }
    Long parentId = parent == null ? null : parent.id();
    // 시스템 생성 규칙을 이슈 번호를 쓰기 전에 미리 판정한다 — createBySystem 이 같은 판정으로 던지면 트랜잭션째 되돌아가 SKIPPED 도 남지 않고
    // 같은 분의 다음 틱마다 같은 실패를 되풀이한다. 상위는 공유 잠금으로 읽었으므로 판정 뒤 상위 상태가 바뀌지 않는다.
    IssueTypeRow parentType =
        parent == null ? null : typeRepository.findById(parent.typeId()).orElse(null);
    if (parent != null && parentType == null) {
      return skip(occurrenceId, def, "상위 이슈 " + template.parentIssueKey() + " 의 유형을 확인할 수 없음");
    }
    Optional<IssueService.SystemCreateViolation> violation =
        IssueService.checkSystemCreate(project, type, parent, parentType, IssueStatuses.TODO);
    if (violation.isPresent()) {
      return skip(occurrenceId, def, "이슈 생성 규칙 위반: " + violation.get().message());
    }
    List<ActiveMember> active = memberLookup.activeMembersOf(project.id());
    Long assigneeId = null;
    if (template.assigneeUsername() != null && !template.assigneeUsername().isBlank()) {
      assigneeId = findAssignee(active, template.assigneeUsername().strip());
      if (assigneeId == null) {
        return skip(occurrenceId, def, "담당자 " + template.assigneeUsername() + " 가 활성 구성원이 아님");
      }
    }

    // 시작 경로를 이슈를 만들기 전에 판정한다 — 「시작하지 않음」이면 이슈를 만들지 않는다.
    List<Long> assignees = assigneeId == null ? List.of() : List.of(assigneeId);
    RunRoleMembers members = assignmentLookup.membersOf(due.model(), active, def.id());
    Optional<StartMatch> match =
        WorkflowRouting.start(
            due.model(),
            assignees,
            members,
            IssueTypeNames.namesOf(type.name()),
            // 회차마다 새로 만드는 이슈라 라벨이 없다 — 라벨 시작 조건(WP-2186)은 맞지 않는다.
            Map.of());
    if (match.isEmpty()) {
      // 설정 오류가 아니라 정상 판정이라 경고 없이 정보로만 남긴다.
      log.info(
          "[workflow-schedule] 정의 {}({}) 회차 {} {}: 시작 조건이 맞지 않아 건너뜀",
          def.id(),
          def.name(),
          date,
          minute);
      scheduleRepository.markSkipped(occurrenceId, NO_START_REASON);
      return false;
    }
    // 시작 담당도 이슈를 만들기 전에 판정한다 — 실행 시작(WorkflowRunService#start)과 같은 순수 함수·같은 구성원 표·같은 이슈 담당으로 본다.
    // 첫 노드 역할에 활성 구성원이 없거나 여럿인데 양식에 담당이 없으면 시작이 ASSIGNEE_REQUIRED 로 던지는데, 그 예외는 트랜잭션째(선점 포함)
    // 되돌려 SKIPPED 도 남지 않고 분이 지나면 회차가 까닭 없이 사라졌다. 다시 해도 같은 까닭으로 실패하므로 까닭과 함께 SKIPPED 로 커밋한다.
    Route route =
        WorkflowRouting.route(
            due.model(), match.get().to(), match.get().matched(), Map.of(), members);
    Resolution resolution =
        AssigneeResolution.forStart(due.model(), match.get(), route, assignees, members);
    if (resolution.violation() != null) {
      return skip(occurrenceId, def, START_ASSIGNEE_REASON + resolution.violation().message());
    }

    // 번호 — 프로젝트 단위 잠금 뒤 (상위, 제목 틀) 범위의 다음 번호.
    scheduleRepository.acquireNumberingLock(project.id());
    int seq = scheduleRepository.nextSeq(project.id(), template.title(), parentId);
    String title = ScheduledIssueTemplate.expandTitle(template.title(), seq, date);
    if (IssueService.systemTitleTooLong(title)) {
      // 게시 검사는 번호 6자리(SEQ_DIGITS_MARGIN)까지 여유를 두고 본다 — 그 너머로 번호가 커진 회차만 여기 닿는다.
      return skip(occurrenceId, def, "펼친 제목이 " + IssueTextLimits.TITLE_MAX + "자를 넘음: " + title);
    }

    // 이전 실행 겹침(WP-3364) — 건너뛸 까닭을 모두 지난 뒤, 새 이슈를 만들기 직전에 같은 트랜잭션에서 본다.
    ScheduleOverlap overlap = due.schedule().overlap();
    if (overlap == ScheduleOverlap.SKIP && skipForOpenRun(occurrenceId, project, due)) {
      return false;
    }
    if (overlap == ScheduleOverlap.REPLACE) {
      List<OpenScheduledRun> open = scheduleRepository.findOpenScheduledRuns(def.id());
      // 상위가 취소할 이슈면 취소된 상위 아래에 새 이슈가 생긴다 — 아무것도 취소하지 않고 건너뛴다.
      if (parentId != null && open.stream().anyMatch(r -> r.issueId() == parentId)) {
        return skip(occurrenceId, def, "상위 이슈 " + template.parentIssueKey() + " 가 취소할 이전 실행의 이슈임");
      }
      // 새로 담당이 될 사람 — 양식의 담당과, 첫 노드 역할에서 정해지는 담당(양식에 담당이 없어도 실행 시작이 구성원 행을 잠근다).
      Set<Long> incoming = new LinkedHashSet<>(assignees);
      incoming.addAll(resolution.assignees());
      cancelOpenRuns(project, open, def.id(), incoming);
    }

    IssueRow issue = issueService.createBySystem(project, title, type.id(), parentId, assigneeId);
    boolean started =
        runService
            .startBySchedule(
                issue.id(), def.id(), def.activeVersionId(), new LinkedHashSet<>(assignees))
            .isPresent();
    if (!started) {
      // 판정 뒤 정의가 꺼지거나 버전이 바뀌었다 — 선점·이슈를 모두 되돌린다. 폴러가 분 안에서 여러 번 돌므로 같은 분의 다음 틱이 새 버전으로 다시 본다.
      status.setRollbackOnly();
      return false;
    }
    scheduleRepository.markCreated(occurrenceId, issue.id(), parentId, seq);
    return true;
  }

  /**
   * overlap=skip — 이전 실행이 남아 있으면 남은 이슈 키를 적어 회차를 SKIPPED 로 남긴다(WP-3364). 정상 판정이라 info 로만 남긴다.
   *
   * @return 건너뛰었으면 참
   */
  private boolean skipForOpenRun(long occurrenceId, ProjectRow project, Due due) {
    List<OpenScheduledRun> open = scheduleRepository.findOpenScheduledRuns(due.def().id());
    if (open.isEmpty()) {
      return false;
    }
    String keys =
        open.stream()
            .map(r -> IssueKeys.format(project.key(), r.issueNumber()))
            .collect(Collectors.joining(", "));
    String reason = OVERLAP_REASON + "(" + keys + ")";
    log.info(
        "[workflow-schedule] 정의 {}({}) 회차 {} {}: {}",
        due.def().id(),
        due.def().name(),
        due.date(),
        due.minute(),
        reason);
    scheduleRepository.markSkipped(occurrenceId, reason);
    return true;
  }

  /**
   * overlap=replace — 남은 이전 실행의 이슈를 id 순으로 잠그고 취소한다(WP-3364). 잠금 순서는 다른 경로와 같은 「이슈 → 구성원 → 실행」이다 —
   * 이전 이슈를 모두 잠근 뒤, 새 이슈 담당의 구성원 행을 취소(AI 작업·실행 쓰기)보다 먼저 잠가 구성원 제거(구성원 → AI 작업)와 엇갈리지 않게 한다. 잠근 뒤 그
   * 실행이 아직 활성인지 다시 보고, 그사이 끝났거나 바뀌었으면(이슈 휴지통 이동 포함) 건드리지 않는다.
   *
   * @param found 잠그기 전에 읽은 남은 실행(이슈 id 순)
   * @param incoming 새 이슈·실행의 담당이 될 사용자(없으면 빈 집합)
   */
  private void cancelOpenRuns(
      ProjectRow project, List<OpenScheduledRun> found, long workflowId, Set<Long> incoming) {
    Set<Long> locked =
        found.stream()
            .map(OpenScheduledRun::issueId)
            .filter(id -> issueRepository.findActiveByIdForNoKeyUpdate(id).isPresent())
            .collect(Collectors.toSet());
    if (locked.isEmpty()) {
      return;
    }
    if (!incoming.isEmpty()) {
      memberRepository.lockMemberUserIds(project.id(), incoming);
    }
    // 잠금을 얻은 뒤의 문장은 앞선 커밋을 본다(READ COMMITTED) — 같은 조건으로 다시 읽어 그사이 끝난 실행을 뺀다.
    for (OpenScheduledRun open : scheduleRepository.findOpenScheduledRuns(workflowId)) {
      if (locked.contains(open.issueId())) {
        statusAdapter.cancelBySystem(
            project.id(), open.issueId(), OVERLAP_ACTOR_LABEL, Instant.now());
      }
    }
  }

  /**
   * 설정 문제(참조 없음·이슈 생성 규칙 위반·상위가 취소할 이전 실행의 이슈)로 이슈를 만들지 못하는 회차를 까닭과 함께 SKIPPED 로 남기고 경고를 남긴다. 선점 행이
   * 커밋되므로 같은 회차를 다시 시도하지 않는다 — 다시 해도 같은 까닭으로 실패한다.
   */
  private boolean skip(long occurrenceId, EnabledPublishedInTenant def, String reason) {
    log.warn("[workflow-schedule] 정의 {}({}) 회차 건너뜀: {}", def.id(), def.name(), reason);
    scheduleRepository.markSkipped(occurrenceId, reason);
    return false;
  }

  /** 프로젝트 유형 중 이름(저장 이름 또는 시스템 유형의 화면 이름)이 같은 것 — 대소문자·앞뒤 공백 무시. */
  private Optional<IssueTypeRow> findType(long projectId, String name) {
    if (name == null || name.isBlank()) {
      return Optional.empty();
    }
    String wanted = normalize(name);
    return typeRepository.findByProject(projectId).stream()
        .filter(
            t ->
                IssueTypeNames.namesOf(t.name()).stream()
                    .anyMatch(n -> normalize(n).equals(wanted)))
        .findFirst();
  }

  /**
   * 같은 프로젝트의 활성(휴지통 아님) 상위 이슈 — 다른 프로젝트 키거나 지워졌으면 빈 값. 공유 잠금으로 읽는다(WP-759 와 같은 이유): 상위 삭제가 진행 중이면 그
   * 커밋을 기다렸다가 지워진 것으로 보고, 잠금을 쥔 동안에는 삭제·상태 변경이 기다리므로 사전 판정과 createBySystem 사이에 상위가 바뀌지 않는다. 잠그지 않으면
   * 찾은 뒤 지워진 상위가 createBySystem 에서 예외가 돼 회차가 SKIPPED 없이 되돌아갔다.
   */
  private Optional<IssueRow> findParent(ProjectRow project, String key) {
    return IssueKeys.parse(key.trim())
        .filter(k -> k.projectKey().equals(project.key().toUpperCase(Locale.ROOT)))
        .flatMap(k -> issueRepository.findByProjectAndNumberForShare(project.id(), k.number()));
  }

  /**
   * 담당자 username 의 활성 구성원 id — 정확히 같은 것이 먼저, 없으면 대소문자 무시로 하나일 때만(정의 검증의 ProjectMembers.find 와 같은
   * 규칙).
   */
  private static Long findAssignee(List<ActiveMember> active, String username) {
    for (ActiveMember m : active) {
      if (username.equals(m.username())) return m.id();
    }
    List<ActiveMember> loose =
        active.stream().filter(m -> username.equalsIgnoreCase(m.username())).toList();
    return loose.size() == 1 ? loose.get(0).id() : null;
  }

  /** 이름 비교용 — 앞뒤 공백을 빼고 소문자로. */
  private static String normalize(String s) {
    return s.trim().toLowerCase(Locale.ROOT);
  }
}
