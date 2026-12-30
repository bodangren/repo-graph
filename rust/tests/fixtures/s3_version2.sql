-- A graph of version 2 for one file, `src/a.ts`. `__ROOT__` is the project directory.
CREATE TABLE nodes (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  line_start INTEGER,
  line_end INTEGER,
  summary TEXT,
  documentation TEXT,
  tags TEXT,
  complexity TEXT,
  language_notes TEXT,
  layer_id TEXT,
  package_id TEXT
);
CREATE TABLE edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  type TEXT NOT NULL,
  direction TEXT NOT NULL,
  weight REAL DEFAULT 0.5,
  metadata TEXT
);
CREATE TABLE layers (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, node_ids TEXT);
CREATE TABLE tour_steps (order_index INTEGER PRIMARY KEY, title TEXT NOT NULL, description TEXT, node_ids TEXT);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT, schema_version TEXT, commit_sha TEXT);
CREATE TABLE files (
  path TEXT PRIMARY KEY,
  content_hash TEXT NOT NULL,
  size INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  indexed_at INTEGER NOT NULL,
  node_count INTEGER NOT NULL DEFAULT 0,
  errors TEXT
);
CREATE TABLE reach (
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 3),
  extra_paths TEXT,
  PRIMARY KEY (source, target)
);
CREATE VIRTUAL TABLE nodes_fts USING fts5(id, name, file_path, summary, documentation, tags, content='nodes', content_rowid='rowid');
CREATE INDEX idx_files_path ON files(path);
CREATE INDEX idx_files_modified_at ON files(modified_at);
CREATE INDEX idx_edges_source_type ON edges(source, type);
CREATE INDEX idx_edges_target_type ON edges(target, type);
CREATE INDEX idx_edges_type ON edges(type);
CREATE INDEX idx_reach_source_depth ON reach(source, depth);
CREATE INDEX idx_reach_target_depth ON reach(target, depth);
CREATE INDEX idx_nodes_type ON nodes(type);
CREATE INDEX idx_nodes_name ON nodes(name);
CREATE INDEX idx_nodes_file_path ON nodes(file_path);
CREATE INDEX idx_nodes_layer_id ON nodes(layer_id);
CREATE INDEX idx_edges_source ON edges(source);
CREATE INDEX idx_edges_source_target ON edges(source, target);
CREATE INDEX idx_edges_target ON edges(target);

INSERT INTO nodes (id, type, name, file_path, line_start, line_end, package_id) VALUES
  ('file:__ROOT__/src/a.ts', 'file', 'a.ts', '__ROOT__/src/a.ts', 1, 8, 'project');
INSERT INTO nodes (id, type, name, file_path, line_start, line_end, tags, complexity, package_id) VALUES
  ('function:__ROOT__/src/a.ts:helper', 'function', 'helper', '__ROOT__/src/a.ts', 1, 3, '["exported"]', 'simple', 'project'),
  ('function:__ROOT__/src/a.ts:run', 'function', 'run', '__ROOT__/src/a.ts', 5, 7, '["exported"]', 'simple', 'project');
INSERT INTO edges (source, target, type, direction, weight, metadata) VALUES
  ('file:__ROOT__/src/a.ts', 'function:__ROOT__/src/a.ts:helper', 'contains', 'forward', 1.0, NULL),
  ('file:__ROOT__/src/a.ts', 'function:__ROOT__/src/a.ts:run', 'contains', 'forward', 1.0, NULL),
  ('function:__ROOT__/src/a.ts:run', 'function:__ROOT__/src/a.ts:helper', 'calls', 'forward', 1.0, '{"resolution":"resolved","expression":"helper"}');
INSERT INTO files VALUES ('__ROOT__/src/a.ts', 'sha256:0', 0, 0, 0, 3, NULL);
INSERT INTO meta (key, value) VALUES
  ('project_root', '__ROOT__'),
  ('graph', '{"schemaVersion":"2.0.0","commitSha":null,"lastIndexedAt":1}'),
  ('contract_layer_initialized', '1'),
  ('reach_state', '{"format":"2","reachRows":1,"depthSum":1,"nodes":3,"unsafe":false}');
INSERT INTO reach VALUES ('function:__ROOT__/src/a.ts:run', 'function:__ROOT__/src/a.ts:helper', 1, NULL);
INSERT INTO nodes_fts (nodes_fts) VALUES ('rebuild');
