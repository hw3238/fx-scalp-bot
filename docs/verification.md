# 검증 기록

## v1.0.8 — 앱 내 APK 업데이트 · 무공백 연속 회전(청산 직후 0초 재진입) · 모멘텀 스캘프 선택 탑재 (2026-11-28)

| 항목 | 결과 |
|---|---|
| 인앱 업데이트 구조 | gh-pages 루트 `version.json`(`version`·`versionCode`·`apkUrl`·`notes`·`publishedAt`·`sizeBytes`·`sha256`) + `releases/fx-scalp-bot-public-v1.0.8.apk`. 앱이 설치본 `versionCode`(네이티브 `appInfo`)와 비교해 새 버전이면 상단 배지·설정 카드에 `앱 내 바로 업데이트 (vX)` 노출 |
| Android 네이티브 | `FxAutoTradePlugin` 에 `appInfo`·`canInstallPackages`·`openInstallPermissionSettings`·`downloadAndInstallApk`(+`apkProgress` 이벤트) 추가 · `REQUEST_INSTALL_PACKAGES` 권한 · `FileProvider`(cache `apk-update/`) · `ACTION_VIEW` + `application/vnd.android.package-archive` 설치 인텐트 · 리다이렉트 4단계 추적 · 설치 권한 없으면 `needsPermission=true` + 설정 화면 |
| 설정 보존 | 공개 APK로 덮어써도 `localStorage`(fxs.settings/channels/outcomes)와 `SharedPreferences`(fxs_native 토큰·계좌·기법·분봉)를 건드리지 않음. `Settings.tsx` 초기화는 저장된 토큰을 날리지 않고, 토큰 프리셋은 `personal` 빌드에서만 주입 |
| 무공백 회전 (웹 엔진) | 청산 후 `return` 폐지 → 같은 틱에서 진입 판단 계속 · `startingBaskets` 3.5초 락 폐지(4초 중복 가드, 청산 시 즉시 해제) · 청산 시각 기록으로 `청산 → 즉시 재진입 N회 · 마지막 공백 x.x초` 화면 표시 |
| 무공백 회전 (백테스트 엔진) | `simulateCycle` 이 청산 봉에서 바로 `tryEnter` 호출 → 청산 봉 **다음 봉 시가** 재진입. `cooldownBars 0` 기법은 즉시 재진입 97% 이상(합성 1분봉 98.8%). 다른 기법은 검증된 쿨다운 유지(1m 3~4봉, 5m 1봉) — 0으로 낮추면 1분봉 성적이 더 나빠짐(예: VWAP −47.7%→−66.6%) |
| 모멘텀 스캘핑 | `m1-momentum-scalp`·`m5-momentum-scalp` 각 풀 1번. EMA9 기울기(3봉)+종가 변화율(3봉)+5봉 모멘텀+RSI(7)+봉 몸통을 ATR 정규화 합산, 임계 1.0. 청산 arm 0.3/0.35 ATR · trail 0.14/0.18 ATR · 가동선 하한 = 스프레드×1.3 · 모멘텀 반전 시 수익 중이면 즉시 익절 · 쿨다운 0 · 추가 간격 0.7 ATR/스프레드×1.5 |
| 모멘텀 실측 (경고) | 1분봉 1,024조합 전부 순손실(최선 −179.1%, 골드+비트 7,744회 44.8% PF 0.78) · 5분봉 432조합 중 골드+비트 순손익+ 0개(최선 −23%, 출하값 −33.8%). 원인: 무공백 회전 = 회전마다 왕복 스프레드. **기본값에서 제외**하고 화면 경고 배지 + 자동 교체 안전판 유지 |
| 기본 기법 | `DEFAULT_STRATEGY_IDS` = 1분봉·5분봉 **VWAP 회귀**(실측 5분봉 +8.3% PF 1.53). 저장 키를 `fxs.channels.v3` 로 올려 v1.0.7 저장본의 교체 이력만 이어받음 |
| 백테스트 (4종목·스프레드 전액) | `docs/backtest-report-v1.0.8.md` — 5분봉 골드+비트: VWAP **164회 56.7% PF 1.53 +8.3%** · EMA 158회 53.2% PF 1.19 +4.9% · 돌파 230회 51.3% +1.1% · 볼린저 124회 59.7% +0.3% · 모멘텀 1,606회 48.8% PF 0.82 −33.8%. 1분봉 골드+비트: VWAP 690회 54.1% −5.6% · 볼린저 743회 45.1% −20.9% · 모멘텀 7,744회 44.8% −179.1% |
| 파라미터 탐색 | `npm run tune:v108` — 모멘텀 2분봉 × 1,024조합(임계·게이트·arm·스프레드하한·trail·SL·간격·보유) → `docs/tuning-v1.0.8.json`. 1분봉 순손익+ 0/1,024 · 5분봉 0/1,024(4종목 기준), 골드+비트 기준 0개 |
| 엔진 단위 검증 | `npm run check:engine` — **253항목 전부 통과** (모멘텀 방향 판정·횡보 무신호·5분 모멘텀·반전, 무공백 재진입 95%+, 빠른 모멘텀 익절, 비용 가드 4.0/3.0, 버전 비교·version.json 해석, 분봉 채널 토글, 무제한 레버리지, MetaApi 응답 stub) |
| 타입·번들 | `tsc -b` 오류 0 · `vite build` 성공 (JS 282,684 B `index-EFaT5KMb.js` · gzip 91,273 B / CSS 16,705 B) |
| 앱 업데이트 E2E | `npm run e2e:update` — **14항목 통과**: 네이티브 플랫폼 모킹 + version.json 라우트 목(1.0.9/code 10) → 상단 배지 · 설정 카드 · 설치 권한 없음 안내+설정 호출 · 권한 허용 후 진행률(0→100%) · `downloadAndInstallApk` URL · 설치 화면 안내 · 같은 버전이면 배지 없음·"최신 버전" · **저장된 토큰이 업데이트 후에도 유지**(localStorage 병합) |
| Playwright E2E | **96항목 통과**, 콘솔·페이지 에러 0 (390×844): 기법 목록 6종(1·5분봉), 기본 VWAP, 수동 변경·새로고침 유지, 채널 ON/OFF, 리포트 6기법, 업데이트 카드, 전량 청산 2단계 등 |
| 배포 페이지 | `npm run e2e:live` — https://hw3238.github.io/fx-scalp-bot/ **7항목 통과**(리포트 v1.0.8 포함), 콘솔 에러 0 |
| 무공백 실동작 (가상 데모) | `npm run e2e:zerogap` — **8항목 통과**: 모멘텀 스캘프 활성·경고 배지·카운터 표시 → 자동매매 가동 → 한 묶음 청산 → 로그 `골드 1분봉 매수 진입 · 0.24랏 · 모멘텀 스캘프 (1m 신호) — 청산 직후 0.0초 공백 재진입` · 화면 `즉시 재진입 1회 · 마지막 공백 0.0초`. 페이지 에러 0 (`docs/screenshots/11-zero-gap-demo.png`) |
| 실계좌 라이브 진단 | `npm run diagnose:live` 드라이런(주문 0건) — 515860831 · 잔고/지분/가용 **12.98 USD** · 레버리지 2e9(무제한) · 포지션 0. GOLD365 0.45 / 1분봉 ATR 0.651(1.45배) / 5분봉 ATR 1.710(3.80배) · BITCOIN 15.00 / 1분봉 ATR 53.87(3.59배) / 5분봉 ATR 123.41(8.23배). 5분봉 모멘텀·VWAP 등 진입 가능(0.01랏), 1분봉 BITCOIN 모멘텀은 비용 가드(4×)로 차단 |
| Android 빌드 | `compileReleaseJavaWithJavac` 통과 — `FxStrategy`(모멘텀 신호·RSI7·params 14개: armSpreadMult·momentumThreshold), `FxAutoTradeService`(청산 후 같은 루프 재진입·모멘텀 반전 익절·가동선 스프레드 하한), `FxAutoTradePlugin`(업데이트 브리지) |
| APK (공개) | `fx-scalp-bot-public-v1.0.8.apk` **3,290,863 B** · sha256 `a338bd863cfe440919ae1cf742e0d2cada10e59a9edb43d76c2f03ff728ab6d7` · `versionCode 9` / `versionName 1.0.8` · 서명 `CN=FX Scalp` · **토큰 0건**(APK assets 검사) |
| APK (개인) | `/workspace/downloads/fx-scalp-bot.apk` **3,290,863 B** · sha256 `20940ba67878b1e39d99c37543b107228b66523f2014064863ddb7aaa38f4693` · `versionCode 9` / `1.0.8` · 토큰 프리셋 1건 포함 · 빌드 후 공개 dist·android assets 복원 확인 |
| 웹 배포 | `gh-pages` **e59c7d6** — `index-EFaT5KMb.js`(282,684 B) · `version.json`(HTTP 200, code 9 · sha256 `a338bd86…` · 3,290,863 B) · 배포 번들 토큰 0건 |
| 공개 APK 경로 | https://hw3238.github.io/fx-scalp-bot/releases/fx-scalp-bot-public-v1.0.8.apk (HTTP 200 · `application/vnd.android.package-archive` · 3,290,863 B) |

