package com.workplace.calendar.outbound;

import com.workplace.calendar.dto.Holiday;
import com.workplace.calendar.dto.HolidayKind;
import com.workplace.global.json.JsonMappers;
import com.workplace.global.util.Texts;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * 한국천문연구원(KASI) 특일 정보 {@code getRestDeInfo} 응답 JSON 을 공휴일 목록으로 바꾸는 순수 함수 모음.
 *
 * <p>왜 따로 두나: 응답 모양이 느슨하다. 그 해 공휴일이 1건이면 {@code item} 이 배열이 아니라 객체 하나로 오고, 0건이면 {@code items} 가 빈
 * 문자열("")이다. 또 대체공휴일은 이름이 그냥 "대체공휴일"로 와서 어느 공휴일의 대체인지 알 수 없다. 이런 모양 차이를 네트워크·DB 와 분리해 한 곳에서 흡수하고 단위
 * 테스트로 고정한다.
 */
public final class KasiHolidayParser {

  private static final JsonMapper MAPPER = JsonMappers.JACKSON2;
  private static final DateTimeFormatter LOCDATE = DateTimeFormatter.BASIC_ISO_DATE;

  /** 이름이 정확히 이 값이면 원래 공휴일 이름을 붙여 보강한다. */
  private static final String BARE_SUBSTITUTE = "대체공휴일";

  /** 대체공휴일이 원래 공휴일을 찾아 거슬러 올라가는 최대 일수. */
  private static final int SUBSTITUTE_LOOKBACK_DAYS = 3;

  /**
   * XML 응답의 원인 코드 — 포털 오류(OpenAPI_ServiceResponse)의 returnReasonCode, {@code _type=json} 이 무시된 특일
   * 정보 XML(response)의 resultCode. 숫자만 받아 본문 내용이 섞이지 않게 한다.
   */
  private static final Pattern XML_CODE =
      Pattern.compile("<(returnReasonCode|resultCode)>\\s*(\\d{1,4})\\s*</\\1>");

  private KasiHolidayParser() {}

  /**
   * 응답 모양이 다르거나 오류 코드일 때 던진다. 메시지는 이 클래스가 만든 고정 문구와 resultCode·건수뿐이라(응답 본문·URL·서비스 키 없음) 갱신 실패 로그에
   * 그대로 남겨도 된다 — 키 만료·호출 한도 초과(resultCode)를 운영자가 가려 볼 수 있게.
   */
  public static final class InvalidResponseException extends IllegalArgumentException {
    InvalidResponseException(String message) {
      super(message);
    }
  }

  /**
   * 응답 JSON 전체를 읽어 공휴일(isHoliday="Y")만 날짜·이름 순으로 돌려준다.
   *
   * @param json 응답 본문 전체
   * @return 날짜·이름 순 공휴일 목록(0건이면 빈 목록)
   * @throws IllegalArgumentException JSON 이 아니거나 모양이 다르거나 resultCode 가 "00" 이 아닐 때. 메시지에는
   *     resultCode 외에 응답 내용을 담지 않는다.
   */
  public static List<Holiday> parse(String json) {
    // 앞뒤의 공백·BOM(U+FEFF) 등 보이지 않는 글자를 떼어(공용 규칙 Texts) BOM 붙은 XML 오류도 알아보게 한다.
    String body = Texts.stripInvisibleToNull(json);
    if (body == null) {
      throw new InvalidResponseException("특일 정보 응답 본문이 비어 있다");
    }
    // 공공데이터포털은 키 미등록·만료·한도 초과를 HTTP 200 + XML 로 준다. 본문·서비스 키는 메시지에 넣지 않고 원인 코드 숫자만 남긴다.
    // 코드가 없는 마크업(게이트웨이 HTML 등)은 XML 오류라 단정하지 않고 JSON 이 아니라고만 한다.
    if (body.startsWith("<")) {
      Matcher m = XML_CODE.matcher(body);
      throw new InvalidResponseException(
          m.find()
              ? "특일 정보 응답이 JSON 이 아닌 XML 오류다 " + m.group(1) + "=" + m.group(2)
              : "특일 정보 응답이 JSON 이 아니다");
    }
    JsonNode root;
    try {
      root = MAPPER.readTree(body);
    } catch (JacksonException | NullPointerException e) {
      // 원인 예외 메시지에 본문이 섞일 수 있어 담지 않는다.
      throw new InvalidResponseException("특일 정보 응답이 JSON 이 아니다");
    }
    JsonNode response = root.path("response");
    if (!response.isObject()) {
      throw new InvalidResponseException("특일 정보 응답에 response 가 없다");
    }
    String resultCode = response.path("header").path("resultCode").asString("");
    if (!"00".equals(resultCode)) {
      throw new InvalidResponseException("특일 정보 응답 오류 resultCode=" + resultCode);
    }

    List<JsonNode> items = itemNodes(response.path("body").path("items"));
    // 한 쪽(numOfRows)에 다 담기지 않은 응답이면 일부만 받은 것이다 — 그대로 쓰면 그 해 나머지 공휴일이 지워지므로 실패로 본다.
    int totalCount = response.path("body").path("totalCount").asInt(items.size());
    if (totalCount > items.size()) {
      throw new InvalidResponseException(
          "특일 정보 응답이 일부만 왔다 totalCount=" + totalCount + " items=" + items.size());
    }
    List<Holiday> raw = new ArrayList<>();
    for (JsonNode item : items) {
      if (!"Y".equals(item.path("isHoliday").asString(""))) {
        continue;
      }
      raw.add(toHoliday(item));
    }
    raw.sort(Comparator.comparing(Holiday::date).thenComparing(Holiday::name));
    return completeSubstituteNames(raw);
  }

