package com.workplace.contacts.repository;

import static com.workplace.jooq.Tables.CONTACT_ENTRY;
import static com.workplace.jooq.Tables.CONTACT_FAVORITE;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;

import com.workplace.contacts.dto.ContactFacets;
import com.workplace.contacts.dto.ContactFacets.OrganizationCount;
import com.workplace.contacts.dto.ContactSummary;
import com.workplace.contacts.dto.ExternalContactDetail;
import com.workplace.contacts.dto.ExternalContactRequest;
import com.workplace.contacts.dto.MemberDetail;
import com.workplace.global.util.LikePatternUtils;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Optional;
import java.util.function.Function;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.OrderField;
import org.jooq.Record2;
import org.jooq.SelectConditionStep;
import org.jooq.Table;
import org.jooq.impl.DSL;
import org.jooq.impl.SQLDataType;
import org.springframework.stereotype.Repository;

/**
 * 통합 연락처 조회. user(멤버, kind=HUMAN)와 contact_entry(외부)를 UNION ALL 파생테이블로 머지하고 (name, type, id)
 * 키셋(name 은 대소문자를 무시한 코드 순, 소속순은 소속 키를 앞에 붙인다)으로 정렬·페이지네이션한다. 외부 PERSONAL 은 owner 만.
 */
@Repository
@RequiredArgsConstructor
public class ContactRepository {
  private final DSLContext dsl;

  /** 이름순·소속 하나·이름/이메일 검색만 쓰는 호출용. */
  public List<ContactSummary> findPage(
      long tenantId,
      long callerId,
      String search,
      String type,
      boolean favorite,
      String organization,
      String title,
      ContactCursorCodec.Decoded cursor,
      int limit) {
    List<String> organizations =
        organization == null || organization.isBlank() ? List.of() : List.of(organization);
    return findPage(
        tenantId,
        callerId,
        search,
        type,
        favorite,
        organizations,
        title,
        false,
        false,
        cursor,
        limit);
  }

