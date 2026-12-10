import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';

const dir = path.resolve(process.env.DATA_DIR || './data');
fs.mkdirSync(dir, { recursive: true });
export const db = new Database(path.join(dir, 'clipzone.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 10000');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
 sid TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS projects (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'clipper', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS media (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, filename TEXT NOT NULL,
 mime TEXT NOT NULL, size INTEGER NOT NULL, duration REAL, transcript TEXT, transcript_json TEXT,
 visual_notes TEXT, status TEXT NOT NULL DEFAULT 'uploaded', created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_owner ON media(owner_id, created_at);
CREATE TABLE IF NOT EXISTS jobs (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 media_id TEXT REFERENCES media(id) ON DELETE CASCADE, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', progress INTEGER NOT NULL DEFAULT 0,
 stage TEXT NOT NULL DEFAULT 'Na fila', input_json TEXT NOT NULL DEFAULT '{}', result_json TEXT, error TEXT,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_queue ON jobs(status, created_at);
CREATE TABLE IF NOT EXISTS clips (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title TEXT NOT NULL, start REAL NOT NULL, end REAL NOT NULL, score INTEGER, reason TEXT,
 platforms_json TEXT NOT NULL DEFAULT '[]', filename TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS timelines (
 project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL DEFAULT 1, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL
);
`);
export const now = () => Date.now();
export const json = value => JSON.stringify(value ?? null);
export function safeProject(row) { return row && { id: row.id, title: row.title, mode: row.mode, createdAt: row.created_at, updatedAt: row.updated_at }; }
export function safeMedia(row) { return row && { id: row.id, projectId: row.project_id, name: row.name, mime: row.mime, size: row.size, duration: row.duration, status: row.status, createdAt: row.created_at }; }
export function safeJob(row) { return row && { id: row.id, type: row.type, status: row.status, progress: row.progress, stage: row.stage, error: row.error, result: row.result_json ? JSON.parse(row.result_json) : null, createdAt: row.created_at, updatedAt: row.updated_at }; }
export function safeClip(row) { return row && { id: row.id, projectId: row.project_id, mediaId: row.media_id, title: row.title, start: row.start, end: row.end, score: row.score, reason: row.reason, platforms: JSON.parse(row.platforms_json || '[]'), downloadUrl: row.filename ? `/api/clips/${row.id}/download` : null, createdAt: row.created_at }; }
