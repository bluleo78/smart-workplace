package com.workplace.approval.service;

import static com.workplace.approval.repository.ApprovalDocumentRepository.instantOrNull;
import static com.workplace.approval.service.ApprovalSettingService.SEOUL;

import com.workplace.approval.domain.ApprovalActionRules;
import com.workplace.approval.domain.ApprovalFieldValues;
import com.workplace.approval.domain.DocumentStatus;
import com.workplace.approval.domain.DraftDepartment;
import com.workplace.approval.domain.FieldType;
import com.workplace.approval.domain.HistoryAction;
import com.workplace.approval.domain.StepKind;
import com.workplace.approval.domain.StepState;
import com.workplace.approval.dto.ApprovalDocument;
import com.workplace.approval.dto.ApprovalDocument.FormSnapshot;
import com.workplace.approval.dto.ApprovalDocumentRequest;
import com.workplace.approval.dto.ApprovalForm;
import com.workplace.approval.dto.DefaultLineSuggestion;
import com.workplace.approval.dto.FormField;
import com.workplace.approval.dto.LineStepInput;
import com.workplace.approval.exception.ApprovalForbiddenException;
import com.workplace.approval.exception.ApprovalFormNotFoundException;
import com.workplace.approval.exception.ApprovalStateException;
import com.workplace.approval.outbound.ApprovalChangeNotifier;
import com.workplace.approval.repository.ApprovalAttachmentRepository;
import com.workplace.approval.repository.ApprovalDocumentRepository;
import com.workplace.approval.repository.ApprovalDocumentRepository.DocumentRow;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.approval.repository.ApprovalOrgRepository;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * 결재 문서 서비스(WP-3190) — 임시 저장 만들기·고치기·삭제·상신과 단건 조회. 쓰기 순서는 존재·열람(404) → 역할(403) → 상태(409) → version
 * 잠금(409) → 쓰기다. 상신 뒤 처리(승인·반려·회수·재기안)는 {@link ApprovalActionService} 가 맡는다.
 */
@Service
@RequiredArgsConstructor
public class ApprovalDocumentService {

  static final int MAX_TITLE = 200;
  static final int MAX_BODY = 100_000;
  static final int MAX_STEPS = 20;

  private final ApprovalDocumentRepository repository;
  private final ApprovalFormService formService;
  private final ApprovalFormRepository formRepository;
  private final ApprovalOrgRepository orgRepository;
  private final ObjectMapper objectMapper;
  private final ApprovalSettingService settingService;
  private final ApprovalAttachmentService attachmentService;
  private final ApprovalAttachmentRepository attachmentRepository;
  private final ApprovalNotifier notifier;
  private final ApprovalChangeNotifier changeNotifier;

  /** 임시 저장 만들기 — 내용을 느슨히(모양만) 검증해 DRAFT 로 저장하고 상세를 돌려준다. */
  @Transactional
  public ApprovalDocument createDraft(long userId, ApprovalDocumentRequest req) {
    if (req.formId() == null) {
      throw new IllegalArgumentException("양식을 선택해 주세요");
    }
    ApprovalForm form = enabledForm(req.formId());
    String title = title(req.title());
    String body = body(req.body());
    Map<String, Object> values = values(form.fields(), req.fieldValues());
    List<LineStepInput> line = line(req.line() == null ? List.of() : req.line());
    Long deptId = departmentFor(userId, req.draftDeptId(), true);
    long id =
        repository.insertDraft(
            userId, form.id(), title, body, values, Boolean.TRUE.equals(req.urgent()), deptId);
    repository.replaceLine(id, line);
    attachmentService.sync(id, userId, req.attachmentFileIds());
    return getDetail(userId, id);
  }

