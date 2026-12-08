### Security — unzipper lifted to 0.12.5 (GHSA-2756-j7rr-9464) (2026-12-08)

The advisory published on 2026-12-07 (high, CWE-22, `unzipper` up to 0.12.3) failed the
required `audit (high+critical block) (middleware)` check for every core PR. `unzipper` reaches
the middleware only through ExcelJS 4.4.0 (latest), which declares `^0.10.11`; a new `overrides`
entry in `middleware/package.json` resolves it to 0.12.5. The lockfile drops `fstream`,
`rimraf` 2 and the other 0.10 dependencies, lifts `bluebird` from 3.4.7 to 3.7.2 (used only by
`unzipper`) and adds `node-int64` and a nested `fs-extra` 11.3.1. The vulnerable code was not reachable:
it sits in `unzipper.Extract`, ExcelJS calls only `unzipper.Parse` from its streaming
`WorkbookReader`, and the kernel reads workbooks with `workbook.xlsx.load` (JSZip). Archives
the kernel writes to disk go through `src/plugins/zipExtractor.ts` (yauzl). The guard test
`test/unzipperAdvisoryGuard.test.ts` keeps the lockfile at 0.12.4 or later and kernel source
(`src/`, `packages/`, `sidecars/`, `scripts/`) off `unzipper` and the ExcelJS streaming reader,
which with `unzipper` 0.12 also stops early on small workbooks. No audit exception, no migration, no new
environment variable. The desktop workspace already resolves `unzipper` 0.12.5 (dev only).