  /** {@code items.item} 을 배열·객체 하나·빈 문자열 어느 모양이든 노드 목록으로 편다. */
  private static List<JsonNode> itemNodes(JsonNode items) {
    List<JsonNode> out = new ArrayList<>();
    JsonNode item = items.path("item");
    if (item.isArray()) {
      item.forEach(out::add);
    } else if (item.isObject()) {
      out.add(item);
    }
    return out;
  }

  /** 항목 하나를 이름 보정·종류 판정을 거쳐 {@link Holiday} 로 만든다. */
  private static Holiday toHoliday(JsonNode item) {
    LocalDate date;
    try {
      date = LocalDate.parse(item.path("locdate").asString(""), LOCDATE);
    } catch (RuntimeException e) {
      throw new InvalidResponseException("특일 정보 항목의 locdate 형식이 다르다");
    }
    String name = renameKnown(item.path("dateName").asString("").strip());
    if (name.isEmpty()) {
      throw new InvalidResponseException("특일 정보 항목에 dateName 이 없다");
    }
    return new Holiday(date, name, kindOf(name));
  }

  /** 응답의 표기를 앱에서 쓰는 이름으로 바꾼다(1월1일 → 신정, 기독탄신일 → 성탄절). */
  private static String renameKnown(String name) {
    return switch (name) {
      case "1월1일" -> "신정";
      case "기독탄신일" -> "성탄절";
      default -> name;
    };
  }

  /** 이름으로 종류를 판정한다. 「대체」로 시작하면 대체, 「임시공휴일」을 포함하면 임시, 그 밖은 법정. */
  private static HolidayKind kindOf(String name) {
    if (name.startsWith("대체")) {
      return HolidayKind.SUBSTITUTE;
    }
    if (name.contains("임시공휴일")) {
      return HolidayKind.TEMPORARY;
    }
    return HolidayKind.PUBLIC;
  }

  /**
   * 이름이 정확히 "대체공휴일"인 항목에 원래 공휴일 이름을 붙인다("대체공휴일(설날)").
   *
   * <p>같은 응답에서 그 날짜 이전 {@value #SUBSTITUTE_LOOKBACK_DAYS}일 안의 가장 가까운 비대체 공휴일 이름을 쓴다. 찾지 못하면 그대로 둔다.
   *
   * <p>가장 가까운 날짜에 공휴일이 둘 이상이면(예: 같은 날 어린이날·부처님오신날) 어느 쪽의 대체인지 알 수 없어 이름을 붙이지 않는다.
   *
   * <p>한계: 3일 안에서 가장 가까운 앞선 날짜를 고르므로 앞선 공휴일이 서로 다른 날에 둘 이상이면(예: 일요일 어린이날 + 월요일 부처님오신날) 실제 원래 공휴일과
   * 다른 이름이 붙을 수 있다. 동작은 의도적으로 단순하게 두었다.
   */
  private static List<Holiday> completeSubstituteNames(List<Holiday> sorted) {
    List<Holiday> out = new ArrayList<>(sorted.size());
    for (Holiday h : sorted) {
      if (!BARE_SUBSTITUTE.equals(h.name())) {
        out.add(h);
        continue;
      }
      LocalDate earliest = h.date().minusDays(SUBSTITUTE_LOOKBACK_DAYS);
      // 3일 안의 앞선 비대체 공휴일 중 가장 가까운 날짜의 이름들 — 하나일 때만 원래 공휴일로 본다.
      List<Holiday> candidates =
          sorted.stream()
              .filter(o -> o.kind() != HolidayKind.SUBSTITUTE)
              .filter(o -> !o.date().isBefore(earliest) && o.date().isBefore(h.date()))
              .toList();
      LocalDate nearest =
          candidates.stream().map(Holiday::date).max(Comparator.naturalOrder()).orElse(null);
      List<String> onNearest =
          candidates.stream().filter(o -> o.date().equals(nearest)).map(Holiday::name).toList();
      String original = onNearest.size() == 1 ? onNearest.get(0) : null;
      String name = original == null ? h.name() : BARE_SUBSTITUTE + "(" + original + ")";
      out.add(new Holiday(h.date(), name, h.kind()));
    }
    return out;
  }
}
