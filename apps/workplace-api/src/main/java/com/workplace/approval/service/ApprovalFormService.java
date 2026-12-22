package com.workplace.approval.service;

import com.workplace.approval.domain.ApprovalFormValidator;
import com.workplace.approval.dto.ApprovalForm;
import com.workplace.approval.dto.ApprovalFormRequest;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import com.workplace.approval.exception.ApprovalFormConflictException;
import com.workplace.approval.exception.ApprovalFormNotFoundException;
import com.workplace.approval.repository.ApprovalFormRepository;
import java.util.List;
import java.util.Set;
import java.util.function.Function;
import java.util.function.UnaryOperator;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 결재 양식 서비스(WP-3189) — 관리자의 만들기·고치기·전체 목록과, 구성원의 사용 중 양식 조회. 하위 기능(상신)은 {@link #getEnabled} 로 양식을
 * 복사해 간다. 입력 정리·검증은 {@link ApprovalFormValidator}, 사용자 실재 여부는 저장소가 본다.
 */
@Service
@RequiredArgsConstructor
public class ApprovalFormService {

  private final ApprovalFormRepository repository;

  /** 관리자 목록 — 사용 안 함 양식도 포함. */
  @Transactional(readOnly = true)
  public List<ApprovalForm> listAll() {
    return repository.findAll(false);
  }

  /** 관리자 단건 — 없으면 404. */
  @Transactional(readOnly = true)
  public ApprovalForm get(long id) {
    return repository.findById(id).orElseThrow(ApprovalFormNotFoundException::new);
  }

  /** 구성원 목록 — 사용 중인 양식만. */
  @Transactional(readOnly = true)
  public List<ApprovalForm> listEnabled() {
    return repository.findAll(true);
  }

  /** 구성원 단건 — 사용 안 함이면 없는 것과 같이 404. */
  @Transactional(readOnly = true)
  public ApprovalForm getEnabled(long id) {
    return repository
        .findById(id)
        .filter(ApprovalForm::enabled)
        .orElseThrow(ApprovalFormNotFoundException::new);
  }

  /** 양식 만들기 — 입력을 검증·정리하고 맨 뒤(또는 지정 순서)에 넣는다. */
  @Transactional
  public ApprovalForm create(long actorId, ApprovalFormRequest req) {
    Normalized n = normalize(req, null);
    boolean enabled = req.enabled() == null || req.enabled();
    return repository.insert(
        actorId,
        n.name(),
        n.description(),
        n.bodyTemplate(),
        n.fields(),
        n.line(),
        enabled,
        n.sortOrder());
  }

  /**
   * 양식 고치기 — version 이 필수이며 읽은 뒤 바뀌었으면 409(저장 안 함). 없는 id 는 404. 요청에서 빠진 항목(name 제외)은 모두 지금 값을 유지한다
   * — {name, version, enabled:false} 처럼 일부만 보내도 칸·결재선이 지워지지 않게.
   *
   * @throws ApprovalFormConflictException 낡은 version
   */
  @Transactional
  public ApprovalForm update(long actorId, long id, ApprovalFormRequest req) {
    if (req.version() == null) {
      throw new IllegalArgumentException("version 이 필요합니다");
    }
    // 없는 id 는 입력이 잘못되어도 404 가 먼저 나가도록 존재부터 확인한다.
    ApprovalForm current = get(id);
    Normalized n = normalize(req, current);
    boolean enabled = req.enabled() == null ? current.enabled() : req.enabled();
    int sortOrder = n.sortOrder() == null ? current.sortOrder() : n.sortOrder();
    return repository
        .update(
            actorId,
            id,
            req.version(),
            n.name(),
            n.description(),
            n.bodyTemplate(),
            n.fields(),
            n.line(),
            enabled,
            sortOrder)
        .orElseThrow(ApprovalFormConflictException::new);
  }

  /** 정리·검증을 마친 입력 — 만들기·고치기가 함께 쓴다. sortOrder 는 지정이 없으면 null. */
  private record Normalized(
      String name,
      String description,
      String bodyTemplate,
      List<FormField> fields,
      DefaultLine line,
      Integer sortOrder) {}

  /**
   * 요청을 정리·검증하고 기본 결재선의 사용자까지 확인한다(어기면 400). current 가 있으면(고치기) 요청에서 빠진 항목은 지금 값을 검증 없이 그대로 쓰고, 결재선
   * 사용자는 새로 넣은 사람만 확인한다 — 이미 들어 있던 사람이 정지·퇴사해도 양식을 끄거나 고칠 수 있게(무효 결재자는 상신 때 막는다).
   */
  private Normalized normalize(ApprovalFormRequest req, ApprovalForm current) {
    String name = ApprovalFormValidator.normalizeName(req.name());
    String description =
        sentOrKept(
            req.description(),
            current,
            ApprovalForm::description,
            ApprovalFormValidator::normalizeDescription);
    String bodyTemplate =
        sentOrKept(
            req.bodyTemplate(),
            current,
            ApprovalForm::bodyTemplate,
            ApprovalFormValidator::normalizeBody);
    List<FormField> fields =
        sentOrKept(
            req.fields(), current, ApprovalForm::fields, ApprovalFormValidator::normalizeFields);
    DefaultLine line =
        sentOrKept(
            req.defaultLine(),
            current,
            ApprovalForm::defaultLine,
            ApprovalFormValidator::normalizeLine);
    Set<Long> existing = current == null ? Set.of() : userIds(current.defaultLine());
    checkLineUsers(line, existing);
    Integer sortOrder = ApprovalFormValidator.normalizeSortOrder(req.sortOrder());
    return new Normalized(name, description, bodyTemplate, fields, line, sortOrder);
  }

  /** 「빠지면 유지」 규칙 한 곳 — 고치기(current 있음)에서 요청 값이 null 이면 지금 값을 검증 없이 쓰고, 그 밖(만들기·보낸 값)은 검증·정리한다. */
  private static <T> T sentOrKept(
      T sent, ApprovalForm current, Function<ApprovalForm, T> kept, UnaryOperator<T> normalize) {
    return current != null && sent == null ? kept.apply(current) : normalize.apply(sent);
  }

  /** 결재선 고정 단계의 사용자 id 집합. */
  private static Set<Long> userIds(DefaultLine line) {
    return line.steps().stream().map(DefaultLine.Step::userId).collect(Collectors.toSet());
  }

  /**
   * 기본 결재선에 새로 넣은 사용자가 모두 이 워크스페이스의 활성 사람인지 — AI·정지·타 워크스페이스·없는 id 는 400. existing(고치기 전 결재선에 이미 있던
   * 사람)은 다시 검사하지 않는다.
   */
  private void checkLineUsers(DefaultLine line, Set<Long> existing) {
    List<Long> ids =
        line.steps().stream()
            .map(DefaultLine.Step::userId)
            .filter(id -> !existing.contains(id))
            .toList();
    Set<Long> ok = repository.findAssignableUserIds(ids);
    for (Long id : ids) {
      if (!ok.contains(id)) {
        throw new IllegalArgumentException("결재선에 넣을 수 없는 사용자입니다: " + id);
      }
    }
  }
}