  /**
   * 임시 저장 고치기 — 기안자·DRAFT 만. 요청에서 빠진(null) 항목은 지금 값을 유지한다. 다만 양식을 바꾸면 칸 값은 새 양식 기준으로 다시 시작한다
   * (fieldValues 를 함께 보내지 않으면 빈 값) — 옛 양식의 값이 새 칸 종류와 맞는다고 볼 수 없어서다. 양식이 그대로면(빠졌거나 같은 id) 관리자가 그
   * 양식을 꺼도 고칠 수 있다 — 꺼진 양식의 임시 저장도 내용을 고치거나 다른 양식으로 옮길 수 있어야 해서다(상신은 막는다).
   */
  @Transactional
  public ApprovalDocument updateDraft(long userId, long id, ApprovalDocumentRequest req) {
    DocumentRow row = loadForDraftWrite(userId, id, req.version());
    boolean sameForm = req.formId() == null || req.formId() == row.formId();
    ApprovalForm form = sameForm ? null : enabledForm(req.formId());
    long formId = form == null ? row.formId() : form.id();
    List<FormField> fields = form == null ? currentForm(row.formId()).fields() : form.fields();
    String title = req.title() == null ? row.title() : title(req.title());
    String body = req.body() == null ? row.body() : body(req.body());
    Map<String, Object> values =
        req.fieldValues() == null && formId == row.formId()
            ? row.fieldValues()
            : values(fields, req.fieldValues());
    List<LineStepInput> line = req.line() == null ? null : line(req.line());
    Long deptId =
        req.draftDeptId() == null
            ? row.draftDeptId()
            : departmentFor(userId, req.draftDeptId(), false);
    repository.lockVersion(id, req.version());
    repository.updateDraft(
        id,
        formId,
        title,
        body,
        values,
        req.urgent() == null ? row.urgent() : req.urgent(),
        deptId);
    if (line != null) {
      repository.replaceLine(id, line);
    }
    attachmentService.sync(id, userId, req.attachmentFileIds());
    return getDetail(userId, id);
  }

  /**
   * 상신 — 요청에 내용(제목·칸·결재선 등)이 오면 먼저 고친 뒤, 상신 검증(필수 칸·결재자 1명 이상·기안자 본인·중복 금지)을 통과하면 양식을 복사하고 문서 번호를
   * 붙여 IN_PROGRESS 로 바꾸고 첫 결재·합의 단계를 차례(CURRENT)로 만든다. 요청에서 빠진(null) 항목은 임시 저장된 값을 쓴다 — 다만 칸 값은 양식이
   * 그대로일 때만이다(고치기와 같은 규칙 — 옛 양식의 값을 새 양식 칸으로 검사·고정하지 않는다).
   */
  @Transactional
  public ApprovalDocument submit(long userId, long id, ApprovalDocumentRequest req) {
    DocumentRow row = loadForDraftWrite(userId, id, req.version());
    ApprovalForm form = enabledForm(req.formId() == null ? row.formId() : req.formId());
    String title = req.title() == null ? row.title() : title(req.title());
    if (title.isBlank()) {
      throw new IllegalArgumentException("제목을 입력해 주세요");
    }
    String body = req.body() == null ? row.body() : body(req.body());
    // 상신은 필수 칸까지 본다(strict) — 값이 안 왔으면 양식이 그대로일 때만 임시 저장된 값, 양식을 바꿨으면 빈 값에서 본다.
    boolean sameForm = form.id() == row.formId();
    Map<String, Object> raw =
        req.fieldValues() != null ? req.fieldValues() : sameForm ? row.fieldValues() : Map.of();
    Map<String, Object> values = values(form.fields(), raw, true);
    List<LineStepInput> line =
        line(req.line() != null ? req.line() : repository.findLineInputs(id));
    checkLineForSubmit(userId, line);
    // 저장된 기안 부서는 그 뒤 부서를 떠났을 수 있어, 상신 때 내 직접 부서인지 다시 본다 — 아니면 첫 소속(없으면 NULL).
    List<Long> mine = myDepartmentIds(userId);
    Long stored = mine.contains(row.draftDeptId()) ? row.draftDeptId() : null;
    Long deptId =
        DraftDepartment.resolve(mine, req.draftDeptId() != null ? req.draftDeptId() : stored, true);

    repository.lockVersion(id, req.version());
    repository.updateDraft(
        id,
        form.id(),
        title,
        body,
        values,
        req.urgent() == null ? row.urgent() : req.urgent(),
        deptId);
    repository.replaceLine(id, line);
    attachmentService.sync(id, userId, req.attachmentFileIds());

    // 지금 양식을 복사해 이후 양식을 고쳐도 문서는 그대로 두고, 번호는 같은 트랜잭션에서 내준다.
    String snapshot =
        objectMapper.writeValueAsString(
            new FormSnapshot(
                form.id(), form.version(), form.name(), form.builtInCode(), form.fields()));
    String docNumber = settingService.nextDocNumber(OffsetDateTime.now(SEOUL).getYear());
    int first = firstActiveSeq(line);
    repository.markSubmitted(id, docNumber, snapshot, first);
    repository.setStepState(id, first, StepState.CURRENT);
    repository.insertHistory(id, userId, HistoryAction.SUBMIT, null, null);
    // 알림(WP-3196) — 첫 차례 사람과 참조 단계 사람 전원. 참조는 상신 때 한 번뿐이다.
    notifier.turnStarted(id, userId, userId, line.get(first).userId(), first);
    notifier.references(
        id,
        userId,
        line.stream()
            .filter(s -> s.kind() == StepKind.REFERENCE)
            .map(LineStepInput::userId)
            .toList());
    // 열린 결재함·위젯 갱신 신호(WP-3633). 임시 저장·재기안은 본인만 보는 것이라 내지 않는다.
    changeNotifier.documentChanged(id, userId);
    return getDetail(userId, id);
  }

