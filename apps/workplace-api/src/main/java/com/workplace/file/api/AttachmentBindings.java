package com.workplace.file.api;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import org.jooq.Condition;
import org.jooq.Field;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Component;

/**
 * 등록된 첨부 바인딩({@link AttachmentBindingConfig})을 묶어 SQL 조건·식으로 내주는 도우미 — 「보이는 첨부」 조건(WP-1399)과 강등 유예를
 * 반영한 만료 시각(WP-3460).
 *
 * <p>정션 목록은 설정 한곳에만 두고, 다른 모듈(드라이브)은 이 조건·식만 받아 자기 쿼리에 끼운다 — 정책({@link
 * AttachmentBindingLookup#visibleAttachment()})을 호출측이 다시 적지 않게 하려는 것이다.
 */
@Component
public class AttachmentBindings {

  /** {@link AttachmentBindingLookup#visibleAttachment()} 가 true 인 바인딩만 — 기동 때 한 번 고른다. */
  private final List<AttachmentBindingLookup> visible;

  /** 등록된 모든 바인딩 — 강등 유예는 「보이는 첨부」 여부와 따로 모은다. */
  private final List<AttachmentBindingLookup> all;

  public AttachmentBindings(List<AttachmentBindingLookup> lookups) {
    this.all = List.copyOf(lookups);
    this.visible = lookups.stream().filter(AttachmentBindingLookup::visibleAttachment).toList();
  }

  /**
   * {@code fileId} 열의 파일이 어느 「보이는 첨부」 정션에도 보이는 상태로 묶여 있지 않다는 조건(정션별 NOT EXISTS 의 AND). 노트 첨부·이슈 본문
   * 이미지는 강등 안 된(연결된) 행만 묶임으로 본다(WP-1392). 보이는 정션이 없으면 항상 참.
   */
  public Condition notVisiblyBound(Field<Long> fileId) {
    return DSL.and(visible.stream().map(l -> l.notVisiblyBound(fileId)).toList());
  }

  /**
   * {@code fileId} 열의 파일에 걸 만료 시각 — {@code GREATEST(now, 정션별 유예 끝…)}(WP-3460). PostgreSQL 의
   * GREATEST 는 NULL 을 무시하므로 강등 행이 없거나 유예가 지났으면 {@code now}, 여러 곳에서 강등됐으면 가장 늦게 끝나는 유예다.
   *
   * @param now 지금 시각(유예가 없을 때의 만료)
   */
  public Field<OffsetDateTime> expiryFrom(Field<Long> fileId, OffsetDateTime now) {
    List<Field<OffsetDateTime>> graceEnds =
        all.stream().map(l -> l.graceEnd(fileId)).flatMap(Optional::stream).toList();
    Field<OffsetDateTime> nowValue = DSL.val(now);
    if (graceEnds.isEmpty()) {
      return nowValue;
    }
    @SuppressWarnings("unchecked")
    Field<OffsetDateTime>[] rest = graceEnds.toArray(Field[]::new);
    return DSL.greatest(nowValue, rest);
  }
}
