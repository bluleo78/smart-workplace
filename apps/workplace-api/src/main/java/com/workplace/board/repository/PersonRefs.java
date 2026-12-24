package com.workplace.board.repository;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;

import com.workplace.board.dto.PersonRef;
import com.workplace.global.org.Departments;
import com.workplace.global.util.NameOrder;
import com.workplace.user.service.AvatarService;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.SequencedMap;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** 게시판 응답의 사람 표시를 한 번에 읽는다 — 관리자·지정 사람·글쓴이가 여럿이어도 조회는 하나다. */
@Repository
@RequiredArgsConstructor
public class PersonRefs {

  /** 직접 속한 조직도 부서 중 이름순 첫 번째(지금 워크스페이스의 그룹만 RLS 로 보인다). */
  private static final Field<String> DEPARTMENT =
      DSL.field(
              DSL.select(USER_GROUP.NAME)
                  .from(USER_GROUP)
                  .where(Departments.directDepartmentOf(USER_GROUP, USER.ID))
                  .orderBy(NameOrder.key(USER_GROUP.NAME).asc(), USER_GROUP.ID.asc())
                  .limit(1))
          .as("department");

  private final DSLContext dsl;

  /**
   * id → 사람 표시, 순회 차례는 이름순(같으면 id 순, WP-3449). null id 는 건너뛰고 없는 사용자는 결과에 없다 — 꺼낼 때는 {@link #of} 를
   * 쓴다.
   */
  public SequencedMap<Long, PersonRef> byIds(Collection<Long> userIds) {
    Set<Long> ids = userIds.stream().filter(Objects::nonNull).collect(Collectors.toSet());
    if (ids.isEmpty()) {
      return new LinkedHashMap<>();
    }
    return dsl
        .select(USER.ID, USER.NAME, USER.KIND, DEPARTMENT, USER.AVATAR_HASH)
        .from(USER)
        .where(USER.ID.in(ids))
        .orderBy(NameOrder.key(USER.NAME).asc(), USER.ID.asc())
        .fetch(
            r ->
                new PersonRef(
                    r.get(USER.ID),
                    r.get(USER.NAME),
                    r.get(USER.KIND),
                    r.get(DEPARTMENT),
                    AvatarService.urlOf(r.get(USER.ID), r.get(USER.AVATAR_HASH))))
        .stream()
        .collect(Collectors.toMap(PersonRef::userId, p -> p, (a, b) -> a, LinkedHashMap::new));
  }

  /** {@link #byIds} 결과에서 꺼낸다 — 지워진 사용자(id 없음·결과에 없음)는 「알 수 없음」. */
  public static PersonRef of(Map<Long, PersonRef> refs, Long userId) {
    PersonRef ref = userId == null ? null : refs.get(userId);
    return ref == null ? PersonRef.unknown() : ref;
  }
}
