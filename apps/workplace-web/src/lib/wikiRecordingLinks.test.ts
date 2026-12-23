// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'

import { parseRecordingLink } from './wikiRecordingLinks'

// 회의록의 근거 링크 해석(WP-3234) — 어느 주소가 녹음의 어느 시각인지, 무엇을 근거 링크로 보지 않는지 본다.
// 앱 호스트는 jsdom 의 지금 호스트(window.location.hostname)다.

const HERE = window.location.origin
const at = (recordingId: number, atMs: number) => ({ recordingId, atMs })

describe('parseRecordingLink', () => {
  it.each([
    ['상대 주소의 t 는 초 → 밀리초', '/wiki/recordings/7?t=1122', at(7, 1_122_000)],
    ['우리 호스트의 절대 주소', `${HERE}/wiki/recordings/7?t=1122`, at(7, 1_122_000)],
    ['t 가 없으면 0', '/wiki/recordings/7', at(7, 0)],
    ['t 가 숫자가 아니면 0', '/wiki/recordings/7?t=abc', at(7, 0)],
    ['t 가 음수면 0', '/wiki/recordings/7?t=-5', at(7, 0)],
    ['다른 사이트 주소', 'https://example.com/wiki/recordings/7?t=1', null],
    ['프로토콜 상대 주소', '//example.com/wiki/recordings/7', null],
    ['역슬래시로 다른 호스트가 되는 주소', '/\\example.com/wiki/recordings/7', null],
    ['http(s) 가 아닌 주소', `ftp://${window.location.hostname}/wiki/recordings/7`, null],
    ['id 0', '/wiki/recordings/0', null],
    ['숫자가 아닌 id', '/wiki/recordings/7a', null],
    ['안전 정수를 넘는 id', '/wiki/recordings/9007199254740993', null],
    ['id 없음', '/wiki/recordings', null],
    ['더 긴 경로', '/wiki/recordings/7/x', null],
    ['다른 노트 주소', '/wiki/open/7', null],
    ['주소가 아닌 글자', 'wiki/recordings/7', null],
  ])('%s', (_name, href, expected) => {
    expect(parseRecordingLink(href)).toEqual(expected)
  })
})