  /**
   * 통합 목록 1페이지. favorite=true 면 호출자가 즐겨찾기한 항목만. isFavorite 플래그는 callerId 기준 EXISTS 로 계산. limit 개 초과
   * 여부 판단은 service 가 limit+1 로 호출.
   *
   * @param tenantId active 테넌트 — 멤버 브랜치 스코프 기준(#832). user 는 전역 테이블이라 RLS 가 없다
   * @param callerId 호출자(외부 PERSONAL 격리 기준, isFavorite 계산 기준)
   * @param search null/blank 면 전체. name/email ILIKE
   * @param type ALL | MEMBER | EXTERNAL
   * @param favorite true 면 즐겨찾기 항목만
   * @param organizations 비어 있으면 무시. 외부 소속 정확 일치(여럿이면 OR)
   * @param title null/blank 면 무시. 직책 정확 일치
   * @param sortByOrganization true 면 소속순(소속 없음 여부, 접두어를 뗀 소속, 소속 원문, 이름, id). 호출자가 type 을 EXTERNAL
   *     로 줘야 한다
   * @param matchProfile true 면 search 가 외부 연락처의 소속·직책에도 맞는다
   * @param cursor 디코드된 커서(없으면 null). 이 값 다음(엄격히 큰) 행부터. 정렬 방식과 같은 형식이어야 한다
   * @param limit 가져올 행 수
   */
  public List<ContactSummary> findPage(
      long tenantId,
      long callerId,
      String search,
      String type,
      boolean favorite,
      List<String> organizations,
      String title,
      boolean sortByOrganization,
      boolean matchProfile,
      ContactCursorCodec.Decoded cursor,
      int limit) {
    // 멤버 브랜치 — 현재 테넌트의 ACTIVE 멤버십을 가진 활성 HUMAN 만(#832).
    // user 는 tenant_id/RLS 가 없는 전역 테이블이라 membership 조인 없이는 타 테넌트 사용자가 그대로 노출된다.
    // is_favorite = (MEMBER, user.id) 즐겨찾기 존재 여부
    var members =
        dsl.select(
                DSL.inline("MEMBER").as("type"),
                USER.ID.as("id"),
                USER.USERNAME.as("username"),
                USER.NAME.as("name"),
                USER.EMAIL.as("email"),
                USER.TITLE.as("title"),
                DSL.castNull(SQLDataType.VARCHAR).as("organization"),
                DSL.field(
                        DSL.exists(
                            DSL.selectOne()
                                .from(CONTACT_FAVORITE)
                                .where(CONTACT_FAVORITE.OWNER_ID.eq(callerId))
                                .and(CONTACT_FAVORITE.TARGET_TYPE.eq("MEMBER"))
                                .and(CONTACT_FAVORITE.TARGET_ID.eq(USER.ID))))
                    .as("is_favorite"))
            .from(USER)
            .join(MEMBERSHIP)
            .on(USER.ID.eq(MEMBERSHIP.USER_ID))
            .where(MEMBERSHIP.TENANT_ID.eq(tenantId))
            .and(MEMBERSHIP.STATUS.eq("ACTIVE"))
            .and(USER.KIND.eq("HUMAN"))
            .and(USER.IS_ACTIVE.isTrue());

    // 외부 브랜치 — SHARED 전체 + 본인 PERSONAL. is_favorite = (EXTERNAL, contact_entry.id)
    var external =
        dsl.select(
                DSL.inline("EXTERNAL").as("type"),
                CONTACT_ENTRY.ID.as("id"),
                DSL.castNull(SQLDataType.VARCHAR).as("username"),
                CONTACT_ENTRY.NAME.as("name"),
                CONTACT_ENTRY.EMAIL.as("email"),
                CONTACT_ENTRY.TITLE.as("title"),
                CONTACT_ENTRY.ORGANIZATION.as("organization"),
                DSL.field(
                        DSL.exists(
                            DSL.selectOne()
                                .from(CONTACT_FAVORITE)
                                .where(CONTACT_FAVORITE.OWNER_ID.eq(callerId))
                                .and(CONTACT_FAVORITE.TARGET_TYPE.eq("EXTERNAL"))
                                .and(CONTACT_FAVORITE.TARGET_ID.eq(CONTACT_ENTRY.ID))))
                    .as("is_favorite"))
            .from(CONTACT_ENTRY)
            .where(CONTACT_ENTRY.VISIBILITY.eq("SHARED").or(CONTACT_ENTRY.OWNER_ID.eq(callerId)));

    Table<?> d = members.unionAll(external).asTable("d");
    Field<String> dType = d.field("type", String.class);
    Field<Long> dId = d.field("id", Long.class);
    Field<String> dUsername = d.field("username", String.class);
    Field<String> dName = d.field("name", String.class);
    Field<String> dEmail = d.field("email", String.class);
    Field<String> dTitle = d.field("title", String.class);
    Field<String> dOrg = d.field("organization", String.class);
    Field<Boolean> dFav = d.field("is_favorite", Boolean.class);

    Condition where = DSL.noCondition();
    if (search != null && !search.isBlank()) {
      // %·_·\ 는 글자 그대로 찾는다(WP-471).
      String q = LikePatternUtils.containsPattern(search.trim());
      Condition match = dName.likeIgnoreCase(q, '\\').or(dEmail.likeIgnoreCase(q, '\\'));
      if (matchProfile) {
        // 소속·직책은 외부 연락처만 — 멤버 직책으로는 찾지 않는다.
        match =
            match.or(
                dType
                    .eq("EXTERNAL")
                    .and(dOrg.likeIgnoreCase(q, '\\').or(dTitle.likeIgnoreCase(q, '\\'))));
      }
      where = where.and(match);
    }
    if (!"ALL".equals(type)) {
      where = where.and(dType.eq(type));
    }
    if (favorite) {
      where = where.and(dFav.isTrue());
    }
    // 조직·직책 정확 일치(값이 facet 목록에서 옴 — LIKE 아님). EXTERNAL 분기만 organization 보유.
    if (!organizations.isEmpty()) {
      where = where.and(dOrg.in(organizations));
    }
    if (title != null && !title.isBlank()) {
      where = where.and(dTitle.eq(title));
    }
    List<OrderField<?>> order = new ArrayList<>();
    if (sortByOrganization) {
      order.add(blankRank(dOrg));
      order.add(prefixlessKey(dOrg));
      order.add(rawKey(dOrg));
      order.add(nameKey(dName));
      order.add(dId);
      if (cursor != null) {
        // 커서의 소속 원문에도 컬럼과 같은 식을 적용해 정렬 키를 만든다(자바에서 따로 계산하면 공백 판정이 어긋난다).
        Field<String> cursorOrg = DSL.val(cursor.organization(), SQLDataType.VARCHAR);
        where =
            where.and(
                DSL.row(blankRank(dOrg), prefixlessKey(dOrg), rawKey(dOrg), nameKey(dName), dId)
                    .gt(
                        DSL.row(
                            blankRank(cursorOrg),
                            prefixlessKey(cursorOrg),
                            rawKey(cursorOrg),
                            nameKey(DSL.val(cursor.name(), SQLDataType.VARCHAR)),
                            DSL.val(cursor.id()))));
      }
    } else {
      order.add(nameKey(dName));
      order.add(dType);
      order.add(dId);
      if (cursor != null) {
        // (이름 키, type, id) > (커서) — 사전식 키셋. 정렬과 같은 키로 비교해야 쪽 경계에서 빠지거나 겹치지 않는다.
        where =
            where.and(
                DSL.row(nameKey(dName), dType, dId)
                    .gt(
                        DSL.row(
                            nameKey(DSL.val(cursor.name(), SQLDataType.VARCHAR)),
                            DSL.val(cursor.type()),
                            DSL.val(cursor.id()))));
      }
    }

    return dsl.select(dType, dId, dUsername, dName, dEmail, dTitle, dOrg, dFav)
        .from(d)
        .where(where)
        .orderBy(order)
        .limit(limit)
        .fetch(
            r ->
                new ContactSummary(
                    r.get(dType),
                    r.get(dId),
                    r.get(dUsername),
                    r.get(dName),
                    r.get(dEmail),
                    r.get(dTitle),
                    r.get(dOrg),
                    Boolean.TRUE.equals(r.get(dFav))));
  }

