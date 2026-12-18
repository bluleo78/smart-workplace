package com.workplace.drive.m365;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2992 Microsoft 앱(Entra) 설정이 비어 있는 서버의 라이브러리 목록 응답 — configured=false 로 알려 화면이 「Microsoft 365」
 * 묶음(연결 단추 포함)을 숨기게 한다. 설정된 서버(configured=true)는 {@link M365DriveLibrariesIntegrationTest} 가 고정한다.
 */
@Transactional
@TestPropertySource(
    properties = {
      "workplace.mail.m365.client-id=",
      "workplace.mail.m365.tenant-id=",
      "workplace.mail.m365.client-secret="
    })
class M365DriveLibrariesNotConfiguredIntegrationTest extends ExternalClientMockedTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;

  @Test
  void unconfigured_app_reports_configured_false() throws Exception {
    long user = TestFixtures.createHuman(dsl);

    mvc.perform(
            get("/api/v1/drive/m365/libraries")
                .with(
                    authentication(new UsernamePasswordAuthenticationToken(user, null, List.of()))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.configured").value(false))
        .andExpect(jsonPath("$.connected").value(false))
        .andExpect(jsonPath("$.accounts.length()").value(0));
  }
}
