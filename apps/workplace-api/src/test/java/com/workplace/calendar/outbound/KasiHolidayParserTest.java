package com.workplace.calendar.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.calendar.dto.Holiday;
import com.workplace.calendar.dto.HolidayKind;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;

/** 특일 정보 응답 파서 단위 테스트 — DB·스프링 없이 JSON 문자열만으로 검증한다. */
class KasiHolidayParserTest {

  /** 항목 하나의 JSON. */
  private static String item(String name, int locdate, String isHoliday) {
    return "{\"dateKind\":\"01\",\"dateName\":\""
        + name
        + "\",\"isHoliday\":\""
        + isHoliday
        + "\",\"locdate\":"
        + locdate
        + ",\"seq\":1}";
  }

  /** items 조각을 응답 전체 JSON 으로 감싼다. */
  private static String response(String resultCode, String itemsJson) {
    return "{\"response\":{\"header\":{\"resultCode\":\""
        + resultCode
        + "\",\"resultMsg\":\"X\"},\"body\":{\"items\":"
        + itemsJson
        + ",\"numOfRows\":100,\"pageNo\":1,\"totalCount\":"
        + countItems(itemsJson)
        + "}}}";
  }

  /** 실제 응답처럼 totalCount 를 받은 항목 수로 맞춘다. */
  private static int countItems(String itemsJson) {
    return itemsJson.split("\"dateKind\"", -1).length - 1;
  }

  private static String arrayOf(String... items) {
    return "{\"item\":[" + String.join(",", items) + "]}";
  }

  @Test
  void parse_blankOrNull_throwsWithReason() {
    assertThatThrownBy(() -> KasiHolidayParser.parse(null))
        .isInstanceOf(KasiHolidayParser.InvalidResponseException.class)
        .hasMessageContaining("비어");
    assertThatThrownBy(() -> KasiHolidayParser.parse("  \n"))
        .isInstanceOf(KasiHolidayParser.InvalidResponseException.class)
        .hasMessageContaining("비어");
  }

  @Test
  void parse_portalXmlError_reportsReasonCodeOnly() {
    String xml =
        " <OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg>"
            + "<returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg>"
            + "<returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>";
    assertThatThrownBy(() -> KasiHolidayParser.parse(xml))
        .isInstanceOf(KasiHolidayParser.InvalidResponseException.class)
        .hasMessageContaining("returnReasonCode=30")
        .hasMessageNotContaining("SERVICE_KEY")
        .hasMessageNotContaining("OpenAPI_ServiceResponse");
  }

  @Test
  void parse_xmlWithBom_stillReportsReasonCode() {
    // BOM(U+FEFF)으로 시작해도 XML 오류로 알아보고 원인 코드를 남긴다.
    String xml =
        "\uFEFF<OpenAPI_ServiceResponse><cmmMsgHeader>"
            + "<returnReasonCode>22</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>";
    assertThatThrownBy(() -> KasiHolidayParser.parse(xml))
        .isInstanceOf(KasiHolidayParser.InvalidResponseException.class)
        .hasMessageContaining("returnReasonCode=22");
  }

  @Test
  void parse_kasiXmlResponse_reportsResultCode() {
    // _type=json 이 무시돼 특일 정보가 XML(response)로 오면 그 resultCode 를 남긴다.
    String xml =
        "<response><header><resultCode>22</resultCode>"
            + "<resultMsg>LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR</resultMsg></header></response>";
    assertThatThrownBy(() -> KasiHolidayParser.parse(xml))
        .isInstanceOf(KasiHolidayParser.InvalidResponseException.class)
        .hasMessageContaining("resultCode=22")
        .hasMessageNotContaining("LIMITED");
  }

  @Test
  void parse_htmlErrorPage_isNotJsonWithoutXmlClaim() {
    // 코드가 없는 마크업(게이트웨이 오류 페이지 등)은 XML 오류라 단정하지 않는다.
    assertThatThrownBy(() -> KasiHolidayParser.parse("<html><body>502 Bad Gateway</body></html>"))
        .isInstanceOf(KasiHolidayParser.InvalidResponseException.class)
        .hasMessage("특일 정보 응답이 JSON 이 아니다");
  }

  @Test
  void parse_array() {
    String json =
        response(
            "00",
            arrayOf(
                item("추석", 20270916, "Y"), item("설날", 20270207, "Y"), item("삼일절", 20270301, "Y")));

    List<Holiday> result = KasiHolidayParser.parse(json);

    assertThat(result)
        .containsExactly(
            new Holiday(LocalDate.of(2027, 2, 7), "설날", HolidayKind.PUBLIC),
            new Holiday(LocalDate.of(2027, 3, 1), "삼일절", HolidayKind.PUBLIC),
            new Holiday(LocalDate.of(2027, 9, 16), "추석", HolidayKind.PUBLIC));
  }

