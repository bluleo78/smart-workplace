package com.workplace.mail.util;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.mail.dto.EmailAttachmentMeta;
import java.text.Normalizer;
import java.util.List;
import org.junit.jupiter.api.Test;

/** 본문 cid: 참조와 첨부의 매칭 — 첨부 이름이 정리돼 와도 이름으로 찾아야 한다(WP-3474). 웹 mailInlineImages.test.ts 와 같은 사례. */
class MailInlineImagesTest {

  /** 이미지 첨부 하나(크기는 인라인 상한 아래). */
  private static EmailAttachmentMeta image(long id, String filename, String contentId) {
    return new EmailAttachmentMeta(id, filename, "image/png", 10, contentId);
  }

  @Test
  void 금지_문자를_정리한_이름으로도_찾는다() {
    List<EmailAttachmentMeta> list = List.of(image(1, "img_1.png", null));

    assertThat(MailInlineImages.inlinedIds(List.of("img/1.png"), list)).containsExactly(1L);
    assertThat(MailInlineImages.inlinedIds(List.of("img/1.png@01D"), list)).containsExactly(1L);
    assertThat(MailInlineImages.inlinedIds(List.of("other.png"), list)).isEmpty();
  }

  @Test
  void 양방향_제어_문자가_든_cid_는_정리한_이름을_찾는다() {
    List<EmailAttachmentMeta> list = List.of(image(1, "a_b.png", null));

    assertThat(MailInlineImages.inlinedIds(List.of("a\u202Eb.png"), list)).containsExactly(1L);
  }

  @Test
  void NFD_cid_는_NFC_이름을_찾는다() {
    String nfc = Normalizer.normalize("사진.png", Normalizer.Form.NFC);
    String nfd = Normalizer.normalize(nfc, Normalizer.Form.NFD);

    assertThat(MailInlineImages.inlinedIds(List.of(nfd), List.of(image(1, nfc, null))))
        .containsExactly(1L);
  }

  @Test
  void Content_ID_일치가_정리한_이름_일치보다_앞선다() {
    List<EmailAttachmentMeta> list =
        List.of(image(1, "img_1.png", null), image(2, "y.png", "<img/1.png>"));

    assertThat(MailInlineImages.inlinedIds(List.of("img/1.png"), list)).containsExactly(2L);
  }

  @Test
  void 이름으로_쓸_글자가_없는_cid_는_이름_없는_첨부와_맞지_않는다() {
    List<EmailAttachmentMeta> list = List.of(image(1, null, null), image(2, "", null));

    assertThat(MailInlineImages.inlinedIds(List.of("%20", "@01D", "\u200B"), list)).isEmpty();
  }

  @Test
  void 파일명과_골뱅이_앞부분_일치는_그대로고_이미지가_아니거나_큰_첨부는_뺀다() {
    List<EmailAttachmentMeta> list =
        List.of(
            image(1, "Logo.png", null),
            image(2, "image001.png", null),
            new EmailAttachmentMeta(3L, "a.pdf", "application/pdf", 10, null),
            new EmailAttachmentMeta(
                4L, "big.png", "image/png", MailInlineImages.MAX_INLINE_BYTES + 1, null));

    assertThat(
            MailInlineImages.inlinedIds(
                List.of("logo.png", "image001.png@01D9.C3", "a.pdf", "big.png"), list))
        .containsExactly(1L, 2L);
  }

  @Test
  void 정리한_이름이_같은_첨부가_여럿이면_다른_cid_가_가져간_첨부를_건너뛴다() {
    List<EmailAttachmentMeta> twins =
        List.of(image(1, "img_1.png", null), image(2, "img_1.png", null));

    assertThat(MailInlineImages.inlinedIds(List.of("img/1.png", "img_1.png"), twins))
        .containsExactlyInAnyOrder(1L, 2L);
    // 남은 첨부가 없으면 앞의 첨부를 함께 가리킨다
    assertThat(MailInlineImages.inlinedIds(List.of("img/1.png", "img_1.png", "img\\1.png"), twins))
        .containsExactlyInAnyOrder(1L, 2L);
    // 참조가 하나면 나머지 첨부는 목록에 남는다
    assertThat(MailInlineImages.inlinedIds(List.of("img/1.png"), twins)).containsExactly(1L);
  }

  @Test
  void Content_ID_로_맞은_첨부는_본문에서_뒤에_나와도_먼저_가져간_것으로_본다() {
    List<EmailAttachmentMeta> list =
        List.of(image(1, "img_1.png", "<x@y>"), image(2, "img_1.png", null));

    assertThat(MailInlineImages.inlinedIds(List.of("img/1.png", "x@y"), list))
        .containsExactlyInAnyOrder(1L, 2L);
  }

  /** WP-1522 — 같은 그림을 두 표기로 가리키는 메일은 첨부가 하나라 그대로 함께 가리킨다. */
  @Test
  void 골뱅이_표기만_다른_두_cid_는_한_첨부를_함께_가리킨다() {
    List<EmailAttachmentMeta> list =
        List.of(image(1, "image001.png", null), image(2, "photo.png", null));

    assertThat(MailInlineImages.inlinedIds(List.of("image001.png@01D9", "image001.png"), list))
        .containsExactly(1L);
    // 같은 이름의 다른 첨부가 따로 있어도 그것은 첨부 목록에 남는다 — 참조 순서와 상관없다
    List<EmailAttachmentMeta> extra =
        List.of(image(1, "image001.png", null), image(2, "image001.png", null));
    assertThat(MailInlineImages.inlinedIds(List.of("image001.png@01D9", "image001.png"), extra))
        .containsExactly(1L);
    assertThat(MailInlineImages.inlinedIds(List.of("image001.png", "image001.png@01D9"), extra))
        .containsExactly(1L);
    // 「@」 뒤가 서로 다르면 다른 그림이다
    assertThat(MailInlineImages.inlinedIds(List.of("image001.png@a", "image001.png@b"), extra))
        .containsExactlyInAnyOrder(1L, 2L);
  }

  @Test
  void 길이_상한을_넘는_cid_는_잘린_첨부_이름을_찾는다() {
    String cid = "a".repeat(300) + ".png";
    List<EmailAttachmentMeta> list = List.of(image(1, "a".repeat(251) + ".png", null));

    assertThat(MailInlineImages.inlinedIds(List.of(cid), list)).containsExactly(1L);
    assertThat(MailInlineImages.inlinedIds(List.of(cid + "@01D"), list)).containsExactly(1L);
  }
}