스크린샷: `docs/screenshots/01-cockpit.png`(무공백 배지·기본 VWAP), `09-strategy-card.png`(기법 6종), `03-settings.png`(앱 업데이트 카드), `10-report-v108.png`(v1.0.8 실측 리포트), `05-live-cockpit.png`(배포 페이지)

## v1.0.7 — 실계좌 $15.96 진입 차단 수리 · 무제한 레버리지 · 게이트 실측화 · 분봉 ON/OFF (2026-11-28)

| 항목 | 결과 |
|---|---|
| 실계좌 실측 | `npm run diagnose:live` 드라이런(주문 없음) — 515860831 · 잔고/지분/가용 **15.96 USD** · **leverage 2000000000(무제한)** · margin 0 · 포지션 0. GOLD365 스프레드 0.45 · ATR/스프레드 1분봉 1.58배(ATR 0.711) · 5분봉 3.41배(ATR 1.534). BITCOIN 스프레드 15.00 · 1분봉 2.25배(ATR 33.79) · 5분봉 5.28배(ATR 79.27) |
| 진입 차단 원인 | ① 레버리지 2e9를 100배로 보정 → GOLD365 0.01랏 증거금 $36.64 > 잔고 $15.96 → `capLotByMargin` 0 ② 게이트 4~8배가 네 조합(1.47~6.38배)을 전부 차단 |
| 수정 결과(드라이런) | GOLD365 1분봉 **슈퍼트렌드 → 진입 가능 · 매수 자리 · 0.01랏 · 무제한 레버리지**. 나머지는 `진입 자리 대기`(게이트·증거금 아님). 주문은 전혀 나가지 않음 |
| 무제한 레버리지 | `sanitizeLeverage(2e9) = 2e9` 유지 · 화면 `무제한 (1:∞)` · 0.01랏 필요 증거금 **$0.0000018** · 랏 산정은 유효 30배로 분리($15.96 → 0.01랏, 잔고 비례 증가, 100만 달러에서도 7.35랏) · 가용 마진 0이면 0 |
| 변동성 게이트 | 1분봉 **1.2** · 5분봉 **2.0** (v1.0.6 4~8). 실측 네 조합 모두 통과. 실계좌 화면에서 5분봉이 `변동성 부족`으로 막히지 않음을 확인 |
| 고정 익절·빠른 확정 제거 | 모든 기법 `tpAtr 0` · `quickTakeAtr` 삭제. 청산은 손절·추적(arm→trail)·모멘텀 꺾임·시간·사이클 손실 상한만. 화면·리포트의 "빠른 확정선" 표기 제거 |
| 분봉 ON/OFF | `enable1m`/`enable5m`(기본 켜짐) · 조종석 카드·설정 토글 · 끄면 신규·추가 진입 즉시 중단, 보유 포지션 청산 감시 유지 · Android `KEY_ENABLE_1M/5M` 로 서비스에 전달 |
| 대기 사유 표시 | 분봉별 `진입 자리 대기` / `추세 확인 중` / `변동성 부족 (ATR x× < 기준 y×)` / `증거금 부족` / `꺼짐 — 신규 진입 없음` / `보유 중 · 청산만 감시`. v1.0.6의 5분봉 덮어쓰기 제거 |
| 백테스트 (재계산) | `docs/backtest-report-v1.0.7.md` — 5분봉 골드+비트코인: VWAP **163회 54.6% PF 1.54 +8.65%** · EMA **158회 53.2% PF 1.19 +4.90%** · 돌파 230회 51.3% +1.07% · 볼린저 124회 58.1% +0.71% · 슈퍼트렌드 83회 −1.06%. 1분봉 골드+비트코인: VWAP 687회 51.7% −3.81% · 슈퍼트렌드 634회 −20.45% · EMA 950회 −28.18% · 볼린저 742회 −24.30% · 돌파 1461회 −88.70% |
| 게이트 민감도 (1분봉·주말GOLD365+BITCOIN) | VWAP −22.7%(1.2×) → −0.4%(4×), EMA −28.7% → −6.4%(4×), 돌파 −32.7% → +11.0%(6×) → **1분봉은 비용을 못 넘음. 5분봉만 운용 권장** |
| 파라미터 탐색 | `npm run tune:v107` 120조합 × 10기법 → `docs/tuning-v1.0.7.json`. 1분봉은 승률 45%·낙폭 20% 위험 상한을 통과하는 조합이 없어 v1.0.6 청산 배수 유지(무리한 SL 확대 금지) |
| 엔진 단위 검증 | `npm run check:engine` — **212항목 전부 통과** (무제한 레버리지·2e9 계산 유한값·증거금 우회·랏 폭주 방지·게이트 진단·tp/quick 제거·분봉 토글 기본값·MetaApi 응답 stub: freeMargin 누락 보정·401 한국어 안내·5xx 읽기 재시도·주문 POST 재시도 금지) |
| 타입·번들 | `tsc -b` 오류 0 · `vite build` 성공 (JS 266,890 B `index-BQ7t0_LG.js` / gzip 85,801 B, CSS 16,059 B) |
| Playwright E2E | **94항목 통과**, 콘솔 에러 0 · 페이지 에러 0 (390×844). 1분봉/5분봉 토글 즉시 반영·새로고침 유지·보유 종목은 "청산만 감시" 표시, 기법 변경, 리포트, 설정, 전량 청산 확인 |
| 실계좌 라이브 | `node scripts/live-real-check.mjs` — **35항목 통과**: 4xx/5xx **0건**, 콘솔 에러 0, `레버리지 무제한 (1:∞)`, 1분봉·5분봉 대기 사유 표시, 5분봉 게이트 미차단, `historical-market-data` 1m·5m 200, `current-candles/1m·5m` 200, 시세 실패 로그 0건 |
| 배포 페이지 | `npm run e2e:live` — 배포된 https://hw3238.github.io/fx-scalp-bot/ 7항목 통과(리포트 v1.0.7 포함), 콘솔 에러 0 |
| Android | `FxSignal` 무제한 레버리지·30배 랏 정규화, `FxStrategy` 파라미터 12개(tp 0·게이트 1.2/2.0·quick 제거)·점수 인덱스 정리, `FxAutoTradeService` NaN 보정·분봉 ON/OFF·꺼진 채널 청산 감시 유지, `FxAutoTradePlugin` `enable1m/enable5m` 저장 — `compileReleaseJavaWithJavac` 통과 |
| APK | `fx-scalp-bot-public-v1.0.7.apk` (3,282,671 B · sha256 `74c2766f340b06896547206e4d965e8b65d541c50110a2ebf42b457aebe49295`) · `versionCode 8` / `versionName 1.0.7` · 서명 `CN=FX Scalp`(v1.0.0~v1.0.6와 동일) · **토큰 0건**(APK 내 assets 검사) |
| 개인 APK | `/workspace/downloads/fx-scalp-bot.apk` (3,286,767 B · sha256 `d6877bd3e165ae4f7940039a02c1ad8488755c3279b9b5f43f25d877ccd5fb8c`) — 토큰 프리셋 1건 포함 확인 |
| 웹 배포 | `gh-pages` `7a64b68`(웹) · `1dde52e`(APK) · `index-BQ7t0_LG.js`(266,890 B) 서빙 · 배포 번들 토큰 0건 |
| 공개 APK 경로 | https://hw3238.github.io/fx-scalp-bot/releases/fx-scalp-bot-public-v1.0.7.apk (HTTP 200 · 3,282,671 B) |