  @Test
  void parse_singleObject() {
    String json = response("00", "{\"item\":" + item("광복절", 20270815, "Y") + "}");

    assertThat(KasiHolidayParser.parse(json))
        .containsExactly(new Holiday(LocalDate.of(2027, 8, 15), "광복절", HolidayKind.PUBLIC));
  }

  @Test
  void parse_emptyItems() {
    assertThat(KasiHolidayParser.parse(response("00", "\"\""))).isEmpty();
  }

  @Test
  void parse_skipsNonHoliday() {
    String json = response("00", arrayOf(item("국군의 날", 20271001, "N"), item("개천절", 20271003, "Y")));

    assertThat(KasiHolidayParser.parse(json)).extracting(Holiday::name).containsExactly("개천절");
  }

  @Test
  void parse_renames() {
    String json =
        response("00", arrayOf(item("1월1일", 20270101, "Y"), item("기독탄신일", 20271225, "Y")));

    assertThat(KasiHolidayParser.parse(json))
        .extracting(Holiday::name)
        .containsExactly("신정", "성탄절");
  }

  @Test
  void parse_substituteGetsOriginalName() {
    String json =
        response(
            "00",
            arrayOf(
                item("설날", 20270206, "Y"),
                item("설날", 20270207, "Y"),
                item("설날", 20270208, "Y"),
                item("대체공휴일", 20270209, "Y")));

    List<Holiday> result = KasiHolidayParser.parse(json);

    assertThat(result.get(3))
        .isEqualTo(new Holiday(LocalDate.of(2027, 2, 9), "대체공휴일(설날)", HolidayKind.SUBSTITUTE));
  }

  /** 같은 날 공휴일이 둘이면 어느 쪽의 대체인지 알 수 없어 이름을 붙이지 않는다. */
  @Test
  void parse_substituteAmbiguousSameDayKeepsBareName() {
    String json =
        response(
            "00",
            arrayOf(
                item("어린이날", 20250505, "Y"),
                item("부처님오신날", 20250505, "Y"),
                item("대체공휴일", 20250506, "Y")));

    assertThat(KasiHolidayParser.parse(json).get(2))
        .isEqualTo(new Holiday(LocalDate.of(2025, 5, 6), "대체공휴일", HolidayKind.SUBSTITUTE));
  }

  /** totalCount 가 받은 항목 수보다 크면(한 쪽에 다 안 담김) 일부만 받은 것이라 실패로 본다. */
  @Test
  void parse_partialPageFails() {
    String json =
        "{\"response\":{\"header\":{\"resultCode\":\"00\",\"resultMsg\":\"X\"},\"body\":{\"items\":"
            + arrayOf(item("설날", 20270207, "Y"))
            + ",\"numOfRows\":1,\"pageNo\":1,\"totalCount\":20}}}";

    assertThatThrownBy(() -> KasiHolidayParser.parse(json))
        .isInstanceOf(KasiHolidayParser.InvalidResponseException.class)
        .hasMessageContaining("totalCount=20");
  }

  @Test
  void parse_substituteAlreadyNamed() {
    String json = response("00", arrayOf(item("대체공휴일(설날)", 20270209, "Y")));

    assertThat(KasiHolidayParser.parse(json))
        .containsExactly(
            new Holiday(LocalDate.of(2027, 2, 9), "대체공휴일(설날)", HolidayKind.SUBSTITUTE));
  }

  @Test
  void parse_substituteWithoutOriginalKeepsName() {
    String json = response("00", arrayOf(item("대체공휴일", 20270809, "Y")));

    assertThat(KasiHolidayParser.parse(json))
        .containsExactly(new Holiday(LocalDate.of(2027, 8, 9), "대체공휴일", HolidayKind.SUBSTITUTE));
  }

  @Test
  void parse_temporary() {
    String json = response("00", arrayOf(item("임시공휴일", 20270517, "Y")));

    assertThat(KasiHolidayParser.parse(json))
        .containsExactly(new Holiday(LocalDate.of(2027, 5, 17), "임시공휴일", HolidayKind.TEMPORARY));
  }

  @Test
  void parse_errorResultCode() {
    assertThatThrownBy(() -> KasiHolidayParser.parse(response("30", "\"\"")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("30");
  }

  @Test
  void parse_notJson() {
    assertThatThrownBy(() -> KasiHolidayParser.parse("<html>"))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
