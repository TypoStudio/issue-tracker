기록 키·수신자별 키 봉투 벡터다 — RLY-4-4, 조건 **C4**. 프로토콜 v2 **봉투 메시지가 아니므로** 상위 `fixtures/` 가 아니라 이 하위 디렉터리에 둔다. `check-fixtures.mjs` 와 Rust `protocol.rs` 의 fixture 계약 테스트는 `fixtures/` 바로 아래 `*.json` 만 읽으므로 이 파일들은 그 검사 대상이 아니다.

설계서 §7.2: **통신용 세션 키와 보관 기록용 키는 분리한다.** 서버에 보관하는 대화는 `(대화, 키 세대)` 마다 앱이 만든 32바이트 난수로 봉인하고, 그 키를 승인된 브라우저의 **검증된** 키에만 봉투로 암호화해 전달하며, 봉투 전체를 앱 신원 키로 서명해 수신자가 검증한다.

## `key-envelope.json` — 봉투 하나

| 필드 | 뜻 |
|---|---|
| `deploymentId`·`browserKeyId` | **봉투에 없는** 두 값. 수신자가 자기 것으로 채운다 — AAD 와 서명에는 들어 있으므로 다른 배포·다른 브라우저 경로로 재전달하면 열리지 않는다(D8) |
| `recordKey` | 봉투 안에 든 기록 키의 평문(base64url). 벡터 검증용이며 실제로는 어디에도 이렇게 놓이지 않는다 |
| `appIdentityPrivateJwk`·`appIdentityPublicJwk` | 봉투를 서명한 앱 신원 키(ECDSA) |
| `appAgreementPrivateJwk` | 봉투를 감싼 앱 합의 키(ECDH). 신원 키와 **다른 키다** — 한 스칼라를 서명과 키합의에 겸용하지 않는다 |
| `browserIdentityPublicJwk` | 앱이 승인한 브라우저 서명 키. 합의 키 주장을 검증하는 키 |
| `browserAgreementPrivateJwk`·`browserAgreementPublicJwk` | 브라우저가 봉투를 여는 장기 ECDH 키. 세션 합의 키가 아니다(아래) |
| `envelope` | 실제 봉투. `nonce` 는 벡터 재현을 위해 고정값이며, 운영에서는 매번 난수다 |

봉투 조립:

```
aad     = "SITKRELAY-RECENV-v1" ‖ u8(protocolVersion) ‖ lp(deploymentId) ‖ lp(conversationId)
          ‖ u32(keyGeneration) ‖ lp(browserKeyId) ‖ lp(appAgreePub SEC1) ‖ lp(browserAgreePub SEC1)
salt    = SHA-256("SITKRELAY-RECWRAP-v1" ‖ 위와 같은 6개 필드)
wrapKey = HKDF-SHA256(salt, ikm = ECDH(appAgree, browserAgree), info = "SITKRELAY-RECWRAP-v1", 32B)
ct      = AES-256-GCM(wrapKey, nonce 12B, aad, recordKey)        # 32 + 16 = 48바이트
sig     = ECDSA-P256-SHA256(appIdentity, aad ‖ lp(nonce) ‖ lp(ct))
```

서명이 기록 키가 아니라 **암호문**을 덮는 이유는 명령 서명과 같다 — 수신자가 봉투를 열기 전에 위조본을 거르므로, 위조된 봉투는 wrap 키를 유도하는 데까지 가지 않는다.

## `sealed-records.json` — 그 키로 열리는 기록 (`SITKRELAY-REC-v2`)

같은 `seq` 의 **이벤트와 스냅샷 한 쌍**이다. v1 은 모든 기록을 기록 키 **그 자체**로 nonce `u32(종류 태그) ‖ u64(seq)` 에 봉인하고 "`seq` 는 반복되지 않는다"에 기댔는데, 그 불변식이 틀렸다 — `seq` 는 실행 세대마다 0 부터 다시 세고(기록 키 세대는 그대로), 재공유는 스냅샷을 이미 쓴 `seq` 로 다시 봉인했다. v2 는 카운터에 기대지 않는다. **기록 키로 직접 봉인하는 것은 없다** — 봉인할 때마다 16바이트 난수 `salt` 를 뽑아 그 기록만의 키를 유도한다. 실행 세대는 유도식과 AAD 양쪽에 들어간다.