  /**
   * 가시 외부 연락처의 organization·title distinct 목록과 소속별 인원 수. 가시성은 목록과 동일(SHARED 전체 + 본인 PERSONAL)으로 적용해
   * 타인 PERSONAL 값·인원 누출을 막는다. 소속은 소속순 목록과 같은 순서이며 소속 없음(null·공백)은 인원 수에만 null 한 항목으로 맨 끝에 둔다. 직책은
   * null/공백 제외, 이름순과 같은 규칙(대소문자 무시, 한글 가나다). 멤버(user)는 외부 전용 필터라 미포함.
   */
  public ContactFacets distinctExternalFacets(long callerId) {
    Condition visible =
        CONTACT_ENTRY.VISIBILITY.eq("SHARED").or(CONTACT_ENTRY.OWNER_ID.eq(callerId));

    // 빈 값·공백뿐인 소속은 null 하나로 합친 뒤 묶는다.
    Table<?> t =
        dsl.select(
                DSL.when(isBlankOrganization(CONTACT_ENTRY.ORGANIZATION), DSL.inline((String) null))
                    .otherwise(CONTACT_ENTRY.ORGANIZATION)
                    .as("organization"))
            .from(CONTACT_ENTRY)
            .where(visible)
            .asTable("t");
    Field<String> org = t.field("organization", String.class);

    List<OrganizationCount> counts =
        dsl.select(org, DSL.count())
            .from(t)
            .groupBy(org)
            .orderBy(blankRank(org), prefixlessKey(org), rawKey(org))
            .fetch(r -> new OrganizationCount(r.value1(), r.value2()));

    List<String> orgs =
        counts.stream().map(OrganizationCount::organization).filter(Objects::nonNull).toList();

    // SELECT DISTINCT 는 고른 컬럼으로만 정렬할 수 있어 GROUP BY 로 한 번씩만 뽑는다.
    List<String> titles =
        dsl.select(CONTACT_ENTRY.TITLE)
            .from(CONTACT_ENTRY)
            .where(visible)
            .and(CONTACT_ENTRY.TITLE.isNotNull())
            .and(DSL.trim(CONTACT_ENTRY.TITLE).ne(""))
            .groupBy(CONTACT_ENTRY.TITLE)
            .orderBy(nameKey(CONTACT_ENTRY.TITLE), codePointOrder(CONTACT_ENTRY.TITLE))
            .fetch(CONTACT_ENTRY.TITLE);

    return new ContactFacets(orgs, titles, counts);
  }