스크린샷: `docs/screenshots/01-cockpit.png`(분봉 토글·대기 사유), `01-cockpit-full.png`, `10-report-v106.png`, `08-live-real-account.png`(실계좌 · 레버리지 무제한)

## v1.0.6 — 1분봉·5분봉 독립 진입 · 다수 포지션 연속 진입 + 빠른 수익 청산 (2026-11-28)

| 항목 | 결과 |
|---|---|
| 캔들 수집 | FxPro-MT5(515860831) **1분봉 19,981봉 × 4심볼**(GOLD 11-09~11-27 · GOLD365 10-10~11-28 · BITCOIN 11-14~11-28 · EURUSD 11-10~11-27) + **5분봉 2,998봉 × 4심볼**. `data/fxpro-1m·fxpro-5m`(git 제외) |
| 채널 독립 | 1분봉·5분봉 결합(AND) 제거. 1분봉 기법은 5분봉이 바뀌어도 성적이 동일하고, 5분봉 기법은 1분봉이 바뀌어도 동일함을 엔진 검증으로 확인(독립성 2항목) |
| 다수 진입 + 빠른 청산 | 신호 뒤 `max(간격×ATR, 스프레드×2.0)` 마다 다리 추가(개수 상한 없음, 가용 마진 한도) · 합산 수익이 빠른 확정선/추적선에 닿으면 전량 청산 · 사이클 손실 자본 1.0% 상한. 1분봉 VWAP 평균 2.51단·최대 9단 |
| 1분봉 풀 백테스트 (4종목) | VWAP 회귀 **583회 52.7% PF 1.06 +6.63%**(MDD 13.36%) · Donchian 돌파 **308회 46.8% PF 1.15 +8.01%** · 볼린저+RSI 187회 49.7% +0.54% · 슈퍼트렌드 91회 48.4% +0.08% · EMA 눌림 311회 54.3% −0.72% (`docs/backtest-report-v1.0.6.md`) |
| 5분봉 풀 백테스트 (4종목) | EMA 눌림 **138회 53.6% PF 1.48 +10.48%** · VWAP 회귀 **171회 65.5% PF 1.10 +1.46%** · 볼린저+RSI **127회 62.2% PF 1.08 +1.00%** · Donchian **224회 52.2% PF 1.27 +5.04%** · 슈퍼트렌드 77회 51.9% −1.05% |
| 골드·비트코인만 (앱 기본 활성) | 1분봉 VWAP **541회 53.2% PF 1.10 +10.92%** · 돌파 299회 47.8% PF 1.18 +9.41% / 5분봉 EMA **131회 55.0% PF 1.47 +9.64%** · 돌파 209회 52.2% PF 1.29 +5.28% · VWAP 151회 64.9% PF 1.17 +2.10% |
| 구간외(OOS) 70/30 | 1분봉 VWAP 51.8%→**55.1%**(PF 1.03→1.13, +4.0%) · Donchian 48.4%→44.1%(PF 1.05→1.21, +1.18%) · 5분봉 VWAP 68.7%→58.8%(PF 1.21→1.13) · Donchian 52.3%→52.5%(PF 1.20→1.57) · 볼린저 61.8%→64.7% · 슈퍼트렌드·EMA 눌림 일부는 검증 구간에서 약세 |
| 파라미터 탐색 | 540조합 × 10기법(TP/SL 10쌍 × 간격 3 × 변동성 게이트 3 × 추적 3 × 손실상한 2) 학습/검증 그리드 → `docs/tuning-v1.0.6.json`. 1분봉 VWAP은 상위 조합 중 표본 2배·승률 우위인 tp 3.0/sl 1.5/간격 0.5/게이트 4 조합 채택 |
| 엔진 단위 검증 | `npm run check:engine` — **170항목 전부 통과** (분봉별 지표·독립성·다수 진입 시뮬레이션·빠른 확정 청산·채널별 판정/교체·가상 데모 두 채널 분리·포지션 단위 청산) |
| 타입·번들 | `tsc -b` 오류 0 · `vite build` 성공 (JS 254.53 kB / gzip 84.27 kB, CSS 15.65 kB) |
| Playwright E2E | **80항목 통과**, 콘솔 에러 0 (390×844) — 1분봉·5분봉 카드 분리, 각 5종 목록·수동 변경이 다른 채널에 영향 없음, 새로고침 후 유지, 종목 1m/5m 신호 칩, 묶음 배지, 리포트 1분봉/5분봉 풀·OOS·교체 카드, 설정 다수 진입 기본 켜짐 |
| 기본값 | 1분봉 기본 기법 = VWAP 이격 회귀(풀 1위), 5분봉 = EMA20 눌림 반등. v1.0.5까지 저장된 '다수 진입 꺼짐'은 첫 실행에서 한 번만 켜진다(`fxs.stacking.v106` 마커) |
| 데모 동작 확인 | 가상 데모 2초 폴링 110초 관찰 — 골드 1분봉 **12단**·비트코인 5분봉 **7단**까지 쌓인 뒤 각각 전량 청산(수익 확정 +215.90 USD / 손절 한도). 두 채널 동시 보유·다수 진입·빠른 일괄 청산이 실제 화면에서 동작함을 확인 |
| 실계좌 라이브 | `node scripts/live-real-check.mjs` — **27항목 통과**: 실계좌 515860831, GOLD365 $0.45·BITCOIN $15.00·EURUSD 0.00007, 두 채널 신호 칩, 채널별 활성 기법, `historical-market-data` 1m·5m 200, `current-candles/1m·5m` 200, 4xx/5xx 0건, 시세 실패 로그 0건 (`docs/screenshots/08-live-real-account.png`) |
| Android | `FxStrategy.java` 분봉별 Series(자기 분봉 지표만)·다수 진입+빠른 청산 점수·채널별 판정 · `FxAutoTradeService` 8초마다 두 채널 독립 진입/청산/교체(`FXS 1m`/`FXS 5m` 코멘트) · `FxApi` 포지션 ID 단위 청산 · `compileReleaseJavaWithJavac` 통과 |
| 공개 APK 토큰 | 없음 (번들 토큰 문자열 0건, APK 내 assets 검사) |
| APK | `fx-scalp-bot-public-v1.0.6.apk` (3,282,671 bytes · sha256 `c76181030d46f2e24704fb35c68c1ddea813540e44255d1ee409f4e71bf0c8de`) · `versionCode 7` / `versionName 1.0.6` · 서명 `CN=FX Scalp`(v1.0.0~v1.0.5와 동일 인증서) |
| 개인 APK | `/workspace/downloads/fx-scalp-bot.apk` — 토큰 프리셋 포함(sha256 `a924c890de5503ce2051423f4074dd9a3d95518a32dc211df2997577350b47f8` · 3,282,671 bytes · `versionCode 7` / `1.0.6`) |
| 웹 배포 | https://hw3238.github.io/fx-scalp-bot/ — `gh-pages` `b8999f2`(웹) · `87f40da`(APK), `index-BYuZX2Lt.js`(261,612 bytes) 서빙 · 배포 번들 토큰 0건 |
| 공개 APK 경로 | https://hw3238.github.io/fx-scalp-bot/releases/fx-scalp-bot-public-v1.0.6.apk (`gh-pages` `87f40da`, HTTP 200 · 3,282,671 bytes) |

