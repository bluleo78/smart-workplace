# workplace-stt

사내 Mac 에서 도는 음성 변환 서버. workplace-api 가 회의 녹음을 보내면 발화 목록(시각·화자·글)으로 돌려준다. 변환은 whispermlx(Apple Silicon)로 하고, 한 번에 하나씩 처리한다. 서버가 다시 떠도 처리 중이던 작업을 이어서 한다.

## 규격

기본 주소 `127.0.0.1:6100`. 모든 요청에 `Authorization: Bearer {키}` 가 필요하다(`GET /healthz` 는 제외).

- `POST /v1/jobs?language=ko&speakers=3` — 헤더 `Idempotency-Key`, 본문은 소리 파일. 202 `{"id"}`. 같은 키를 다시 보내면 같은 id(그 작업이 실패했거나 결과를 잃었으면 새 작업). 상한 초과는 413, 빈 본문은 400, Whisper 가 모르는 언어 코드는 422 `UNSUPPORTED_LANGUAGE`.
- `GET /v1/jobs/{id}` — `{"status":"queued|running|done|failed","diarized":true,"utterances":[{"startMs","endMs","speaker":1,"text"}],"error":{"code","retryable"}}`. 없으면 404. 실패 코드: `NOT_AUDIO`·`ENGINE_CRASHED`(재시도 불가), `ENGINE_ERROR`(재시도 가능 — 결과 파일을 잃은 경우 포함).
- `DELETE /v1/jobs/{id}` — 204. 처리 중이어도 지우며, 끝난 뒤 되살아나지 않는다.

화자 구분 토큰이 없으면 `diarized:false`(화자 없이 글만). 서버는 뜰 때 변환 모델을 먼저 올린다 — whispermlx 가 없거나 `STT_MODEL` 이 잘못됐으면 뜨지 않고 끝난다(로그 확인, launchd 는 60초 간격으로 다시 띄운다). 기본 정렬 모델이 없는 언어는 정렬 없이 구간 시각으로 돌려준다. 회의 내용(전문·소리)은 로그에 남기지 않고 id 만 남긴다.

## 설치(사내 Mac, Apple Silicon)

선행: `brew install uv ffmpeg`.

```bash
cd apps/workplace-stt
./install.sh
```

하는 일: 의존성 설치 → 모델 내려받기 → `~/.config/genia-stt/env` 만들기(없을 때만, 키는 무작위로 생성, 권한 600) → LaunchAgent(`kr.iacloud.genia-stt`) 등록 → `/healthz` 확인. 다시 실행해도 키는 그대로다. 로그는 `~/Library/Logs/genia-stt.log`.

### 잠자기 끄기

서버가 자는 Mac 에서는 요청을 못 받는다. 전원에 연결된 채로 시스템·디스크는 안 자고 디스플레이만 잠들게 한다.

```bash
sudo pmset -a sleep 0 disksleep 0
```

### 키 보기·바꾸기

- 보기: `grep STT_API_KEY ~/.config/genia-stt/env` (화면·채팅·이슈에 붙여 넣지 않는다)
- 바꾸기: 파일의 `STT_API_KEY=` 값을 새 값(`openssl rand -hex 32`)으로 고치고 `launchctl kickstart -k gui/$(id -u)/kr.iacloud.genia-stt`. 그다음 api 쪽 키도 같은 값으로 바꾼다. 이 파일은 `run.sh` 가 셸로 읽으므로(source) 값은 `STT_API_KEY='...'` 처럼 작은따옴표로 감싸고(`write_env.sh` 가 그렇게 쓴다), 공백이 든 경로도 반드시 따옴표 안에 둔다.

## 연결

서버는 `127.0.0.1` 만 듣는다. 다른 기계(api)가 부르려면 둘 중 하나를 쓴다.

- HTTPS 프록시: Mac 에서 Caddy 로 감싼다. 예(`Caddyfile`): `stt.example.internal { reverse_proxy 127.0.0.1:6100 }`
- VPN: 같은 VPN 안에서 프록시 주소로 부른다.

workplace-api 쪽 설정(환경 변수):

| 변수 | 값 |
| --- | --- |
| `WIKI_STT_TYPE` | `http`(`none` 은 끔, `fake` 는 시험용) |
| `WIKI_STT_BASE_URL` | 프록시 주소. 예 `https://stt.example.internal` |
| `WIKI_STT_API_KEY` | 위 `STT_API_KEY` 와 같은 값 |

## 서버 환경 변수

`STT_API_KEY`(필수) · `STT_ENGINE`(`whispermlx`|`fake`, 기본 whispermlx) · `STT_MODEL`(기본 `large-v3-turbo`) · `STT_DATA_DIR`(기본 `./data`) · `STT_HF_TOKEN`(화자 구분) · `STT_JOB_TTL_HOURS`(기본 24) · `STT_MAX_BYTES`(기본 1 GiB).

## 화자 구분 토큰

화자 구분은 pyannote 모델을 쓴다. Hugging Face 계정에서 pyannote 모델(`pyannote/speaker-diarization-community-1` 등 whispermlx 가 안내하는 모델) 약관에 동의하고 읽기 토큰을 만든 뒤, `~/.config/genia-stt/env` 의 `STT_HF_TOKEN=` 에 적고 서버를 다시 띄운다. 토큰이 없으면 `diarized:false` 로 글만 돌려준다.

## 비교 시험

```bash
cd apps/workplace-stt
uv run python scripts/compare.py 회의.m4a --speakers 3
```

`~/stt-compare/회의.m4a.whispermlx.txt`(줄마다 `[HH:MM:SS] 화자 N: 글`)와 `.json`(걸린 시간·최대 메모리·발화 수)이 생긴다. 옵션: `--out` `--model` `--language` `--speakers` `--engine whispermlx|fake`. 전문은 화면에 출력하지 않는다.

같은 녹음을 CLOVA 에도 돌려 두 전문을 나란히 놓고 고유명사·숫자·화자 나눔을 본다. **녹음과 전문은 저장소·이슈에 올리지 않는다**(결과 폴더가 저장소 밖인 이유).

### 1시간 녹음 시간과 임베딩 응답 시간

1. 1시간짜리 녹음으로 `compare.py` 를 돌려 `seconds` 를 본다.
2. 변환이 도는 동안 같은 Mac 의 Ollama 임베딩 응답 시간을 잰다. 예: 다른 터미널에서 `time curl -s localhost:11434/api/embed -d '{"model":"<임베딩 모델>","input":"시험"}'` 를 몇 번 반복한다. 변환 전·중 시간을 비교해 같은 기계를 함께 쓸 수 있는지 판단한다.

## 개발·테스트

Linux 등에서는 가짜 변환기로 돈다.

```bash
cd apps/workplace-stt
uv run pytest -q
STT_API_KEY=dev STT_ENGINE=fake uv run uvicorn app.main:app --port 6100
```

## Mac 에서 확인하지 못한 것

이 서버는 Linux 에서 개발해 아래는 실제 Mac 에서 확인하지 못했다. 설치 때 먼저 점검한다.

- `install.sh`·`run.sh`·LaunchAgent 등록과 재시작 동작
- whispermlx 의 실제 호출(모델 적재, 정렬, 화자 구분 API 이름·인자)과 변환 품질·속도
- 최대 메모리 측정값(`maxRssMb`)의 단위 환산