  /** 소속 정렬에서 건너뛰는 회사 형태 접두어(앞에 붙은 것만). */
  private static final String COMPANY_PREFIX_PATTERN = "^\\s*(\\(주\\)|㈜|주식회사)\\s*";

  /** 소속 없음 판정 — null 또는 공백뿐. */
  private static Condition isBlankOrganization(Field<String> organization) {
    return DSL.trim(DSL.coalesce(organization, DSL.inline(""))).eq(DSL.inline(""));
  }

  /** 소속순 1번 키 — 소속 없음을 맨 끝으로. */
  private static Field<Integer> blankRank(Field<String> organization) {
    return DSL.when(isBlankOrganization(organization), DSL.inline(1)).otherwise(DSL.inline(0));
  }

  /** 소속순 2번 키 — 접두어를 뗀 소속(대소문자 무시). 소속 없음은 ''(행 비교에 null 이 끼면 행이 빠진다). */
  private static Field<String> prefixlessKey(Field<String> organization) {
    return codePointOrder(
        DSL.lower(
            DSL.when(isBlankOrganization(organization), DSL.inline(""))
                .otherwise(
                    DSL.field(
                        "regexp_replace({0}, {1}, '')",
                        SQLDataType.VARCHAR, organization, DSL.val(COMPANY_PREFIX_PATTERN)))));
  }

  /**
   * 소속순 3번 키 — 소속 원문. 정렬 키가 같은 서로 다른 소속(「(주)바다」와 「바다」)이 이름순으로 섞이면 화면의 제목 줄이 반복되므로 소속별로 연속되게 묶는다.
   */
  private static Field<String> rawKey(Field<String> organization) {
    return codePointOrder(
        DSL.when(isBlankOrganization(organization), DSL.inline("")).otherwise(organization));
  }

  /** 이름 정렬 키(대소문자 무시) — 이름순과 소속순(같은 소속 안)의 정렬·커서 비교, 직책·그룹 이름의 정렬이 함께 쓴다. */
  private static Field<String> nameKey(Field<String> name) {
    return codePointOrder(DSL.lower(name));
  }

  /** 코드 순 정렬 — 한글이 가나다로 선다. DB 기본 규칙(en_US, libc)은 한글을 글자 수 순으로 세운다. */
  private static Field<String> codePointOrder(Field<String> field) {
    return field.collate(DSL.collation(DSL.name("C")));
  }

  /** callerId 기준 (targetType,targetId) 즐겨찾기 존재 여부. 상세 조회의 isFavorite 계산용. */
  private boolean isFavorite(long callerId, String targetType, long targetId) {
    return dsl.fetchExists(
        DSL.selectOne()
            .from(CONTACT_FAVORITE)
            .where(CONTACT_FAVORITE.OWNER_ID.eq(callerId))
            .and(CONTACT_FAVORITE.TARGET_TYPE.eq(targetType))
            .and(CONTACT_FAVORITE.TARGET_ID.eq(targetId)));
  }