스크린샷: `docs/screenshots/01-cockpit.png`(1분봉·5분봉 카드·종목 신호 칩), `01-cockpit-full.png`, `10-report-v106.png`(1분봉·5분봉 풀·OOS·교체), `08-live-real-account.png`

## v1.0.5 — 1분봉·5분봉 멀티타임프레임 · 고승률 기법 자동 교체 (2026-11-28)

| 항목 | 결과 |
|---|---|
| 캔들 수집 | FxPro-MT5(515860831) **1분봉 19,981봉 × 4심볼**(GOLD 11-09~11-27 · GOLD365 10-10~11-28 · BITCOIN 11-14~11-28 · EURUSD 11-10~11-27) + 5분봉 2,998봉. `data/fxpro-1m·fxpro-5m`(git 제외) |
| 기법 풀 백테스트 | 볼린저+RSI 반전 **71.6%** PF 1.11 +6.87% (264회) · VWAP 회귀 70.9% PF 1.08 +3.79% (189회) · Donchian 돌파 62.7% PF 1.17 +7.78% (126회) · EMA 눌림목 72.4% PF 1.01 +0.75% (467회) · 슈퍼트렌드 65.0% PF 1.04 +1.80% (160회) — 4종목 합산, 거래당 1% 위험, 왕복 스프레드 차감 (`docs/backtest-report-v1.0.5.md`) |
| 종목별 최고 | GOLD EMA 눌림목 347회 **79.8%** PF 1.10 +7.35% · BITCOIN 슈퍼트렌드 39회 66.7% PF 1.67 +6.61% · BITCOIN 볼린저 76회 63.2% PF 1.45 +7.22% |
| 변동성 게이트 | 1분봉 ATR < 스프레드×4~5 구간은 진입 제외 → GOLD365(스프레드 $0.45) 5~11회, EURUSD 1~9회만 성립. 실제 무대는 GOLD·BITCOIN |
| 구간외(OOS) | 앞 70% 학습 / 뒤 30% 검증 — EMA 71.3%→74.1%(PF 0.99→1.05) · 볼린저 69.8%→73.7%(0.91→1.41) · 돌파 60.0%→66.7%(1.10→1.31) · 슈퍼트렌드 66.7%→62.3%(0.98→1.12) · VWAP 70.5%→75.0%(1.04→1.67, 12건) |
| 파라미터 탐색 | 972조합 × 5기법 학습/검증 그리드 → `docs/tuning-v1.0.5.json` (익절 3.2 ATR · 손절 1.8 ATR · 본전 0.4 · 추적 0.5 · 보유 60분 · 변동성 4~5×) |
| 엔진 단위 검증 | `npm run check:engine` — **152항목 전부 통과** (1m/5m 합성·정렬, 기법 5종 신호 발생, 풀 점수 계산, 승률 판정(50%·3연패·PF)·쿨다운·교체 선택, 기법 청산(익절/본전/추적)·가상 데모 MTF·주문 경로) |
| 타입·번들 | `tsc -b` 오류 0 · `vite build` 성공 (JS 253.45 kB / gzip ~84 kB) |
| Playwright E2E | **60항목 통과**, 콘솔 에러 0 (390×844) — 매매기법 카드·5종 목록·수동 변경 반영·새로고침 후 이력 유지·리포트 풀/OOS/교체 카드·설정 연속 추가 진입 토글(기본 꺼짐) |
| 기본값 | 1분봉 기본 기법 = VWAP 이격 회귀(풀 1위), 5분봉 = EMA20 눌림 반등. v1.0.5까지 저장된 '다수 진입 꺼짐'은 첫 실행에서 한 번만 켜진다(`fxs.stacking.v106` 마커) |
| 데모 동작 확인 | 가상 데모 2초 폴링 110초 관찰 — 골드 1분봉 **12단**·비트코인 5분봉 **7단**까지 쌓인 뒤 각각 전량 청산(수익 확정 +215.90 USD / 손절 한도). 두 채널 동시 보유·다수 진입·빠른 일괄 청산이 실제 화면에서 동작함을 확인 |
| 실계좌 라이브 | `node scripts/live-real-check.mjs` — **26항목 통과**: GOLD·BITCOIN·EURUSD 1분봉/5분봉 상태, 활성 기법(볼린저+RSI 반전), 자동 교체 조건, `historical-market-data` 1m·5m 200, `current-candles/1m·5m` 200, 4xx/5xx 0건, 시세 실패 로그 0건 (`docs/screenshots/08-live-real-account.png`) |
| Android | `FxApi.candles(symbol, timeframe, limit)` 로 1m/5m 조회 · `FxStrategy.java`(기법 5종·신호·백테스트 점수·판정) 신규 · `FxAutoTradeService` 가 8초마다 1m+5m으로 진입/청산/자동 교체 · 플러그인이 실행 기법을 서비스에 전달. JVM 하네스로 기법 신호·점수·판정 계산 확인 |
| 공개 APK 토큰 | 없음 (bundled js 토큰 문자열 0건) |
| APK | `fx-scalp-bot-public-v1.0.5.apk` (3,278,575 bytes · sha256 `6ef09bcd…1c036180`) · `versionCode 6` / `versionName 1.0.5` · 서명 `CN=FX Scalp` (v1.0.0~v1.0.4와 동일 인증서) |
| 개인 APK | `/workspace/downloads/fx-scalp-bot.apk` — 토큰 프리셋 1건(sha256 `3124d047…6adac614` · 3,278,575 bytes · `versionCode 6` / `1.0.5`) |
| 웹 배포 | https://hw3238.github.io/fx-scalp-bot/ — `gh-pages` `45f3633`, `index-DtwrJVUt.js`(253,451 bytes) 서빙 · 배포 번들 토큰 0건 |
| 공개 APK 경로 | https://hw3238.github.io/fx-scalp-bot/releases/fx-scalp-bot-public-v1.0.5.apk (HTTP 200, `application/vnd.android.package-archive`) |
| GitHub Release | **미생성** — 이 실행 환경의 GitHub CLI 토큰이 무효(401 Bad credentials). 태그 `v1.0.5`는 푸시됨. 복구 후 `gh release create v1.0.5 docs/release/fx-scalp-bot-public-v1.0.5.apk --title "스캘프 FX v1.0.5 — 1분봉·5분봉 기법 자동 교체" --notes-file docs/release-notes-v1.0.5.md` |

