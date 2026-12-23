package com.workplace.drive.m365;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.service.SharePointTokenService;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/** SharePointTokenCall 단위 테스트 — 쓰기 호출이 쓰기 토큰을 쓰고 401 에 한 번만 다시 시도하는지 확인한다(WP-3310). */
class SharePointTokenCallTest {

  private final SharePointTokenService tokens = mock(SharePointTokenService.class);
  private final SharePointTokenCall call = new SharePointTokenCall(tokens);

  @Test
  void callWrite_retriesOnceWithFreshWriteTokenOn401() {
    when(tokens.getWriteAccessToken(1L, 10L)).thenReturn("old", "new");
    List<String> used = new ArrayList<>();

    String result =
        call.callWrite(
            1L,
            10L,
            token -> {
              used.add(token);
              if (token.equals("old")) {
                throw new GraphHttpException(401, "InvalidAuthenticationToken");
              }
              return "ok";
            });

    assertThat(result).isEqualTo("ok");
    assertThat(used).containsExactly("old", "new");
    verify(tokens).evict(10L);
    verify(tokens, never()).getAccessToken(1L, 10L);
  }
}
