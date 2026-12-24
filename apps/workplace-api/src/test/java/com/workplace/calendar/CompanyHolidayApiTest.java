package com.workplace.calendar;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.audit.service.AuditLogService;
import com.workplace.calendar.dto.CompanyHolidayRequest;
import com.workplace.calendar.repository.CompanyHolidayRepository;
import com.workplace.calendar.service.CompanyHolidayService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.NameOrderSamples;
import com.workplace.support.TestFixtures;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3037 회사 휴무일 관리자 API·서비스 — 추가·목록·삭제, 중복(같은 날·같은 월일) 409, 입력 검증 400, 일반 사용자 403, 워크스페이스 격리, 기간
 * 전개(매년 반복·윤일).
 */
@Transactional
class CompanyHolidayApiTest extends IntegrationTestBase {

  private static final String PATH = "/api/v1/admin/holidays";
  private static final ZoneId KST = ZoneId.of("Asia/Seoul");

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired CompanyHolidayService service;
  @Autowired CompanyHolidayRepository repository;
  @Autowired AuditLogService auditLogService;

  private long adminId;
  private long userId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    adminId = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, adminId, "ADMIN");
    userId = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, userId, "USER");
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void 관리자는_추가하고_목록에서_본다() throws Exception {
    call(post(PATH).content(body("2027-02-04", "창립기념일", true)), adminId)
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.name").value("창립기념일"))
        .andExpect(jsonPath("$.date").value("2027-02-04"))
        .andExpect(jsonPath("$.yearly").value(true));

    JsonNode res = json(call(get(PATH), adminId).andExpect(status().isOk()));
    assertThat(res.get("companyHolidays")).hasSize(1);
    assertThat(res.get("companyHolidays").get(0).get("date").asString()).isEqualTo("2027-02-04");
    // 올해(KST) 공휴일 건수 — 시드 범위(~2027)에 기대지 않고 직접 넣은 행과 DB 건수로 비교한다.
    insertPublicHoliday("KASI", "건수 확인용 공휴일");
    JsonNode again = json(call(get(PATH), adminId).andExpect(status().isOk()));
    assertThat(again.get("publicHolidayCount").asInt()).isEqualTo(publicHolidaysThisYear());
    assertThat(again.get("publicHolidayCount").asInt()).isGreaterThanOrEqualTo(1);
  }

  @Test
  void 기본_표_행만_있으면_마지막_갱신은_null() throws Exception {
    // DEFAULT(마이그레이션 시드)는 갱신 시각으로 보이지 않는다 — 올해 KASI 행을 모두 치우고 DEFAULT 한 줄만 둔다.
    int year = LocalDate.now(KST).getYear();
    dsl.execute(
        "delete from public_holiday where source = 'KASI' and holiday_date between ? and ?",
        LocalDate.of(year, 1, 1),
        LocalDate.of(year, 12, 31));
    insertPublicHoliday("DEFAULT", "기본 표 확인용 공휴일");

    JsonNode res = json(call(get(PATH), adminId).andExpect(status().isOk()));
    assertThat(res.get("publicHolidayRefreshedAt").isNull()).isTrue();
  }

  @Test
  void 올해_KASI_행이_있으면_마지막_갱신이_보인다() throws Exception {
    insertPublicHoliday("KASI", "갱신 확인용 공휴일");

    JsonNode res = json(call(get(PATH), adminId).andExpect(status().isOk()));
    assertThat(res.get("publicHolidayRefreshedAt").isNull()).isFalse();
  }

  @Test
  void 같은_날짜면_409_이미_있는_휴무일입니다() throws Exception {
    call(post(PATH).content(body("2027-02-04", "창립기념일", false)), adminId)
        .andExpect(status().isCreated());
    call(post(PATH).content(body("2027-02-04", "다른 이름", false)), adminId)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("이미 있는 휴무일입니다"));
  }

  @Test
  void 매년_반복과_월일이_같으면_409() throws Exception {
    call(post(PATH).content(body("2027-02-04", "창립기념일", true)), adminId)
        .andExpect(status().isCreated());
    call(post(PATH).content(body("2028-02-04", "또 다른", false)), adminId)
        .andExpect(status().isConflict());
    // 반대 순서 — 일회 행이 먼저 있고 같은 월일의 매년 행을 더해도 409.
    call(post(PATH).content(body("2027-06-10", "일회", false)), adminId)
        .andExpect(status().isCreated());
    call(post(PATH).content(body("2030-06-10", "매년", true)), adminId)
        .andExpect(status().isConflict());
  }

  /** 이름은 앞뒤 공백(전각 공백 포함)을 뺀 뒤 1~50자로 검사하고, 뺀 이름으로 저장한다. */
  @Test
  void 이름은_앞뒤_공백을_뺀_뒤_검사하고_저장한다() throws Exception {
    // 전각 공백만 있으면 빈 이름이라 400
    call(post(PATH).content(body("2027-03-04", "\u3000", false)), adminId)
        .andExpect(status().isBadRequest());
    // 앞뒤 공백 때문에 50자를 넘어도 뺀 뒤 50자면 저장된다
    String fifty = "가".repeat(50);
    call(post(PATH).content(body("2027-03-05", "  " + fifty + "  ", false)), adminId)
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.name").value(fifty));
    // 뺀 뒤 51자면 400
    call(post(PATH).content(body("2027-03-06", " " + "가".repeat(51) + " ", false)), adminId)
        .andExpect(status().isBadRequest());
    // 줄바꿈 없는 공백(U+00A0)만이어도 빈 이름이라 400
    call(post(PATH).content(body("2027-03-07", "\u00A0\u00A0", false)), adminId)
        .andExpect(status().isBadRequest());
    // 길이는 글자(코드 포인트)로 센다 — 이모지가 섞인 50글자는 저장된다
    String withEmoji = "가".repeat(45) + "😀".repeat(5);
    call(post(PATH).content(body("2027-03-08", withEmoji, false)), adminId)
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.name").value(withEmoji));
  }

  @Test
  void 날짜나_이름이_비면_400() throws Exception {
    call(post(PATH).content("{\"name\":\"이름\",\"yearly\":false}"), adminId)
        .andExpect(status().isBadRequest());
    call(post(PATH).content(body("2027-02-04", "  ", false)), adminId)
        .andExpect(status().isBadRequest());
    call(post(PATH).content(body("2027-02-04", "가".repeat(51), false)), adminId)
        .andExpect(status().isBadRequest());
  }

  @Test
  void 일반_사용자는_403() throws Exception {
    call(get(PATH), userId).andExpect(status().isForbidden());
    call(post(PATH).content(body("2027-02-04", "창립기념일", false)), userId)
        .andExpect(status().isForbidden());
    call(delete(PATH + "/1"), userId).andExpect(status().isForbidden());
  }

  @Test
  void 지우면_목록에서_빠진다() throws Exception {
    JsonNode created =
        json(
            call(post(PATH).content(body("2027-02-04", "창립기념일", false)), adminId)
                .andExpect(status().isCreated()));
    call(delete(PATH + "/" + created.get("id").asLong()), adminId)
        .andExpect(status().isNoContent());
    JsonNode res = json(call(get(PATH), adminId));
    assertThat(res.get("companyHolidays")).isEmpty();
  }

  @Test
  void 추가와_삭제는_감사_로그를_남긴다() throws Exception {
    JsonNode created =
        json(
            call(post(PATH).content(body("2027-02-04", "창립기념일", false)), adminId)
                .andExpect(status().isCreated()));
    String id = String.valueOf(created.get("id").asLong());
    assertThat(auditLogService.findByResource("COMPANY_HOLIDAY_CREATED", "company_holiday", id))
        .hasSize(1);
    assertThat(auditLogService.findByResource("COMPANY_HOLIDAY_DELETED", "company_holiday", id))
        .isEmpty();

    call(delete(PATH + "/" + id), adminId).andExpect(status().isNoContent());
    assertThat(auditLogService.findByResource("COMPANY_HOLIDAY_DELETED", "company_holiday", id))
        .hasSize(1);

    // 없는 id 삭제(404)는 감사 로그를 남기지 않는다.
    call(delete(PATH + "/" + id), adminId).andExpect(status().isNotFound());
    assertThat(auditLogService.findByResource("COMPANY_HOLIDAY_DELETED", "company_holiday", id))
        .hasSize(1);
  }

  @Test
  void 없는_id_삭제는_404() throws Exception {
    call(delete(PATH + "/999999999"), adminId).andExpect(status().isNotFound());
  }

  @Test
  void 다른_워크스페이스_휴무일은_보이지_않는다() throws Exception {
    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    useTenant(tenant2);
    service.add(adminId, new CompanyHolidayRequest(LocalDate.of(2027, 2, 4), "타사 휴무", false));
    useTenant(1L);

    JsonNode res = json(call(get(PATH), adminId).andExpect(status().isOk()));
    assertThat(res.get("companyHolidays")).isEmpty();
    assertThat(service.between(LocalDate.of(2027, 1, 1), LocalDate.of(2027, 12, 31))).isEmpty();
  }

  // ── 서비스 between ─────────────────────────────────────────────────────────────────────

  @Test
  void 매년_반복은_기간이_해를_넘어도_두_해_모두_나온다() {
    service.add(adminId, new CompanyHolidayRequest(LocalDate.of(2020, 1, 5), "신정 뒤", true));
    service.add(adminId, new CompanyHolidayRequest(LocalDate.of(2020, 12, 25), "성탄", true));

    Map<LocalDate, List<String>> days =
        service.between(LocalDate.of(2027, 12, 20), LocalDate.of(2028, 12, 19));

    assertThat(days).containsOnlyKeys(LocalDate.of(2027, 12, 25), LocalDate.of(2028, 1, 5));
    assertThat(days.get(LocalDate.of(2028, 1, 5))).containsExactly("신정 뒤");
  }

  @Test
  void 윤일_매년_반복은_평년에_없다() {
    service.add(adminId, new CompanyHolidayRequest(LocalDate.of(2028, 2, 29), "윤일", true));

    assertThat(service.between(LocalDate.of(2029, 1, 1), LocalDate.of(2029, 12, 31))).isEmpty();
    assertThat(service.between(LocalDate.of(2032, 1, 1), LocalDate.of(2032, 12, 31)))
        .containsOnlyKeys(LocalDate.of(2032, 2, 29));
  }

  // ── 구성원용 읽기 API(WP-3171) ─────────────────────────────────────────────────────────

  private static final String READ_PATH = "/api/v1/calendar/company-holidays";

  @Test
  void 구성원이_기간의_회사_휴일을_읽는다() throws Exception {
    service.add(adminId, new CompanyHolidayRequest(LocalDate.of(2026, 12, 24), "창립기념일", false));
    service.add(adminId, new CompanyHolidayRequest(LocalDate.of(2020, 5, 1), "근로자의 날", true));

    JsonNode res =
        json(
            call(get(READ_PATH).param("from", "2026-01-01").param("to", "2026-12-31"), userId)
                .andExpect(status().isOk()));

    assertThat(res).hasSize(2);
    assertThat(res.get(0).get("date").asString()).isEqualTo("2026-05-01");
    assertThat(res.get(0).get("name").asString()).isEqualTo("근로자의 날");
    assertThat(res.get(1).get("date").asString()).isEqualTo("2026-12-24");
    assertThat(res.get(1).get("name").asString()).isEqualTo("창립기념일");
  }

  @Test
  void 매년_휴일은_해를_넘는_기간이면_두_해_모두() throws Exception {
    service.add(adminId, new CompanyHolidayRequest(LocalDate.of(2020, 1, 5), "신정 뒤", true));
    service.add(adminId, new CompanyHolidayRequest(LocalDate.of(2020, 12, 25), "성탄", true));

    JsonNode res =
        json(
            call(get(READ_PATH).param("from", "2027-12-20").param("to", "2028-12-19"), userId)
                .andExpect(status().isOk()));

    assertThat(res).hasSize(2);
    assertThat(res.get(0).get("date").asString()).isEqualTo("2027-12-25");
    assertThat(res.get(1).get("date").asString()).isEqualTo("2028-01-05");
  }

  /**
   * WP-3449: 같은 날의 이름은 「기호 → 숫자 → 한글 → 영문」 순이다(일회·매년 행이 섞여도). API 는 같은 월·일을 두 번 받지 않아, 유일 제약(같은
   * 날짜)만 지키는 저장소로 직접 넣는다.
   */
  @Test
  void 같은_날의_휴일은_한글이_영문보다_먼저다() throws Exception {
    List<String> input = NameOrderSamples.INPUT;
    // 마지막 하나는 일회, 나머지는 등록 연도만 다른 매년 행 — 모두 2027-12-25 에 걸린다.
    for (int i = 0; i < input.size() - 1; i++) {
      repository.insert(adminId, LocalDate.of(2010 + i, 12, 25), input.get(i), true);
    }
    repository.insert(adminId, LocalDate.of(2027, 12, 25), input.get(input.size() - 1), false);

    JsonNode res =
        json(
            call(get(READ_PATH).param("from", "2027-12-25").param("to", "2027-12-25"), userId)
                .andExpect(status().isOk()));

    List<String> names = new ArrayList<>();
    res.forEach(r -> names.add(r.get("name").asString()));
    assertThat(names).containsExactlyElementsOf(NameOrderSamples.SORTED);
  }

  @Test
  void 다른_워크스페이스_휴일은_안_보인다_구성원_읽기() throws Exception {
    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    useTenant(tenant2);
    service.add(adminId, new CompanyHolidayRequest(LocalDate.of(2027, 2, 4), "타사 휴무", false));
    useTenant(1L);

    JsonNode res =
        json(
            call(get(READ_PATH).param("from", "2027-01-01").param("to", "2027-12-31"), userId)
                .andExpect(status().isOk()));
    assertThat(res).isEmpty();
  }

  @Test
  void 기간이_거꾸로거나_366일_넘으면_400() throws Exception {
    call(get(READ_PATH).param("from", "2026-12-31").param("to", "2026-01-01"), userId)
        .andExpect(status().isBadRequest());
    call(get(READ_PATH).param("from", "2026-01-01").param("to", "2027-01-03"), userId)
        .andExpect(status().isBadRequest());
  }

  @Test
  void 기간이_정확히_366일이면_200() throws Exception {
    // 2026-01-01 ~ 2027-01-02 는 366일 차이 — 경계값은 허용한다(공휴일 조회와 같은 규칙)
    call(get(READ_PATH).param("from", "2026-01-01").param("to", "2027-01-02"), userId)
        .andExpect(status().isOk());
  }

  @Test
  void calendar_read_권한이_없으면_403() throws Exception {
    // 역할을 하나도 주지 않은 구성원은 calendar:read 가 없다
    long noRoleId = withMembership(TestFixtures.createHuman(dsl));
    call(get(READ_PATH).param("from", "2026-01-01").param("to", "2026-01-31"), noRoleId)
        .andExpect(status().isForbidden());
  }

  @Test
  void 관리자가_아니어도_읽을_수_있다() throws Exception {
    call(get(READ_PATH).param("from", "2026-01-01").param("to", "2026-01-31"), userId)
        .andExpect(status().isOk());
  }

  // ── 도우미 ──────────────────────────────────────────────────────────────────────────────

  /** 올해(KST) 1월 2일에 공휴일 한 줄을 넣는다(테스트 트랜잭션이 되돌린다). */
  private void insertPublicHoliday(String source, String name) {
    dsl.execute(
        "insert into public_holiday (holiday_date, name, kind, source) values (?, ?, 'PUBLIC', ?)",
        LocalDate.of(LocalDate.now(KST).getYear(), 1, 2),
        name,
        source);
  }

  /** 올해(KST) 공휴일 행 수 — 화면 요약이 이 값과 같아야 한다. */
  private int publicHolidaysThisYear() {
    int year = LocalDate.now(KST).getYear();
    return dsl.fetchCount(
        org.jooq.impl.DSL.table("public_holiday"),
        org.jooq
            .impl
            .DSL
            .field("holiday_date", LocalDate.class)
            .between(LocalDate.of(year, 1, 1), LocalDate.of(year, 12, 31)));
  }

  private String body(String date, String name, boolean yearly) throws Exception {
    return om.writeValueAsString(Map.of("date", date, "name", name, "yearly", yearly));
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    // 요청 처리가 지우는 테넌트 문맥을 다시 심는다.
    TenantContext.set(1L);
    return r;
  }

  private JsonNode json(ResultActions r) throws Exception {
    return om.readTree(r.andReturn().getResponse().getContentAsString());
  }
}