스크린샷: `docs/screenshots/09-strategy-card.png`(매매기법 카드), `10-report-v105.png`(리포트 전체), `01-cockpit.png`, `02-report.png`, `03-settings.png`, `08-live-real-account.png`

---
## v1.0.4 — 실계좌 5분봉 이력 연결 (2026-11-28)

| 항목 | 결과 |
|---|---|
| 캔들 이력 호스트 | `mt-market-data-client-api-v1.london.../historical-market-data/symbols/{symbol}/timeframes/5m/candles` → **HTTP 200** (BITCOIN·GOLD·GOLD365·EURUSD). 기존 `mt-client-api-v1.../historical-market-data/...` → **404** (v1.0.3 원인) |
| 라이브 캔들 수신 | `npm run check:live-candles` — **15항목 통과**: BITCOIN 120봉(11-27 17:45Z ~ 11-28 03:40Z), GOLD 120봉(주말 휴장, 11-27 19:35Z 마감), GOLD365 120봉(11-22 18:40Z ~ 11-28 03:40Z), EURUSD 120봉, 전부 시간 오름차순·중복 없음·가격 유효 |
| 진행 중 봉 병합 | 현재가 03:41:09Z 대비 BITCOIN·GOLD365 마지막 봉 03:40Z (5분 이내) — `current-candles/5m` 이 같은 timestamp 봉을 갱신 |
| 엔진 단위 검증 | `npm run check:engine` — **95항목 전부 통과** (기존 85 + 캔들 병합 10) (같은 봉 덮어쓰기·새 봉 121봉·중복 제거·close 0 제거·빈 이력) |
| 타입·번들 | `tsc -b` 오류 0 · `vite build` 성공 (JS 219.65 kB / gzip 73.16 kB) |
| Playwright E2E | **54항목 통과**, 콘솔 에러 0 (모바일 390×844) — 조종석·리포트·설정·계좌 전환·자동매매 ON 즉시 진입·추가 다리 |
| 실계좌 라이브 화면 | `node scripts/live-real-check.mjs` — **19항목 통과**: 배지 `실계좌 · 515860831`, GOLD→$0.45(주말 GOLD365)·BITCOIN $15.00·EURUSD 0.00007, 골드·비트코인·유로 **매수/매도 신호 계산 표시**, 캔들 실패 안내(feed-issue) 미표시, historical-market-data·current-candles **200**, 4xx/5xx **0건**, 캔들 실패 로그 0건 (`docs/screenshots/08-live-real-account.png`) |
| FxPro 참고 백테스트 | FxPro 자체 5분봉 2,998봉 · 실측 스프레드 — GOLD **−86.1%**(164회·PF 0.62·MDD 92.1%), BITCOIN **−85.2%**(38회·PF 0.34·MDD 93.5%), GOLD365 **−83.7%**(158회·PF 0.18·MDD 90.2%) — 모두 자본 90% 소실로 중단 (`docs/backtest-report-fxpro-v1.0.4.md`) |
| Android 네이티브 | `FxApi.candles()` 를 시세 전용 호스트 + `current-candles` 병합으로 교체 — 백그라운드 서비스도 같은 신호 계산 |
| 안내 문구 | "캔들 이력은 404" 제한 문구 제거 · 실제 조회 실패 시에만 사유와 함께 표시 |
| 공개 APK 토큰 | 없음 (번들 내 토큰 문자열 0건, python zipfile 검사) |
| APK | `fx-scalp-bot-public-v1.0.4.apk` (3,258,095 bytes · sha256 `880622526343a87520f087f3fc3384b4cd17a049bdc249668749644b0bbfe13b`) · `versionCode 5` / `versionName 1.0.4`, 서명 `CN=FX Scalp` (v1.0.0~v1.0.3과 동일 인증서) |
| 개인 APK | `/workspace/downloads/fx-scalp-bot.apk` — 토큰 프리셋 포함(번들 토큰 1건 · sha256 `298a72c032fc735bfa1ab6ebb92f6f23a623af5ef2b2dca2acd9681bd246afea` · 3,262,191 bytes), `versionCode 5` / `1.0.4` |
| 웹 배포 | https://hw3238.github.io/fx-scalp-bot/ — `gh-pages` `e725266`, `index-CeEdbj1F.js`(219.65 kB) 서빙 · 배포 번들 토큰 0건 · 라이브 E2E 7항목 통과 |
| 배포 가드 | `scripts/deploy-pages.sh` 가 `스캘프 FX 1.0.4` 문구·토큰 0건·BITCOIN 심볼을 검사 후 푸시 · 개인 빌드 종료 후 공개 dist 복원 확인 |
| Release | https://github.com/hw3238/fx-scalp-bot/releases/tag/v1.0.4 — 공개 APK 첨부 |

