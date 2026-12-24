package com.workplace.file.api;

import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.Optional;
import java.util.Set;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.TableField;
import org.jooq.impl.DSL;

/**
 * 정션 표 하나의 file_id 열로 묶임을 확인하는 {@link AttachmentBindingLookup} 공용 구현(WP-421).
 *
 * <p>이슈·이슈 채팅·메시지·홈·노트·이슈 본문 이미지의 첨부 정션은 "그 표에 file_id 행이 있으면 묶인 것" 이라는 같은 규칙이라, 어느 표의 어느 열을 볼지만 받아
 * 한 구현으로 처리한다. 빈 등록은 {@link AttachmentBindingConfig} 가 정션마다 한다. 클레임 판정({@link #boundAmong})은 정션에 행이
 * 있는지만 보므로 강등·정리 대기 같은 행 상태와 무관하게 묶인 것으로 본다.
 *
 * <p>「보이는 첨부」 판정({@link #notVisiblyBound})만은 정션마다 행 조건을 더 받을 수 있다 — 노트 첨부·본문 이미지는 강등된 행이 남은 채 만료되는
 * 것이 정상이라, 행 존재만으로는 「아직 그 자리에 보인다」고 할 수 없다(WP-1392). 그런 정션은 강등 시각과 유예를 함께 받아 유예가 끝나는 시각({@link
 * #graceEnd})도 낸다(WP-3460).
 */
public final class JunctionBindingLookup implements AttachmentBindingLookup {

  private final DSLContext dsl;

  /** 정션 표의 file_id 열 — 표는 열에서 얻는다. */
  private final TableField<?, Long> fileIdField;

  /**
   * 정션 행이 「보이는 첨부」인 조건(WP-1399·WP-1392). null 이면 보이는 첨부 정션이 아니다({@link #visibleAttachment()}
   * false). 행이면 모두 보이는 정션은 {@link DSL#noCondition()}.
   */
  private final Condition visibleRow;

  /** 강등 시각 열(WP-3460). null 이면 강등 유예가 없는 정션이다. */
  private final TableField<?, OffsetDateTime> demotedAtField;

  /** 강등 뒤 파일을 남기는 유예 시간 — {@link #demotedAtField} 가 있을 때만 쓴다. */
  private final int graceHours;

  /** 보이는 첨부가 아닌 정션(메일 임시저장 등). */
  public JunctionBindingLookup(DSLContext dsl, TableField<?, Long> fileIdField) {
    this(dsl, fileIdField, null, null, 0);
  }

  private JunctionBindingLookup(
      DSLContext dsl,
      TableField<?, Long> fileIdField,
      Condition visibleRow,
      TableField<?, OffsetDateTime> demotedAtField,
      int graceHours) {
    this.dsl = dsl;
    this.fileIdField = fileIdField;
    this.visibleRow = visibleRow;
    this.demotedAtField = demotedAtField;
    this.graceHours = graceHours;
  }

  /**
   * 행이 있으면 곧 보이는 첨부인 정션(이슈·이슈 채팅·메시지·홈) — {@link
   * AttachmentBindingLookup#visibleAttachment()}(WP-1399).
   */
  public static JunctionBindingLookup visible(DSLContext dsl, TableField<?, Long> fileIdField) {
    return new JunctionBindingLookup(dsl, fileIdField, DSL.noCondition(), null, 0);
  }

  /**
   * 행 가운데 {@code visibleRow} 를 만족하는 것만 보이는 첨부인 정션(WP-1392) — 게시글 본문 그림(글에 묶인 행). 조건은 정션 표의 열로만
   * 적는다(상관 서브쿼리 안에서 그 표 행을 거른다).
   */
  public static JunctionBindingLookup visible(
      DSLContext dsl, TableField<?, Long> fileIdField, Condition visibleRow) {
    return new JunctionBindingLookup(dsl, fileIdField, visibleRow, null, 0);
  }

  /**
   * 참조가 빠지면 행을 강등하고 유예 뒤에 회수하는 정션(WP-3460) — 노트 첨부·이슈 본문 이미지. {@code boundRow} 를 만족하고 강등 안 된 행만 보이는
   * 첨부이고, {@code demotedAtField} + {@code graceHours} 가 {@link #graceEnd} 가 된다.
   *
   * @param boundRow 강등 여부 말고 더 볼 행 조건(없으면 {@link DSL#noCondition()})
   */
  public static JunctionBindingLookup demotable(
      DSLContext dsl,
      TableField<?, Long> fileIdField,
      Condition boundRow,
      TableField<?, OffsetDateTime> demotedAtField,
      int graceHours) {
    return new JunctionBindingLookup(
        dsl, fileIdField, boundRow.and(demotedAtField.isNull()), demotedAtField, graceHours);
  }

  /** 바인딩 키 = 정션 표 이름. */
  @Override
  public String bindingKey() {
    return fileIdField.getTable().getName();
  }

  @Override
  public boolean visibleAttachment() {
    return visibleRow != null;
  }

  /**
   * {@code NOT EXISTS (SELECT 1 FROM <정션> WHERE <정션>.file_id = fileId AND <보이는 행 조건>)}. 보이는 첨부 정션이
   * 아니면 조건 없음.
   */
  @Override
  public Condition notVisiblyBound(Field<Long> fileId) {
    if (visibleRow == null) {
      return DSL.noCondition();
    }
    return DSL.notExists(
        DSL.selectOne().from(fileIdField.getTable()).where(fileIdField.eq(fileId)).and(visibleRow));
  }

  /**
   * {@code (SELECT max(demoted_at) + 유예 FROM <정션> WHERE <정션>.file_id = fileId)}. 강등된 행이 없으면 SQL
   * NULL, 강등 유예가 없는 정션이면 빈 값.
   */
  @Override
  public Optional<Field<OffsetDateTime>> graceEnd(Field<Long> fileId) {
    if (demotedAtField == null) {
      return Optional.empty();
    }
    Field<OffsetDateTime> end =
        DSL.field(
            "{0} + {1} * interval '1 hour'",
            demotedAtField.getDataType(), DSL.max(demotedAtField), DSL.val(graceHours));
    return Optional.of(
        DSL.field(DSL.select(end).from(fileIdField.getTable()).where(fileIdField.eq(fileId))));
  }

  /** 주어진 파일 중 정션에 행이 있는 id(행 상태 무관). 빈 입력은 쿼리 없이 빈 집합. */
  @Override
  public Set<Long> boundAmong(Collection<Long> fileIds) {
    if (fileIds.isEmpty()) {
      return Set.of();
    }
    return dsl.select(fileIdField)
        .from(fileIdField.getTable())
        .where(fileIdField.in(fileIds))
        .fetchSet(fileIdField);
  }
}