  /** 상신 때만 보는 결재선 규칙 — 결재자 1명 이상, 기안자 본인·같은 사람 두 번 금지. */
  private static void checkLineForSubmit(long drafterId, List<LineStepInput> line) {
    if (line.stream().noneMatch(s -> s.kind() == StepKind.APPROVAL)) {
      throw new IllegalArgumentException("결재자를 지정해 주세요");
    }
    Set<Long> seen = new HashSet<>();
    for (LineStepInput s : line) {
      if (s.userId() == drafterId) {
        throw new IllegalArgumentException("기안자 본인은 결재선에 넣을 수 없습니다");
      }
      if (!seen.add(s.userId())) {
        throw new IllegalArgumentException("같은 사람을 결재선에 두 번 넣을 수 없습니다");
      }
    }
  }

  /** 처음 차례가 될 단계 — 참조가 아닌 첫 단계(결재자가 1명 이상이라 항상 있다). */
  private static int firstActiveSeq(List<LineStepInput> line) {
    for (int i = 0; i < line.size(); i++) {
      if (line.get(i).kind() != StepKind.REFERENCE) {
        return i;
      }
    }
    throw new IllegalStateException("차례가 될 단계가 없습니다");
  }

  /** 임시 저장 삭제 — 기안자·DRAFT 만, version 필수. */
  @Transactional
  public void deleteDraft(long userId, long id, Integer version) {
    loadForDraftWrite(userId, id, version);
    repository.lockVersion(id, version);
    attachmentService.expireAll(id);
    repository.delete(id);
  }

  /**
   * 단건 상세 — 못 보는 문서(남의 임시 저장·다른 회사 포함)는 404. DRAFT 면 칸 정의·양식 이름은 지금 양식, 상신 뒤에는 상신 때 복사한 양식을 쓴다.
   * myActions 는 처리 규칙({@link ApprovalActionRules})으로, currentApproverUnavailable 은 차례인 사람의 활성 여부로
   * 채운다.
   */
  @Transactional(readOnly = true)
  public ApprovalDocument getDetail(long userId, long id) {
    DocumentRow row = repository.requireVisible(id, userId);
    long formId;
    String formName;
    List<FormField> fields;
    boolean formEnabled = true;
    if (row.status() == DocumentStatus.DRAFT || row.formSnapshotJson() == null) {
      ApprovalForm form = currentForm(row.formId());
      formId = form.id();
      formName = form.name();
      fields = form.fields();
      formEnabled = form.enabled();
    } else {
      FormSnapshot snap = objectMapper.readValue(row.formSnapshotJson(), FormSnapshot.class);
      formId = snap.formId();
      formName = snap.name();
      fields = snap.fields();
    }
    var line = repository.findLine(id);
    var history = repository.findHistory(id);
    Map<Long, String> names = repository.userNames(Set.of(row.drafterId()));
    String deptName =
        row.draftDeptId() == null
            ? null
            : repository.departmentName(row.draftDeptId()).orElse(null);
    return new ApprovalDocument(
        row.id(),
        row.docNumber(),
        row.status(),
        formId,
        formName,
        fields,
        row.title(),
        row.body(),
        row.fieldValues(),
        row.urgent(),
        row.drafterId(),
        names.get(row.drafterId()),
        row.draftDeptId(),
        deptName,
        row.sourceDocumentId(),
        line,
        history,
        attachmentRepository.attachments(id),
        row.version(),
        instantOrNull(row.submittedAt()),
        instantOrNull(row.completedAt()),
        row.updatedAt().toInstant(),
        ApprovalActionRules.myActions(
            userId,
            row.drafterId(),
            row.status(),
            row.currentSeq(),
            line,
            formEnabled,
            // 재기안이 있는지는 규칙이 REDRAFT 를 줄 수 있을 때(기안자·반려/회수)만 묻는다 — 결재자·참조자가 열 때 헛 조회가 없다.
            () -> repository.hasRedraft(row.id())),
        currentApproverUnavailable(row, line));
  }

  /**
   * 차례인 사람이 더는 결재할 수 없는 상태(정지·비활성·AI)인가 — 진행 중 문서에서만 본다. 정지된 사람은 로그인 자체가 안 돼 처리를 시도할 수 없으니,
   * 기안자·관리자가 알 수 있게 상세에 표시만 한다(처리를 막지는 않는다).
   */
  private boolean currentApproverUnavailable(
      DocumentRow row, List<ApprovalDocument.LineStep> line) {
    if (row.status() != DocumentStatus.IN_PROGRESS) {
      return false;
    }
    var turn = ApprovalActionRules.turnStep(row.currentSeq(), line);
    return turn != null
        && !formRepository.findAssignableUserIds(Set.of(turn.userId())).contains(turn.userId());
  }