  /**
   * 멤버 상세 — 현재 테넌트의 ACTIVE 멤버십을 가진 활성 HUMAN 만. 소속 그룹명·callerId 기준 즐겨찾기 여부 포함. 없으면 empty(service 가
   * 404). 목록만 막으면 id 를 아는 호출자가 이 경로로 타 테넌트 프로필을 그대로 읽을 수 있으므로 동일 술어를 반복한다(#832).
   */
  public Optional<MemberDetail> findMember(long tenantId, long callerId, long userId) {
    var profile =
        dsl.select(USER.ID, USER.USERNAME, USER.NAME, USER.EMAIL, USER.TITLE, USER.KIND)
            .from(USER)
            .join(MEMBERSHIP)
            .on(USER.ID.eq(MEMBERSHIP.USER_ID))
            .where(USER.ID.eq(userId))
            .and(MEMBERSHIP.TENANT_ID.eq(tenantId))
            .and(MEMBERSHIP.STATUS.eq("ACTIVE"))
            .and(USER.KIND.eq("HUMAN"))
            .and(USER.IS_ACTIVE.isTrue())
            .fetchOne();
    if (profile == null) return Optional.empty();

    List<String> groups =
        dsl.select(USER_GROUP.NAME)
            .from(USER_GROUP_MEMBER)
            .join(USER_GROUP)
            .on(USER_GROUP.ID.eq(USER_GROUP_MEMBER.GROUP_ID))
            .where(USER_GROUP_MEMBER.TARGET_TYPE.eq("MEMBER"))
            .and(USER_GROUP_MEMBER.TARGET_ID.eq(userId))
            // 공유 그룹과 호출자 본인의 개인 그룹만 — 남의 PERSONAL 그룹 이름(사용자 메모 성격)이 카드로 새지 않게(WP-545).
            // 그룹 트리 조회(UserGroupRepository.findAccessible)와 같은 술어다.
            .and(USER_GROUP.OWNER_ID.isNull().or(USER_GROUP.OWNER_ID.eq(callerId)))
            .orderBy(nameKey(USER_GROUP.NAME), codePointOrder(USER_GROUP.NAME))
            .fetch(USER_GROUP.NAME);

    return Optional.of(
        new MemberDetail(
            profile.get(USER.ID),
            profile.get(USER.USERNAME),
            profile.get(USER.NAME),
            profile.get(USER.EMAIL),
            profile.get(USER.TITLE),
            profile.get(USER.KIND),
            groups,
            isFavorite(callerId, "MEMBER", userId)));
  }

  /** 외부 상세 — SHARED 또는 본인 PERSONAL 만. editable = 본인 owner || isAdmin. 격리 위반/미존재는 empty. */
  public Optional<ExternalContactDetail> findExternal(long callerId, boolean isAdmin, long id) {
    return dsl.select(
            CONTACT_ENTRY.ID,
            CONTACT_ENTRY.NAME,
            CONTACT_ENTRY.EMAIL,
            CONTACT_ENTRY.PHONE,
            CONTACT_ENTRY.ORGANIZATION,
            CONTACT_ENTRY.TITLE,
            CONTACT_ENTRY.NOTES,
            CONTACT_ENTRY.VISIBILITY,
            CONTACT_ENTRY.OWNER_ID,
            CONTACT_ENTRY.CREATED_AT,
            CONTACT_ENTRY.UPDATED_AT)
        .from(CONTACT_ENTRY)
        .where(CONTACT_ENTRY.ID.eq(id))
        .and(
            CONTACT_ENTRY
                .VISIBILITY
                .eq("SHARED")
                .or(CONTACT_ENTRY.OWNER_ID.eq(callerId))
                .or(DSL.condition(isAdmin)))
        .fetchOptional(
            r ->
                new ExternalContactDetail(
                    r.get(CONTACT_ENTRY.ID),
                    r.get(CONTACT_ENTRY.NAME),
                    r.get(CONTACT_ENTRY.EMAIL),
                    r.get(CONTACT_ENTRY.PHONE),
                    r.get(CONTACT_ENTRY.ORGANIZATION),
                    r.get(CONTACT_ENTRY.TITLE),
                    r.get(CONTACT_ENTRY.NOTES),
                    r.get(CONTACT_ENTRY.VISIBILITY),
                    isAdmin || r.get(CONTACT_ENTRY.OWNER_ID).equals(callerId),
                    isFavorite(callerId, "EXTERNAL", id),
                    r.get(CONTACT_ENTRY.CREATED_AT),
                    r.get(CONTACT_ENTRY.UPDATED_AT)));
  }

