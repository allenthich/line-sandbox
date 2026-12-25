# Changelog

## [0.3.0](https://github.com/allenthich/line-sandbox/compare/v0.2.0...v0.3.0) (2026-12-25)


### Features

* **server:** index deliveries, filter by userId, and expose blocked channels ([#16](https://github.com/allenthich/line-sandbox/issues/16)) ([c4c884b](https://github.com/allenthich/line-sandbox/commit/c4c884b15212503eb4fb316b3fa426332024ca08))
* **server:** list channels under their provider in the simulator ([#13](https://github.com/allenthich/line-sandbox/issues/13)) ([456dfec](https://github.com/allenthich/line-sandbox/commit/456dfec9b09f98c75feb9415c28d412a2645cdda))
* **server:** open a LIFF app as a chosen user ([#12](https://github.com/allenthich/line-sandbox/issues/12)) ([9c00107](https://github.com/allenthich/line-sandbox/commit/9c001077f25a35560c9469d26e1ca4cdc702539a))
* **server:** redesign simulator as responsive Studio Editor ([#17](https://github.com/allenthich/line-sandbox/issues/17)) ([581bd56](https://github.com/allenthich/line-sandbox/commit/581bd56977109f14f227fe05187a5f01c3d7cd14))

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