스크린샷: `docs/screenshots/08-live-real-account.png`(실계좌 신호 표시), `01-cockpit.png`, `05-live-cockpit.png`

---

## v1.0.3 — FxPro 실계좌 실측 심볼·스프레드 반영 (2026-11-28)

| 항목 | 결과 |
|---|---|
| 실계좌 심볼 조회 | `GET /symbols` 2,014개 확인: `GOLD`·`GOLD365`·`BITCOIN`·`EURUSD` 존재, `XAUUSD`·`BTCUSD` **404** |
| 실측 스프레드 | GOLD **$0.34** (3645.37/3645.71) · GOLD365 **$0.45** (3670.26/3670.71) · BITCOIN **$15.00** (59951.45/59966.45) · EURUSD **0.00007** (1.09347/1.09354) — 6회 연속 동일 |
| 심볼 명세 | `GET /symbols/{symbol}/specification` — GOLD 100oz·BITCOIN 1BTC·EURUSD 100,000, 최소 0.01랏·호가 0.01, GOLD는 월~금 GOLD365는 토·일 세션 |
| 엔진 단위 검증 | `npm run check:engine` — **85항목 전부 통과** (실심볼 매핑·주말 GOLD365 전환·설정 마이그레이션 XAUUSD→GOLD·가상 데모 왕복 스프레드 비용 포함) |
| 타입·번들 | `tsc -b` 오류 0 · `vite build` 성공 (JS 218.36 kB / gzip 72.71 kB) |
| Playwright E2E | **54항목 통과**, 콘솔 에러 0 (모바일 390×844). 종목별 스프레드 표시·설정 스프레드 패널·v1.0.3 리포트 카드 포함 |
| 실계좌 라이브 검증 | 토큰을 localStorage에 넣고 실계좌 모드로 렌더 — **11항목 통과**: 배지 `실계좌 · 515860831`, 저장된 XAUUSD→GOLD 자동 이행, 골드 $0.45(주말 GOLD365)·비트코인 $15.00 실시간 표시, 연결 오류 없음, 캔들 이력 없음 안내 표시 (`docs/screenshots/08-live-real-account.png`) |
| 캔들 이력 API | `symbols/{symbol}/candles` · `historical-market-data/...` **404**, `symbols/{symbol}/current-candles/{tf}`·`current-price` 200 — 실계좌에서는 5분봉 이력을 받을 수 없어 진입 신호 계산 불가(화면에 안내) |
| 실측 스프레드 재검증 | 5분봉 4,000봉 · $10,000/100배 — 골드(GOLD $0.34) **−89.7%**(562회·PF 0.93·MDD 96.0%), 비트코인(BITCOIN $15.00) **−96.7%**(168회·PF 0.84·MDD 93.6%). 간격 민감도: 골드 1.2 ATR −5.5%, 비트코인 1.2 ATR −80.1% (`docs/backtest-report-v1.0.3.md`) |
| 가상 데모 스프레드 | 비트코인 0.1랏 롱 즉시 청산 → **−$1.50**(= $15.00×0.1), 골드 0.1랏 숏 → **−$3.40**(= $0.34×0.1×100oz) |
| 공개 APK 토큰 | 없음 (번들 내 토큰 문자열 0건, `grep`·zip 검사) |
| APK | `fx-scalp-bot-public-v1.0.3.apk` (3,258,095 bytes · sha256 `306fee3b…3d788bb6d`) · `versionCode 4` / `versionName 1.0.3`, 서명 `CN=FX Scalp` (v1.0.0~v1.0.2와 동일 인증서 → 덮어쓰기 설치 가능) |
| 개인 APK | `/workspace/downloads/fx-scalp-bot.apk` — 토큰 프리셋 포함(sha256 `179e375c…645b6330` · 3,262,191 bytes), `versionCode 4` / `1.0.3` |
| 웹 배포 | https://hw3238.github.io/fx-scalp-bot/ — `gh-pages` `16d94fb`, `index-C7lQwgyG.js`(218.36 kB) 서빙 확인 · 라이브 E2E 7항목 통과 |
| 배포 가드 | `scripts/deploy-pages.sh` 공개 빌드 검사(토큰·BITCOIN 문구) 후 푸시 · `build-apk.sh personal` 종료 시 공개 dist 복원 확인 |
| Release | https://github.com/hw3238/fx-scalp-bot/releases/tag/v1.0.3 — 공개 APK 첨부 |
| MetaApi 계좌 | `account-information` HTTP 200 · 515860831(FxPro Markets Ltd.) · 잔고·자기자본 **$0.00** · 레버리지 비정상값(2,000,000,000)은 100배로 방어 |