  /** update/delete 권한 판정용 경량 조회 결과. */
  public record OwnerVisibility(long ownerId, String visibility) {}

  /** owner_id + visibility 만 조회(없으면 empty). 권한 체크 전용 — 잠금 없음. */
  public Optional<OwnerVisibility> findOwnerVisibility(long id) {
    return ownerVisibilityQuery(id).fetchOptional(ContactRepository::toOwnerVisibility);
  }

  /**
   * {@link #findOwnerVisibility} 와 같은 조회에 {@code SELECT … FOR NO KEY UPDATE} 행 잠금을 건다(WP-1951) —
   * 수정·삭제가 읽기·병합·쓰기 사이에 겹치지 않도록 같은 연락처의 쓰기를 직렬화한다. 키를 바꾸지 않는 UPDATE/DELETE 직렬화에는 FOR UPDATE 보다 약한 이
   * 잠금이면 충분하다(MessageRepository·ChannelRepository 관례). 즐겨찾기·그룹 편입이 거는 공유 잠금({@link #lockExternal},
   * FOR SHARE)과는 서로 기다린다.
   *
   * <p>잠금은 트랜잭션이 끝날 때까지 유지되므로 호출부가 트랜잭션 안에 있어야 의미가 있다(트랜잭션 밖이면 조회 직후 풀린다).
   */
  public Optional<OwnerVisibility> lockOwnerVisibility(long id) {
    return ownerVisibilityQuery(id)
        .forNoKeyUpdate()
        .fetchOptional(ContactRepository::toOwnerVisibility);
  }

  /** owner_id + visibility 조회문 — 잠금 여부만 다른 두 조회가 함께 쓴다. */
  private SelectConditionStep<Record2<Long, String>> ownerVisibilityQuery(long id) {
    return dsl.select(CONTACT_ENTRY.OWNER_ID, CONTACT_ENTRY.VISIBILITY)
        .from(CONTACT_ENTRY)
        .where(CONTACT_ENTRY.ID.eq(id));
  }

  private static OwnerVisibility toOwnerVisibility(Record2<Long, String> r) {
    return new OwnerVisibility(r.value1(), r.value2());
  }

  /**
   * 중복 판정 잠금 전용 classId(WP-1952) — 2-인자 pg_advisory_xact_lock(classId, hash) 형태. 다른 용도의 잠금 키와 겹치지
   * 않게 고유 값을 쓴다.
   */
  private static final int DUPLICATE_LOCK_CLASS = 1952;

  /**
   * 같은 테넌트·이름·이메일의 중복 판정을 줄 세우는 트랜잭션 범위 advisory lock(WP-1952).
   *
   * <p>{@link #existsDuplicate} 의 확인과 그 뒤 저장 사이에 다른 요청이 끼면 둘 다 통과해 중복이 생긴다(TOCTOU). 판정 전에 이 잠금을 잡으면
   * 같은 키의 나중 요청이 먼저 요청의 커밋까지 기다렸다가 그 행을 보고 경고한다. 키는 판정과 같은 정규화(이름 strip, 이메일 strip·소문자, 빈
   * 이메일=null)를 따르고, 이름 길이를 넣어 이름·이메일 경계가 섞이지 않게 한다. 해시 충돌로 다른 키가 같이 기다려도 정확성엔 영향이 없다(잠깐 줄 설 뿐).
   */
  public void lockDuplicateKey(long tenantId, String name, String email) {
    String n = strip(name);
    String e = duplicateEmailKey(email);
    String key =
        tenantId + ":" + (n == null ? 0 : n.length()) + ":" + n + ":" + (e == null ? "" : e);
    dsl.execute("SELECT pg_advisory_xact_lock(?, hashtext(?))", DUPLICATE_LOCK_CLASS, key);
  }

