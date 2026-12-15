# Changelog

## [0.2.0](https://github.com/allenthich/line-sandbox/compare/v0.1.0...v0.2.0) (2026-12-15)


### ⚠ BREAKING CHANGES

* **server:** Generated channel secrets and tokens carry sb_secret_, sb_token_, sb_login_, and sb_utok_ prefixes, so a generated secret is no longer 32 hex digits. Seed channelSecret if your app validates that format. After an unfollow event, broadcasts skip the user, pushes and multicasts return 200 but are not stored, and GET /v2/bot/profile returns 404. Linking a rich menu to one unknown user returns 200 and links nothing, instead of 404. The SQLite schema upgrades in place on first start and can't be downgraded: back up a persistent volume before you upgrade.

### Features

* add provider workspaces to the simulator and loginChannelId to the LIFF adapter ([#10](https://github.com/allenthich/line-sandbox/issues/10)) ([ff45a89](https://github.com/allenthich/line-sandbox/commit/ff45a899ef711620350af2aad01a38240410a288))
* **server:** model providers and LINE Login channels ([#9](https://github.com/allenthich/line-sandbox/issues/9)) ([fb5b6f0](https://github.com/allenthich/line-sandbox/commit/fb5b6f00d14b9322a91b55c137574b3310bff84b))

## 0.1.0 (2026-12-14)


### Features

* add Effect v4 LINE sandbox emulator and LIFF adapter ([fdf0fcc](https://github.com/allenthich/line-sandbox/commit/fdf0fcc3ce2ee912d0d1210ebf428ac6f5a63f58))
* **liff:** add drop-in default liff export and configureLiff ([0c38cc1](https://github.com/allenthich/line-sandbox/commit/0c38cc1ca3a90e026d4a81ccacab8083d0799576))
* **server:** accept a fixed LIFF ID when seeding a channel ([#4](https://github.com/allenthich/line-sandbox/issues/4)) ([991de8c](https://github.com/allenthich/line-sandbox/commit/991de8cdef98c44b55b2b84fc3f44c089dd82e0e))
* **server:** emulate bulk rich menu link and unlink ([#3](https://github.com/allenthich/line-sandbox/issues/3)) ([eddc9a8](https://github.com/allenthich/line-sandbox/commit/eddc9a8d0f68462da5419da7674339f8705735f9))


### Bug Fixes

* **server:** honor the hidden attribute in the simulator ([#2](https://github.com/allenthich/line-sandbox/issues/2)) ([2aafde8](https://github.com/allenthich/line-sandbox/commit/2aafde84676523470f0e4d4c4849159030b2f80a))