```
subkey = HKDF-SHA256(salt = SHA-256("SITKRELAY-RECSUB-v1" ‖ u8(protocolVersion) ‖ lp(deploymentId)
           ‖ lp(conversationId) ‖ u32(keyGeneration) ‖ u32(executionGeneration) ‖ lp(kind) ‖ lp(salt)),
         ikm = recordKey, info = "SITKRELAY-RECSUB-v1", 32B)
aad    = "SITKRELAY-REC-v2" ‖ u8(protocolVersion) ‖ lp(deploymentId) ‖ lp(conversationId)
         ‖ u32(keyGeneration) ‖ u32(executionGeneration) ‖ u64(seq) ‖ lp(kind) ‖ lp(salt)
nonce  = u32(kind == event ? 3 : 4) ‖ u64(seq)
ct     = AES-256-GCM(subkey, nonce, aad, plaintext)
```

`salt` 는 base64url 문자열 그대로 `lp` 한다. 벡터의 salt 는 재현을 위해 고정값(`0x88…`·`0x99…`)이고 운영에서는 봉인마다 난수다. `subkeyHex` 는 양쪽 유도식이 같은지 바이트로 확인하는 값이다. 종류 태그(3·4, 첨부 5, 세션 방향 1·2)는 읽는 사람을 위한 표지일 뿐 nonce 를 가르는 장치가 아니다 — 가르는 것은 키다.

`commandKeys` 는 RLY-4-5 의 이음매다. 중계 경로에는 루프백 핸드셰이크가 없어 세션 키가 없으므로, 명령은 기록 키에서 **브라우저·페이지 로드마다** 유도한 키 쌍으로 다닌다(`SITKRELAY-RECCMD-v3`).

```
salt = SHA-256("SITKRELAY-RECCMD-v3" ‖ lp(deploymentId) ‖ lp(conversationId) ‖ u32(keyGeneration) ‖ lp(browserKeyId) ‖ lp(epoch))
k    = HKDF-SHA256(salt, ikm = recordKey, info = "SITKRELAY-KEY-v1:device-to-browser" | ":browser-to-device", 32B)
```

`epoch`(`commandEpoch`)는 브라우저가 **페이지를 열 때마다**(`RemoteRelayClient` 하나마다) 뽑는 16바이트 난수의 base64url 이고, 명령 봉투의 `epoch` 필드로 실려 양방향 AAD 끝에도 붙는다(프로토콜 README §2.1 — `‖ lp(epoch)`). 그래서 브라우저의 `seq` 는 메모리에만 있고 페이지마다 0 부터 센다 — 새로고침·두 번째 탭·공유 해제 뒤 재공유가 같은 키 아래에서 카운터를 되감을 수 없다(예전 `localStorage` 카운터는 탭끼리 원자적이지 않고, 지워지거나 신원 키보다 먼저 사라질 수 있었다). `browserKeyId` 도 유도식에 있어 한 계정의 두 브라우저가 한 쌍을 나눠 쓰지 않는다. 앱은 `(브라우저, epoch, 대화, 세대)` 마다 `seq` 가 앞으로 가야 받고(이미 처리한 명령의 재배달은 기록된 답으로 응답), 답은 그 쌍의 기기→브라우저 키로 봉인하며 nonce 카운터는 키 세대마다 영속화된 값이라 어떤 쌍 아래서도 반복되지 않는다. salt 가 세대를 묶으므로 **명령 키도 세대와 함께 교체**되어, 회수된 브라우저는 읽기만이 아니라 보내기도 잃는다.

`commandAnswer` 는 그 페이지 로드로 가는 앱의 답 하나다 — `header.epoch` 가 AAD 에 들어간 바이트(`aadHex`)와 `deviceToBrowser` 키로 봉인한 암호문. 브라우저는 AAD 를 같은 바이트로 다시 만들고 열어야 하며, 다른 epoch 로는 열리지 않아야 한다.

## `attachment-chunks.json` — 첨부 하나

