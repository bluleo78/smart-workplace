package com.workplace.mail.util;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** 받은 메일 첨부의 보이는 이름 규칙(WP-3474). */
class MailAttachmentNamesTest {

  @Test
  void 확장자를_뒤집어_보이게_하는_문자는_밑줄로_바꾼다() {
    assertThat(MailAttachmentNames.display("invoice\u202Efdp.exe")).isEqualTo("invoice_fdp.exe");
  }

  @Test
  void 경로_구분자와_줄바꿈은_밑줄로_바꾼다() {
    assertThat(MailAttachmentNames.display("a/b\n.pdf")).isEqualTo("a_b_.pdf");
  }

  @Test
  void 이름으로_쓸_글자가_없으면_null() {
    assertThat(MailAttachmentNames.display(null)).isNull();
    assertThat(MailAttachmentNames.display(" ")).isNull();
    assertThat(MailAttachmentNames.display("\u200B")).isNull();
    assertThat(MailAttachmentNames.display("..")).isNull();
  }

  @Test
  void 정상_이름은_그대로다() {
    assertThat(MailAttachmentNames.display("보고서.pdf")).isEqualTo("보고서.pdf");
  }

  @Test
  void 긴_이름은_확장자를_살려_255자로_줄인다() {
    assertThat(MailAttachmentNames.display("a".repeat(300) + ".exe")).hasSize(255).endsWith(".exe");
  }
}
