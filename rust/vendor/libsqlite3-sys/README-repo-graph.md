# Local changes to libsqlite3-sys 0.38.2

- `sqlite3/` holds the official SQLite 3.53.0 amalgamation, the version inside Bun 1.3.14. Both have the source ID
  `2026-04-09 11:41:38 4525003a53a7fc63ca75c59b22c79608659ca12f0131f52c18637f829977f20b`.
- `build.rs` compiles it with Bun's options, so that `query` accepts the same SQL and gives the same results.
  The published crate enables foreign keys, for example, which Bun does not.
- Files for SQLCipher and WebAssembly are removed.
