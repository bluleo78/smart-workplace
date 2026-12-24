package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE_TEMPLATE;
import static com.workplace.jooq.Tables.ISSUE_TEMPLATE_LABEL;
import static com.workplace.jooq.Tables.LABEL;
import static com.workplace.jooq.Tables.USER;
import static org.jooq.impl.DSL.count;
import static org.jooq.impl.DSL.max;

import com.workplace.global.exception.UniqueViolations;
import com.workplace.global.util.NameOrder;
import com.workplace.issue.dto.IssueTemplateCreator;
import com.workplace.issue.dto.IssueTemplateRow;
import com.workplace.issue.exception.IssueTemplateDefaultConflictException;
import com.workplace.label.dto.LabelSummary;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.jooq.exception.IntegrityConstraintViolationException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Repository;

/** 이슈 템플릿(WP-2310) jOOQ 리포지토리 — 템플릿 행과 기본 라벨 연결을 다룬다. */
@Repository
@RequiredArgsConstructor
public class IssueTemplateRepository {

  private final DSLContext dsl;

  /** jOOQ 레코드를 템플릿 행 DTO 로 옮긴다(라벨은 따로 모아 읽는다). */
  private IssueTemplateRow map(Record r) {
    return new IssueTemplateRow(
        r.get(ISSUE_TEMPLATE.ID),
        r.get(ISSUE_TEMPLATE.PROJECT_ID),
        r.get(ISSUE_TEMPLATE.TYPE_ID),
        r.get(ISSUE_TEMPLATE.NAME),
        r.get(ISSUE_TEMPLATE.BODY),
        r.get(ISSUE_TEMPLATE.DEFAULT_PRIORITY),
        r.get(ISSUE_TEMPLATE.IS_DEFAULT),
        r.get(ISSUE_TEMPLATE.POSITION),
        r.get(ISSUE_TEMPLATE.CREATED_BY));
  }

  /** id 로 단건 조회. */
  public Optional<IssueTemplateRow> findById(Long id) {
    return dsl.selectFrom(ISSUE_TEMPLATE).where(ISSUE_TEMPLATE.ID.eq(id)).fetchOptional(this::map);
  }

  /** 프로젝트의 템플릿을 유형별 순서(position, id)로 — typeId 가 null 이 아니면 그 유형만. */
  public List<IssueTemplateRow> findByProject(Long projectId, Long typeId) {
    var cond = ISSUE_TEMPLATE.PROJECT_ID.eq(projectId);
    if (typeId != null) cond = cond.and(ISSUE_TEMPLATE.TYPE_ID.eq(typeId));
    return dsl.selectFrom(ISSUE_TEMPLATE)
        .where(cond)
        .orderBy(
            ISSUE_TEMPLATE.TYPE_ID.asc(), ISSUE_TEMPLATE.POSITION.asc(), ISSUE_TEMPLATE.ID.asc())
        .fetch(this::map);
  }

  /** 한 유형 안에서 대소문자 무시로 같은 이름이 있는가(고치는 자기 자신은 제외). */
  public boolean existsName(Long typeId, String name, Long excludeId) {
    var cond = ISSUE_TEMPLATE.TYPE_ID.eq(typeId).and(ISSUE_TEMPLATE.NAME.equalIgnoreCase(name));
    if (excludeId != null) cond = cond.and(ISSUE_TEMPLATE.ID.ne(excludeId));
    return dsl.fetchExists(dsl.selectFrom(ISSUE_TEMPLATE).where(cond));
  }

  /** 유형 안의 다음 순서(마지막 + 1). */
  public int nextPosition(Long typeId) {
    Integer max =
        dsl.select(max(ISSUE_TEMPLATE.POSITION))
            .from(ISSUE_TEMPLATE)
            .where(ISSUE_TEMPLATE.TYPE_ID.eq(typeId))
            .fetchOne(0, Integer.class);
    return max == null ? 0 : max + 1;
  }