봉인한 객체마다 자기 키가 있다(`SITKRELAY-ATTKEY-v2`). 같은 대화·세대의 두 파일이 한 키 아래 조각 번호 `0, 1, …` 을 함께 쓰면 nonce 가 겹치기 때문이고, 한 첨부 ID 를 두 번 봉인하는 경우(재공유)도 마찬가지라 객체마다 16바이트 난수 `salt` 를 뽑아 유도식에 넣는다. salt 는 객체 맨 앞 16바이트(헤더)에 그대로 실린다. 계정 제어 키(`-`)로 봉인하는 아직 키가 없는 대화도 대화 ID 가 유도식에 있어 마찬가지다.

```
object = salt(16B) ‖ u32(len) ‖ chunk(0) ‖ u32(len) ‖ chunk(1) ‖ …
key   = HKDF-SHA256(salt = SHA-256("SITKRELAY-ATTKEY-v2" ‖ u8(pv) ‖ lp(deploymentId) ‖ lp(conversationId)
          ‖ u32(keyGeneration) ‖ lp(attachmentId) ‖ lp(base64url(salt))), ikm = recordKey, info = "SITKRELAY-ATTKEY-v2", 32B)
aad   = "SITKRELAY-ATT-v1" ‖ u8(pv) ‖ lp(deploymentId) ‖ lp(conversationId) ‖ u32(keyGeneration) ‖ lp(attachmentId) ‖ u32(i)
nonce = u32(5) ‖ u64(i)
```

`attachmentKeyHex` 가 그 키이고 `salt` 는 벡터 재현을 위한 고정값(`0x77…`)이다 — 운영에서는 객체마다 난수다. 앱이 공유하는 첨부는 `tracker.attachment.shared` 가 객체의 `sha256OfCiphertext` 와 `salt` 를 함께 알리고, 브라우저는 내려받은 바이트가 그 digest 와 같고 헤더의 salt 가 그 값과 같아야 연다. 알림을 받은 적 없는 객체(새로고침 뒤 목록에만 있는 것)는 내려받지도 열지도 않는다.

## 브라우저의 장기 합의 키에 대하여

`browserAgreementPrivateJwk` 는 RLY-4-1 결함 6 이 없앤 **세션** 합의 키가 아니다. 결함 6 은 흐르는 트래픽 이야기이고 거기서 임시성은 공짜다. 기록 키는 **서버에 놓인 것**을 보호하고, 설계서 §7.2 는 승인된 브라우저가 새로고침 뒤에도 읽을 수 있기를 요구한다 — 핸드셰이크마다 새로 만드는 키에 감싼 기록 키는 핸드셰이크가 끝나는 순간 못 읽으며, 그건 전방향 안전성이 아니라 데이터를 잃는 것이다. 정직한 서술은 **전송에는 전방향 안전성, 저장된 기록 접근에는 없음**이고, 피해를 제한하는 것은 임시성이 아니라 **회수 시 세대 교체**다.

## 재생성

봉인 대상을 의도적으로 바꿀 때만:

```
cd app/src-tauri && RELAY_REGEN_FIXTURES=1 cargo test --features servers,standalone --lib tracker::records::fixtures
node web/scripts/check-vendored-agent-client.mjs --write   # 웹 벤더 사본도 맞춘다
```

**양쪽이 이 파일을 읽는다** — Rust `app/src-tauri/src/tracker/records/fixtures.rs`(`RELAY_REGEN_FIXTURES=1` 로 다시 쓴다), 브라우저 `web/src/agent/relay/tracker/records.test.ts`(웹은 `web/src/agent/relay/tracker/fixtures/` 의 벤더 사본을 읽는다 — `node web/scripts/check-vendored-agent-client.mjs`). Rust 의 ECDSA 는 RFC 6979 결정적이라 같은 입력이면 같은 서명이 나오고, 봉투의 nonce 는 벡터에서 고정이므로 파일 전체가 바이트 단위로 재현된다. 브라우저의 ECDSA 는 난수 `k` 라 같은 서명을 만들지 못하므로 브라우저 쪽은 **검증과 복호화만** 한다.