  /**
   * 동일 이름+이메일 외부 연락처가 caller 가시 범위(SHARED 전체 + 본인 PERSONAL)에 이미 존재하는지 — 소프트 경고용(#790). excludeId 는
   * 수정 시 자기 자신 제외(null 이면 미적용).
   *
   * <p>이름은 앞뒤 공백을, 이메일은 공백·대소문자를 무시하고 비교한다(WP-550) — 저장 전 다듬기가 생기기 전의 행도 잡도록 컬럼 쪽도 다듬는다.
   */
  public boolean existsDuplicate(long callerId, String name, String email, Long excludeId) {
    var condition =
        DSL.trim(CONTACT_ENTRY.NAME)
            .eq(strip(name))
            .and(
                DSL.lower(DSL.trim(CONTACT_ENTRY.EMAIL))
                    .isNotDistinctFrom(duplicateEmailKey(email)))
            .and(CONTACT_ENTRY.VISIBILITY.eq("SHARED").or(CONTACT_ENTRY.OWNER_ID.eq(callerId)));
    if (excludeId != null) {
      condition = condition.and(CONTACT_ENTRY.ID.ne(excludeId));
    }
    return dsl.fetchExists(dsl.selectOne().from(CONTACT_ENTRY).where(condition));
  }

  /** 외부 연락처 생성 — 빈 문자열 optional 은 null 정규화. 생성된 id 반환. */
  public long insert(long ownerId, ExternalContactRequest req) {
    return dsl.insertInto(CONTACT_ENTRY)
        .set(CONTACT_ENTRY.NAME, strip(req.name()))
        .set(CONTACT_ENTRY.EMAIL, nullIfBlank(strip(req.email())))
        .set(CONTACT_ENTRY.PHONE, nullIfBlank(req.phone()))
        .set(CONTACT_ENTRY.ORGANIZATION, nullIfBlank(req.organization()))
        .set(CONTACT_ENTRY.TITLE, nullIfBlank(req.title()))
        .set(CONTACT_ENTRY.NOTES, nullIfBlank(req.notes()))
        .set(CONTACT_ENTRY.OWNER_ID, ownerId)
        .set(CONTACT_ENTRY.VISIBILITY, req.visibility())
        .returning(CONTACT_ENTRY.ID)
        .fetchOne()
        .getId();
  }

  /** 외부 연락처 전체 교체 + updated_at 갱신. 권한은 service 에서 검증한 뒤 호출. */
  public void update(long id, ExternalContactRequest req) {
    dsl.update(CONTACT_ENTRY)
        .set(CONTACT_ENTRY.NAME, strip(req.name()))
        .set(CONTACT_ENTRY.EMAIL, nullIfBlank(strip(req.email())))
        .set(CONTACT_ENTRY.PHONE, nullIfBlank(req.phone()))
        .set(CONTACT_ENTRY.ORGANIZATION, nullIfBlank(req.organization()))
        .set(CONTACT_ENTRY.TITLE, nullIfBlank(req.title()))
        .set(CONTACT_ENTRY.NOTES, nullIfBlank(req.notes()))
        .set(CONTACT_ENTRY.VISIBILITY, req.visibility())
        .set(CONTACT_ENTRY.UPDATED_AT, OffsetDateTime.now())
        .where(CONTACT_ENTRY.ID.eq(id))
        .execute();
  }

