package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;

import org.eclipse.angus.mail.iap.CommandFailedException;
import org.eclipse.angus.mail.iap.Response;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * 삭제의 사전 동기화가 보낸편지함 이름에 보낸 STATUS 의 NO 를 「메일함 없음」(정리)과 「확인 못 함」으로 가르는 규칙(WP-2625 5회차 /code-review
 * 1·2·4). 「없음」으로 잘못 보면 보낸편지함 메일 행을 모두 지우고, 「확인 못 함」으로만 보면 정말 사라진 폴더를 정리하지 못한다.
 */
class ImapStatusNoClassifierTest {

  /** 서버 응답 줄을 그대로 담은 NO(응답 객체 있음). */
  private static CommandFailedException no(String line) {
    return new CommandFailedException(new Response(line));
  }

  /** 응답 객체 없이 메시지만 있는 NO(getResponse() == null). */
  private static CommandFailedException noWithoutResponse(String message) {
    return new CommandFailedException(message);
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "A9 NO [NONEXISTENT] Unknown mailbox",
        "A9 NO [TRYCREATE] Mailbox missing",
        "A9 NO [ALERT] Folder not found",
        "A9 NO Mailbox could not be found",
        "A9 NO No such folder",
        "A9 NO Mailbox doesn't exist: Sent",
        "A9 NO Mailbox does not exist",
        "A9 NO The specified folder could not be found in the store.",
        // 리뷰 후속 /code-review: 메일함·폴더라는 말과 없다는 말 사이에 이름이 와도 「없음」
        "A9 NO Folder \"Sent\" not found",
        "A9 NO Mailbox Sent does not exist",
        "A9 NO Unknown mailbox",
        "A9 NO STATUS failed. No such mailbox."
      })
  void noMeaningMissingMailbox_isMissing(String line) {
    assertThat(ImapMailFetcher.noMeansNoSuchMailbox(no(line))).isTrue();
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "A9 NO [UNAVAILABLE] Mailbox is busy",
        "A9 NO [INUSE] mailbox does not exist yet in this session",
        "A9 NO [LIMIT] Too many commands",
        "A9 NO [SERVERBUG] No such mailbox (internal)",
        "A9 NO [OVERQUOTA] not found",
        "A9 NO [CONTACTADMIN] Mailbox not found",
        "A9 NO",
        "A9 NO [ALERT] Try again later",
        // 리뷰 후속(#2582): 메일함·폴더를 말하지 않는 「not found」·「not exist」는 일시 거절일 수 있어 「없음」이 아니다
        "A9 NO Backend not found, try again later",
        "A9 NO Proxy target does not exist, retry",
        "A9 NO Session not found",
        // 메일함을 말해도 다시 해 보라는 뜻이면 일시 거절 — 「cannot open mailbox」는 잠금·권한 실패에도 쓰인다
        "A9 NO Backend mailbox not found, try again later",
        "A9 NO Unknown mailbox server, retry",
        "A9 NO Cannot open mailbox: lock timeout",
        "A9 NO Cannot open mailbox Sent"
      })
  void transientOrUnexplainedNo_isNotMissing(String line) {
    assertThat(ImapMailFetcher.noMeansNoSuchMailbox(no(line))).isFalse();
  }

  @Test
  void responseMissing_readsCodeFromMessage_nonexistent_isMissing() {
    // /code-review 2: 응답 객체가 없어 메시지로 판정할 때도 태그·NO 접두와 상관없이 응답 코드를 찾는다
    assertThat(
            ImapMailFetcher.noMeansNoSuchMailbox(
                noWithoutResponse("A9 NO [NONEXISTENT] Unknown mailbox")))
        .isTrue();
  }

  @Test
  void responseMissing_transientCodeInMessage_isNotMissing_evenIfTextSaysMissing() {
    assertThat(
            ImapMailFetcher.noMeansNoSuchMailbox(
                noWithoutResponse("* NO [UNAVAILABLE] mailbox does not exist on this replica")))
        .isFalse();
  }

  @Test
  void uncheckedException_doesNotCarryServerText_onlyCode() {
    // /code-review 4: 서버 원문은 로그에만 — 예외 메시지는 고정 문구와 응답 코드만
    var e =
        ImapMailFetcher.statusNoUnchecked(no("A9 NO [UNAVAILABLE] secret-host-42.internal busy"));

    assertThat(e.getMessage()).doesNotContain("secret-host-42").contains("UNAVAILABLE");
  }
}