  /** 임시 저장 쓰기 앞단 — version 필수(400)·존재·열람(404)·기안자(403)·DRAFT(409 상태) 를 이 순서로 본다. */
  private DocumentRow loadForDraftWrite(long userId, long id, Integer version) {
    DocumentRow row = repository.requireVisible(id, userId);
    if (version == null) {
      throw new IllegalArgumentException("version 이 필요합니다");
    }
    if (row.drafterId() != userId) {
      throw new ApprovalForbiddenException();
    }
    if (row.status() != DocumentStatus.DRAFT) {
      throw new ApprovalStateException();
    }
    return row;
  }

  /** 사용 중인 양식 — 없거나 끈 양식은 400 「사용하지 않는 양식입니다」. */
  private ApprovalForm enabledForm(long formId) {
    try {
      ApprovalForm form = formService.get(formId);
      if (form.enabled()) {
        return form;
      }
    } catch (ApprovalFormNotFoundException ignored) {
      // 없는 양식도 같은 400
    }
    throw new IllegalArgumentException("사용하지 않는 양식입니다");
  }

  private ApprovalForm currentForm(long formId) {
    return formService.get(formId);
  }

  /** 제목 — 임시 저장은 빈 값 허용, 200자 이하. */
  private static String title(String raw) {
    String t = raw == null ? "" : raw.strip();
    if (t.codePointCount(0, t.length()) > MAX_TITLE) {
      throw new IllegalArgumentException("제목은 200자 이내로 입력해 주세요");
    }
    return t;
  }

  /** 본문 — 100,000자 이하. */
  private static String body(String raw) {
    String b = raw == null ? "" : raw;
    if (b.codePointCount(0, b.length()) > MAX_BODY) {
      throw new IllegalArgumentException("본문은 100000자 이내로 입력해 주세요");
    }
    return b;
  }

  /** 칸 값을 느슨히(모양만) 정리하고, USER 칸의 사람이 이 회사의 활성 사람인지 확인한다. */
  private Map<String, Object> values(List<FormField> fields, Map<String, Object> raw) {
    return values(fields, raw, false);
  }

  /** 칸 값 정리 — strict(상신)면 필수 칸도 본다. */
  private Map<String, Object> values(
      List<FormField> fields, Map<String, Object> raw, boolean strict) {
    Map<String, Object> out = ApprovalFieldValues.normalize(fields, raw, strict);
    List<Long> userIds = new ArrayList<>();
    for (FormField f : fields) {
      if (f.type() == FieldType.USER && out.get(f.key()) instanceof Long id) {
        userIds.add(id);
      }
    }
    Set<Long> ok = formRepository.findAssignableUserIds(userIds);
    for (Long id : userIds) {
      if (!ok.contains(id)) {
        throw new IllegalArgumentException("선택할 수 없는 사용자입니다: " + id);
      }
    }
    return out;
  }

  /** 결재선 모양 — 단계 20개 이하, 종류·담당자 필수, 담당자는 이 회사의 활성 사람. 기안자·중복 금지는 상신 때 본다. */
  private List<LineStepInput> line(List<LineStepInput> raw) {
    if (raw.size() > MAX_STEPS) {
      throw new IllegalArgumentException("결재선은 20단계까지 만들 수 있습니다");
    }
    for (LineStepInput s : raw) {
      if (s == null || s.kind() == null || s.userId() == null) {
        throw new IllegalArgumentException("결재선 단계의 종류와 담당자가 필요합니다");
      }
    }
    Set<Long> ok =
        formRepository.findAssignableUserIds(raw.stream().map(LineStepInput::userId).toList());
    for (LineStepInput s : raw) {
      if (!ok.contains(s.userId())) {
        throw new IllegalArgumentException("결재선에 넣을 수 없는 사용자입니다: " + s.userId());
      }
    }
    return raw;
  }

  /** 기안 부서 — 판정은 {@link DraftDepartment}. */
  private Long departmentFor(long userId, Long requested, boolean defaultToFirst) {
    return DraftDepartment.resolve(myDepartmentIds(userId), requested, defaultToFirst);
  }

  /** 내가 직접 속한 조직도 부서 id — 조직도 순서. */
  private List<Long> myDepartmentIds(long userId) {
    return orgRepository.directDepartments(userId).stream()
        .map(DefaultLineSuggestion.Department::id)
        .toList();
  }
}