  /**
   * 외부 연락처 삭제. 권한은 service 에서 검증한 뒤 호출. 즐겨찾기·그룹 멤버는 target_id 로 이 행을 가리키는 다형 참조라 외래 키가 없다 — 같은
   * 트랜잭션에서 함께 지운다(WP-820). 연락처 행을 먼저 지운다: 그 사이 즐겨찾기·그룹 편입이 행을 공유 잠금({@link #lockExternal})해 두었으면
   * 여기서 기다렸다가, 그쪽이 커밋한 행까지 아래 정리가 본다(READ COMMITTED — 문장마다 새 스냅샷).
   */
  public void delete(long id) {
    dsl.deleteFrom(CONTACT_ENTRY).where(CONTACT_ENTRY.ID.eq(id)).execute();
    deleteExternalRefs(target -> target.eq(id));
  }

  /**
   * 이 사람이 만든 외부 연락처를 가리키는 즐겨찾기·그룹 멤버 행을 지운다(WP-820) — 사용자 행 삭제가 owner_id CASCADE 로 연락처를 지울 때는
   * {@link #delete} 를 거치지 않으므로, 사용자 행을 지우기 전에 부른다.
   */
  public void deleteExternalRefsOwnedBy(long ownerId) {
    deleteExternalRefs(
        target ->
            target.in(
                DSL.select(CONTACT_ENTRY.ID)
                    .from(CONTACT_ENTRY)
                    .where(CONTACT_ENTRY.OWNER_ID.eq(ownerId))));
  }

  /** target_type=EXTERNAL 이고 target_id 가 조건(한 id 또는 서브쿼리)에 맞는 즐겨찾기·그룹 멤버 행 삭제. */
  private void deleteExternalRefs(Function<Field<Long>, Condition> targetMatches) {
    dsl.deleteFrom(CONTACT_FAVORITE)
        .where(CONTACT_FAVORITE.TARGET_TYPE.eq("EXTERNAL"))
        .and(targetMatches.apply(CONTACT_FAVORITE.TARGET_ID))
        .execute();
    dsl.deleteFrom(USER_GROUP_MEMBER)
        .where(USER_GROUP_MEMBER.TARGET_TYPE.eq("EXTERNAL"))
        .and(targetMatches.apply(USER_GROUP_MEMBER.TARGET_ID))
        .execute();
  }

  /**
   * 외부 연락처 행을 공유 잠금(FOR SHARE)한다 — 즐겨찾기를 더하는 동안 그 연락처가 지워지지 않게(WP-820). 지우는 쪽이 먼저면 커밋을 기다린 뒤 행이 없어
   * false, 더하는 쪽이 먼저면 삭제가 이 트랜잭션의 커밋을 기다렸다가 더한 행까지 정리한다.
   */
  public boolean lockExternal(long id) {
    return dsl.selectOne()
        .from(CONTACT_ENTRY)
        .where(CONTACT_ENTRY.ID.eq(id))
        .forShare()
        .fetchOptional()
        .isPresent();
  }

  /**
   * 중복 판정용 이메일 정규화 — 공백 제거·빈값 null·소문자(WP-550). {@link #existsDuplicate} 와 {@link
   * #lockDuplicateKey} 가 함께 써서 판정과 잠금 키가 어긋나지 않게 한다(WP-1952). 소문자는 {@link Locale#ROOT} 로 — 기본 로캘(예:
   * 터키어 I→ı)에 따라 DB {@code lower()} 와 달라지지 않게.
   */
  private static String duplicateEmailKey(String email) {
    String e = nullIfBlank(strip(email));
    return e == null ? null : e.toLowerCase(Locale.ROOT);
  }

  private static String nullIfBlank(String s) {
    return (s == null || s.isBlank()) ? null : s;
  }

  /** 이름·이메일 앞뒤 공백 제거(WP-550) — 끝 공백만 다른 같은 사람이 따로 저장·표시되지 않게. */
  private static String strip(String s) {
    return s == null ? null : s.strip();
  }
}
