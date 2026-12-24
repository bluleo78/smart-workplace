package com.workplace.drive.m365;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.workplace.drive.m365.dto.AccountLibraries;
import com.workplace.drive.m365.dto.Library;
import com.workplace.drive.m365.dto.TeamLibraries;
import com.workplace.mail.outbound.GraphStubServer;
import com.workplace.mail.repository.EmailAccountRepository.GraphAccountRef;
import com.workplace.mail.service.SharePointTokenService;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** Graph 조회 하나가 응답 없이 멈춰도 라이브러리 목록이 끝나는지(WP-3441) — 실제 클라이언트와 로컬 서버로 확인한다. */
class SharePointLibraryStalledGraphTest {

  private static final long USER_ID = 1L;

  private static final long ACCOUNT_ID = 10L;

  /** 시험용 제한 시간 — 운영값을 기다리지 않되, 부하가 높은 기계에서 정상 응답은 끊지 않을 만큼. */
  private static final Duration READ_TIMEOUT = Duration.ofSeconds(1);

  /** 제한 시간이 없으면 끝나지 않는 조회를 여기서 실패시킨다. */
  private static final Duration DEADLINE = Duration.ofSeconds(10);

  private final GraphStubServer graph = new GraphStubServer(READ_TIMEOUT);

  @AfterEach
  void closeServer() {
    graph.close();
  }

  @Test
  @DisplayName("한 팀의 라이브러리 조회가 멈추면 그 팀만 비우고 나머지를 보인다")
  void stalled_team_is_skipped_and_others_are_listed() {
    graph.json("/me/drive", drive("od"));
    graph.json("/me/joinedTeams", "{\"value\":[{\"id\":\"t1\"},{\"id\":\"t2\"},{\"id\":\"t3\"}]}");
    graph.json("/groups/t1/drives", drives("d1"));
    graph.stall("/groups/t2/drives");
    graph.json("/groups/t3/drives", drives("d3"));
    graph.json("/me/followedSites", "{\"value\":[{\"id\":\"s1\"}]}");
    graph.json("/sites/s1/drives", drives("ds"));

    AccountLibraries account = list();

    assertThat(account.status()).isEqualTo(SharePointLibraryService.STATUS_OK);
    assertThat(account.oneDrive().driveId()).isEqualTo("od");
    assertThat(account.teams()).extracting(TeamLibraries::id).containsExactly("t1", "t2", "t3");
    assertThat(account.teams().get(0).libraries())
        .extracting(Library::driveId)
        .containsExactly("d1");
    assertThat(account.teams().get(1).libraries()).isEmpty();
    assertThat(account.teams().get(2).libraries())
        .extracting(Library::driveId)
        .containsExactly("d3");
    assertThat(account.sites())
        .singleElement()
        .satisfies(
            s -> assertThat(s.libraries()).extracting(Library::driveId).containsExactly("ds"));
  }

  @Test
  @DisplayName("팀 목록 조회가 멈추면 ERROR 로 끝나고 OneDrive 와 사이트는 남는다")
  void stalled_team_list_ends_with_error_status() {
    graph.json("/me/drive", drive("od"));
    graph.stall("/me/joinedTeams");
    graph.json("/me/followedSites", "{\"value\":[{\"id\":\"s1\"}]}");
    graph.json("/sites/s1/drives", drives("ds"));

    AccountLibraries account = list();

    assertThat(account.status()).isEqualTo(SharePointLibraryService.STATUS_ERROR);
    assertThat(account.oneDrive().driveId()).isEqualTo("od");
    assertThat(account.teams()).isEmpty();
    assertThat(account.sites())
        .singleElement()
        .satisfies(
            s -> assertThat(s.libraries()).extracting(Library::driveId).containsExactly("ds"));
  }

  /** 계정 하나(토큰 고정)인 사용자의 목록을 제한 안에 읽어 그 계정 결과를 돌려준다. */
  private AccountLibraries list() {
    SharePointTokenService tokens = mock(SharePointTokenService.class);
    when(tokens.listAccounts(USER_ID))
        .thenReturn(List.of(new GraphAccountRef(ACCOUNT_ID, "a@example.com")));
    when(tokens.getAccessToken(USER_ID, ACCOUNT_ID)).thenReturn("sp-token");
    SharePointLibraryService service =
        new SharePointLibraryService(tokens, new SharePointTokenCall(tokens), graph.client());

    return assertTimeoutPreemptively(DEADLINE, () -> service.list(USER_ID)).accounts().get(0);
  }

  /** drive 한 개의 JSON. */
  private static String drive(String id) {
    return "{\"id\":\"" + id + "\",\"name\":\"Documents\",\"webUrl\":\"https://x/" + id + "\"}";
  }

  /** 라이브러리 하나짜리 drives 응답. */
  private static String drives(String id) {
    return "{\"value\":[" + drive(id) + "]}";
  }
}