스크린샷: `docs/screenshots/01-cockpit.png`(주말 GOLD365·스프레드 표시), `05-settings-symbols.png`, `07-report-v103.png`

---

## v1.0.2 — 즉시 진입 · 양방향 무제한 연속 스캘핑 (2026-11-28)

| 항목 | 결과 |
|---|---|
| 엔진 단위 검증 | `npm run check:engine` — **65항목 전부 통과** (즉시 방향 산출·양방향 0.2 ATR·40단 무제한·가용 증거금 게이트·트레일링·손절) |
| 타입·번들 | `tsc -b` 오류 0 · `vite build` 성공 (JS 212,189 bytes / gzip 68.41 kB) |
| Playwright E2E | **44항목 통과**, 콘솔 에러 0 (모바일 390×844). 자동매매 OFF 화면 + **자동매매 ON 즉시 1단 진입·추가 다리 적립** 시나리오 포함 (`docs/screenshots/06-autotrade-demo.png`) |
| 가상 데모 실측 | 자동매매 ON 후 유로 1단 신규 진입(즉시 진입), 골드 2→3단, 비트코인 1→2단 적립(총 6건 · 스크린샷 기준 합산 +$17.40) |
| 실데이터 재검증 | 5분봉 4,000봉 · $10,000/100배 · 마진 90% — 골드 **−91.92%**(659회·평균 7.22단·최다 25단·MDD 96.39%), 비트코인 **−97.05%**(282회·평균 6.36단·최다 17단·MDD 96.76%), 둘 다 자본 90% 소실 시점 중단 (`docs/backtest-report-v1.0.2.md`) |
| 비용 민감도 | 스프레드·슬리피지 0 가정 시 비트코인은 큰 폭 플러스로 전환, 골드는 PF 0.98 — 0.2 ATR 간격이 왕복 비용과 거의 같아 비용이 성과를 좌우 |
| 공개 APK 토큰 | 없음 (번들 내 토큰 문자열 0건, `grep` 확인) |
| APK | `fx-scalp-bot-public-v1.0.2.apk` (3,253,999 bytes · sha256 `84e1a201…c264ab679`) · `versionCode 3` / `versionName 1.0.2`, 서명 `CN=FX Scalp` (v1.0.0·v1.0.1과 동일 인증서 → 덮어쓰기 설치 가능) |
| 개인 APK | `/workspace/downloads/fx-scalp-bot.apk` — 토큰 프리셋 포함(sha256 `5cda5481…d4f099bb6` · 3,258,095 bytes), `versionCode 3` / `1.0.2` |
| 웹 배포 | https://hw3238.github.io/fx-scalp-bot/ — `gh-pages` `ba2394a`, `index-CQ0OmrBz.js`(212,189 bytes) 서빙 확인 · 라이브 E2E 7항목 통과 |
| 배포 가드 | `scripts/deploy-pages.sh` 가 항상 공개 빌드를 새로 만들고 번들 내 토큰을 검사한 뒤에만 gh-pages에 푸시. `build-apk.sh personal` 도 끝나면 공개용 dist로 복원 |
| Release | https://github.com/hw3238/fx-scalp-bot/releases/tag/v1.0.2 — 공개 APK 첨부 |
| MetaApi 계좌 | `account-information` HTTP 200 · 계좌 515860831(FxPro Markets Ltd.) · 잔고 $0.00 · 레버리지 비정상값은 100배로 방어 |

---

## v1.0.1 — 마진 풀활용 · 고속 스캘핑 (2026-11-28)

| 항목 | 결과 |
|---|---|
| 엔진 단위 검증 | `npm run check:engine` — 50항목 전부 통과 (마진 랏·레버리지 방어·0.3 ATR 간격·트레일링·모멘텀·손절) |
| 타입·번들 | `tsc -b` 오류 0 · `vite build` 성공 (dist 205KB) |
| Playwright E2E | 34항목 통과, 콘솔 에러 0 (`docs/screenshots` 갱신) |
| 라이브 | https://hw3238.github.io/fx-scalp-bot/ — `index-CGjxA3U3.js` 배포, 라이브 E2E 7항목 통과 |
| APK | `fx-scalp-bot-public-v1.0.1.apk` (3,253,999 bytes · sha256 `1a5bfa5d…7e362`) · `versionCode 2` / `versionName 1.0.1`, 서명 `CN=FX Scalp` (v1.0.0과 동일 인증서 → 덮어쓰기 설치 가능) |
| 공개 APK 토큰 | 없음 (번들 내 토큰 문자열 0건) |
| 개인 APK | `/workspace/downloads/fx-scalp-bot.apk` — 토큰 프리셋 포함, `versionCode 2` / `1.0.1` |
| Release | https://github.com/hw3238/fx-scalp-bot/releases/tag/v1.0.1 — 공개 APK 첨부 |
| 실데이터 재검증 | 5분봉 4,000봉 · $10,000/100배 · 최대 증거금 사용률 88% — 골드 +13.7%(MDD 24.1%), 비트코인 +57.1%(MDD 35.1%), 263회 (`docs/backtest-report-v1.0.1.md`) |
| MetaApi 계좌 | `account-information` **HTTP 200** (이전 504 해소). 단 잔고·자기자본 **0 USD**, 레버리지 **2,000,000,000** 반환 → 앱은 레버리지를 1~2000 범위로 제한해 표준 100배로 계산 |