  /** 이 유형의 템플릿 수. */
  public int countByType(Long typeId) {
    Integer c =
        dsl.select(count())
            .from(ISSUE_TEMPLATE)
            .where(ISSUE_TEMPLATE.TYPE_ID.eq(typeId))
            .fetchOne(0, Integer.class);
    return c == null ? 0 : c;
  }

  /** 프로젝트의 유형별 템플릿 수 — 유형 목록 응답에 싣는다(없는 유형은 맵에 없다). */
  public Map<Long, Integer> countsByProject(Long projectId) {
    Map<Long, Integer> out = new HashMap<>();
    dsl.select(ISSUE_TEMPLATE.TYPE_ID, count())
        .from(ISSUE_TEMPLATE)
        .where(ISSUE_TEMPLATE.PROJECT_ID.eq(projectId))
        .groupBy(ISSUE_TEMPLATE.TYPE_ID)
        .fetch()
        .forEach(r -> out.put(r.value1(), r.value2()));
    return out;
  }

  /** INSERT — (프로젝트, 유형, 이름) 유일 위반은 {@link DuplicateKeyException}. */
  public IssueTemplateRow insert(
      Long projectId,
      Long typeId,
      String name,
      String body,
      String defaultPriority,
      boolean isDefault,
      int position,
      Long createdBy) {
    try {
      return dsl.insertInto(ISSUE_TEMPLATE)
          .set(ISSUE_TEMPLATE.PROJECT_ID, projectId)
          .set(ISSUE_TEMPLATE.TYPE_ID, typeId)
          .set(ISSUE_TEMPLATE.NAME, name)
          .set(ISSUE_TEMPLATE.BODY, body)
          .set(ISSUE_TEMPLATE.DEFAULT_PRIORITY, defaultPriority)
          .set(ISSUE_TEMPLATE.IS_DEFAULT, isDefault)
          .set(ISSUE_TEMPLATE.POSITION, position)
          .set(ISSUE_TEMPLATE.CREATED_BY, createdBy)
          .returning()
          .fetchOptional()
          .map(this::map)
          .orElseThrow(() -> new IllegalStateException("INSERT RETURNING 결과 없음"));
    } catch (IntegrityConstraintViolationException e) {
      throw translate(e);
    }
  }

  /** 무결성 위반을 원인별로 옮긴다 — 기본 템플릿 유일 인덱스는 동시에 기본을 바꾼 경합이라 이름 중복과 다른 문구로 알린다. */
  private RuntimeException translate(IntegrityConstraintViolationException e) {
    if (e.getMessage() != null && e.getMessage().contains("uq_issue_template_default")) {
      return new IssueTemplateDefaultConflictException();
    }
    // 이름 유일 인덱스 위반만 이름 중복으로, 그 밖(FK·CHECK)은 그대로 돌려준다(WP-1393).
    return UniqueViolations.asDuplicateOr(
        e, "uq_issue_template_name", "issue template name duplicated");
  }

  /** 이름·본문·우선순위·기본 여부 갱신(updated_at = now()). */
  public void update(Long id, String name, String body, String defaultPriority, boolean isDefault) {
    try {
      dsl.update(ISSUE_TEMPLATE)
          .set(ISSUE_TEMPLATE.NAME, name)
          .set(ISSUE_TEMPLATE.BODY, body)
          .set(ISSUE_TEMPLATE.DEFAULT_PRIORITY, defaultPriority)
          .set(ISSUE_TEMPLATE.IS_DEFAULT, isDefault)
          .set(ISSUE_TEMPLATE.UPDATED_AT, OffsetDateTime.now())
          .where(ISSUE_TEMPLATE.ID.eq(id))
          .execute();
    } catch (IntegrityConstraintViolationException e) {
      throw translate(e);
    }
  }

  /** 한 유형의 기본 표시를 모두 내린다(새 기본을 정하기 전에 부른다 — except 는 남길 행). */
  public void clearDefault(Long typeId, Long exceptId) {
    var cond = ISSUE_TEMPLATE.TYPE_ID.eq(typeId).and(ISSUE_TEMPLATE.IS_DEFAULT.isTrue());
    if (exceptId != null) cond = cond.and(ISSUE_TEMPLATE.ID.ne(exceptId));
    dsl.update(ISSUE_TEMPLATE).set(ISSUE_TEMPLATE.IS_DEFAULT, false).where(cond).execute();
  }

