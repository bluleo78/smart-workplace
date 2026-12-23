package com.workplace.contacts;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.contacts.repository.ContactCursorCodec;
import org.junit.jupiter.api.Test;

/** 커서 round-trip 및 깨진 입력 방어. */
class ContactCursorCodecTest {

  @Test
  void roundTrip_preservesNameTypeId() {
    String c = ContactCursorCodec.encode("김철수", "MEMBER", 42L);
    ContactCursorCodec.Decoded d = ContactCursorCodec.decode(c);
    assertThat(d).isNotNull();
    assertThat(d.name()).isEqualTo("김철수");
    assertThat(d.type()).isEqualTo("MEMBER");
    assertThat(d.id()).isEqualTo(42L);
  }

  @Test
  void roundTrip_nameWithColonAndSpaces() {
    String c = ContactCursorCodec.encode("A: B (corp)", "EXTERNAL", 7L);
    ContactCursorCodec.Decoded d = ContactCursorCodec.decode(c);
    assertThat(d.name()).isEqualTo("A: B (corp)");
    assertThat(d.type()).isEqualTo("EXTERNAL");
    assertThat(d.id()).isEqualTo(7L);
  }

  @Test
  void decode_blankOrGarbage_returnsNull() {
    assertThat(ContactCursorCodec.decode(null)).isNull();
    assertThat(ContactCursorCodec.decode("")).isNull();
    assertThat(ContactCursorCodec.decode("!!!not-base64!!!")).isNull();
  }

  @Test
  void organizationCursor_roundTrip() {
    String c = ContactCursorCodec.encodeOrganization("(주)가, 나", "김철수", "EXTERNAL", 5L);
    ContactCursorCodec.Decoded d = ContactCursorCodec.decodeOrganization(c);
    assertThat(d).isNotNull();
    assertThat(d.organization()).isEqualTo("(주)가, 나");
    assertThat(d.name()).isEqualTo("김철수");
    assertThat(d.type()).isEqualTo("EXTERNAL");
    assertThat(d.id()).isEqualTo(5L);
  }

  /** 소속 없음은 빈 문자열로 담는다("null" 글자가 되면 안 된다). */
  @Test
  void organizationCursor_nullOrganizationBecomesEmpty() {
    String c = ContactCursorCodec.encodeOrganization(null, "a", "EXTERNAL", 1L);
    assertThat(ContactCursorCodec.decodeOrganization(c).organization()).isEmpty();
  }

  /** 정렬 방식이 다른 커서는 어느 쪽으로도 읽지 않는다. */
  @Test
  void cursorsOfTheOtherSort_areIgnored() {
    String byName = ContactCursorCodec.encode("a", "EXTERNAL", 1L);
    String byOrg = ContactCursorCodec.encodeOrganization("o", "a", "EXTERNAL", 1L);
    assertThat(ContactCursorCodec.decodeOrganization(byName)).isNull();
    assertThat(ContactCursorCodec.decode(byOrg)).isNull();
  }
}