---

## v1.0.0

## 1. 백테스트 — 실제 시세

| 항목 | 결과 |
|---|---|
| 데이터 | Bitget USDT-M 선물 `XAUUSDT`, `BTCUSDT` 5분봉 4,000봉(2026-11-14~11-28), 15분봉 1,000봉 |
| 비용 | 골드 0.15/oz, 비트코인 1.2/BTC (스프레드+슬리피지, 진입·청산 양방향) |
| 기준 자본 | $10,000 (명목가 $8,000/1단) |
| 비교 기법 | 8종 (기본 모멘텀, 볼린저 역추세, 슈퍼트렌드, ATR 채널, 세션 돌파, VWAP 회귀, 연타 그리드 2종) |
| 채택 | **볼린저밴드(20,2)+RSI(14) 역추세 분할** — 승률 78.11%, PF 1.27, MDD 3.3%, OOS(앞 절반) 승률 82.66%·PF 1.79 |

- 구간 분할: 5분봉 앞 절반 = 구간외(OOS), 뒤 절반 = 구간내(IS), 전체 = FULL
- 순위 산식: FULL 성과 55% + OOS 25% + 15분봉 교차 10% + 일관성 10%, 표본 부족 감점
- 상세: `docs/backtest-report.md`, `docs/backtest-report.json`

### 파라미터 탐색 (`docs/optimizer-report.json`)
- 목표 $26 / 손절 $66 / 3단: IS 1.14, OOS 1.10, MDD 3.04% (안정)
- 전 구간 표본이 짧아 과최적화를 피하려 기본값은 검증 조합을 그대로 사용

### 연타 간격 검증 (`docs/grid-tuning.json`)
동적 목표를 켠 상태에서 분할 간격·개수를 바꿔 측정:

| 간격(ATR) | 최대 단수 | 승률 | PF | MDD |
|---|---|---|---|---|
| 0.25 | 3 | 71.7% | 0.99 | 4.2% |
| 0.35 | 3 | 74.2% | 1.10 | 3.24% |
| 0.6 | 3 | 76.5% | 1.15 | 3.45% |
| **0.8** | **4** | **78.7%** | **1.29** | **3.3%** |

→ 촘촘한 연타(0.25~0.35 ATR)는 손익비가 1 미만으로 떨어졌고, 0.8 ATR + 4단이 가장 안정적이어서 앱 기본값(0.8 ATR, 여유 증거금 기반 최대 6단)으로 채택.

## 2. 빌드

- `npx tsc -b` — 타입 오류 0
- `npm run build` — 성공 (dist 512KB)
- `bash scripts/build-apk.sh public` — `docs/release/fx-scalp-bot-public-v1.0.0.apk` (3.2MB)
  - `package: com.hw3238.fxscalpb versionName 1.0.0`, targetSdk 34
  - apksigner 검증: `CN=FX Scalp, O=HW, C=KR`, SHA-256 `e252110c…275a9`
  - 토큰 미포함 확인(`grep eyJhbGciOiJSUzUxMiI dist` → 0건)
- `bash scripts/build-apk.sh personal` — `docs/release/fx-scalp-bot-personal-v1.0.0.apk` (토큰 프리셋 포함, 배포 금지)

## 3. Playwright E2E (모바일 뷰포트 390×844, 데모 모드)

| 검사 | 결과 |
|---|---|
| 총 자산·합산 손익·포지션 수 표시 | 통과 |
| 자동 목표 표시(동적 목표 금액) | 통과 |
| 골드/비트코인 묶음 표시 | 통과 |
| 자동매매 켜기/끄기 | 통과 |
| 종목 토글 상태 변경 | 통과 |
| 전량 일괄 청산 2단계 확인 + 토스트 | 통과 |
| 계좌 시트 열기/실계좌 전환/가상 데모 복귀 | 통과 |
| 전략 리포트(승률·1위 배지·영문 용어 없음) | 통과 |
| 설정(토큰 입력·계좌 목록·연결 테스트·데모 추가 버튼) | 통과 |
| 토큰 없음 안내 | 통과 |
| 새로고침 후 재진입 | 통과 |
| 콘솔 에러 | 0건 |

스크린샷: `docs/screenshots/01-cockpit.png`, `01-cockpit-full.png`, `02-report.png`, `03-settings.png`, `04-accounts.png`

## 4. MetaApi 연결

| 확인 | 결과 |
|---|---|
| 토큰 인증 | 통과 (401 없음) |
| `account-information` | **504 TimeoutError — 계좌가 브로커에 연결(Deployed)되지 않음** |
| CORS | `access-control-allow-origin: *` (웹에서 직접 호출 가능) |

→ 실계좌 연동 검증은 MetaApi 대시보드에서 계좌 배포 후 가능. 그 전까지 MT5 데모/가상 데모로 동작.

## 5. 배포 검증

| 항목 | 결과 |
|---|---|
| 저장소 | https://github.com/hw3238/fx-scalp-bot (public, `main` 38… 커밋) |
| Pages | https://hw3238.github.io/fx-scalp-bot/ — HTTP 200, 조종석/리포트/설정 렌더, 콘솔 에러 0 |
| Release | https://github.com/hw3238/fx-scalp-bot/releases/tag/v1.0.0 — `fx-scalp-bot-public-v1.0.0.apk` (3,249,903 bytes) 첨부 |
| 공개 APK 토큰 | 없음 (번들 내 토큰 문자열 0건) |
| 개인 APK 토큰 | 포함 (`assets/public/assets/index-*.js`) — 저장소·릴리스 업로드 금지 |
| 개인 APK 전달본 | `/workspace/downloads/fx-scalp-bot.apk` |