  /** 순서 저장 — ids 의 앞에서부터 0,1,2… 한 번에 묶어 보낸다. */
  public void savePositions(List<Long> ids) {
    var updates = new ArrayList<org.jooq.Query>();
    for (int i = 0; i < ids.size(); i++) {
      updates.add(
          dsl.update(ISSUE_TEMPLATE)
              .set(ISSUE_TEMPLATE.POSITION, i)
              .where(ISSUE_TEMPLATE.ID.eq(ids.get(i))));
    }
    dsl.batch(updates).execute();
  }

  /** 삭제 — 기본 라벨 연결은 FK CASCADE 로 함께 사라진다. */
  public void delete(Long id) {
    dsl.deleteFrom(ISSUE_TEMPLATE).where(ISSUE_TEMPLATE.ID.eq(id)).execute();
  }

  /** 기본 라벨 통째 교체 — 지우고 한 문장으로 다시 넣는다. */
  public void replaceLabels(Long templateId, Collection<Long> labelIds) {
    dsl.deleteFrom(ISSUE_TEMPLATE_LABEL)
        .where(ISSUE_TEMPLATE_LABEL.TEMPLATE_ID.eq(templateId))
        .execute();
    if (labelIds.isEmpty()) return;
    var insert =
        dsl.insertInto(
            ISSUE_TEMPLATE_LABEL, ISSUE_TEMPLATE_LABEL.TEMPLATE_ID, ISSUE_TEMPLATE_LABEL.LABEL_ID);
    for (Long labelId : labelIds) insert = insert.values(templateId, labelId);
    insert.execute();
  }

  /** 기본 표시만 켠다(이름·본문은 건드리지 않는다) — 기본이던 템플릿을 지운 뒤 승계에 쓴다. */
  public void setDefault(Long id) {
    dsl.update(ISSUE_TEMPLATE)
        .set(ISSUE_TEMPLATE.IS_DEFAULT, true)
        .where(ISSUE_TEMPLATE.ID.eq(id))
        .execute();
  }

  /** 만든 사람 user.id 들의 표시 정보(username·name·kind) — 탈퇴·미존재 id 는 맵에 없다(WP-2355). */
  public Map<Long, IssueTemplateCreator> creatorsOf(Collection<Long> userIds) {
    Map<Long, IssueTemplateCreator> out = new HashMap<>();
    if (userIds.isEmpty()) return out;
    dsl.select(USER.ID, USER.USERNAME, USER.NAME, USER.KIND)
        .from(USER)
        .where(USER.ID.in(userIds))
        .fetch()
        .forEach(
            r -> out.put(r.value1(), new IssueTemplateCreator(r.value2(), r.value3(), r.value4())));
    return out;
  }

  /** 템플릿 id 들의 기본 라벨(이름 순) — 라벨 없는 템플릿은 맵에 없다. */
  public Map<Long, List<LabelSummary>> labelsOf(Collection<Long> templateIds) {
    Map<Long, List<LabelSummary>> out = new LinkedHashMap<>();
    if (templateIds.isEmpty()) return out;
    dsl.select(ISSUE_TEMPLATE_LABEL.TEMPLATE_ID, LABEL.ID, LABEL.NAME, LABEL.COLOR_TOKEN)
        .from(ISSUE_TEMPLATE_LABEL)
        .join(LABEL)
        .on(LABEL.ID.eq(ISSUE_TEMPLATE_LABEL.LABEL_ID))
        .where(ISSUE_TEMPLATE_LABEL.TEMPLATE_ID.in(templateIds))
        .orderBy(NameOrder.key(LABEL.NAME).asc(), LABEL.ID.asc())
        .fetch()
        .forEach(
            r ->
                out.computeIfAbsent(r.value1(), k -> new ArrayList<>())
                    .add(new LabelSummary(r.value2(), r.value3(), r.value4())));
    return out;
  }
}
