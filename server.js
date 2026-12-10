import 'dotenv/config';
import express from 'express';
import session from 'express-session';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const uploadDir = path.join(dataDir, 'uploads');
const outputDir = path.join(dataDir, 'exports');
const dbFile = path.join(dataDir, 'store.json');
const port = Number(process.env.PORT || 3000);
const maxUpload = Number(process.env.MAX_UPLOAD_MB || 2048) * 1024 * 1024;
const appOrigin = process.env.APP_ORIGIN || '';

await fs.mkdir(uploadDir, { recursive: true });
await fs.mkdir(outputDir, { recursive: true });

async function readStore() {
  try { return JSON.parse(await fs.readFile(dbFile, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return { users: {}, videos: {}, clips: {} }; throw e; }
}
let store = await readStore();
let writeChain = Promise.resolve();
function persist() {
  writeChain = writeChain.then(async () => {
    const tmp = dbFile + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
    await fs.rename(tmp, dbFile);
  });
  return writeChain;
}
const scrypt = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
const equalHash = (a, b) => {
  try { return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex')); }
  catch { return false; }
};
const safeUser = u => ({ id: u.id, username: u.username });
const requireAuth = (req, res, next) => req.session.userId ? next() : res.status(401).json({ error: 'Faça login para continuar.' });
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(session({
  name: 'clipzone.sid',
  secret: process.env.SESSION_SECRET || (() => { throw new Error('Defina SESSION_SECRET no ambiente.'); })(),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 86400000 }
}));
const upload = multer({
  dest: uploadDir,
  limits: { fileSize: maxUpload, files: 1 },
  fileFilter(_req, file, cb) {
    if (!file.mimetype.startsWith('video/')) return cb(new Error('Envie um arquivo de vídeo válido.'));
    cb(null, true);
  }
});

app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.get('/api/me', (req, res) => {
  const user = Object.values(store.users).find(u => u.id === req.session.userId);
  res.json({ user: user ? safeUser(user) : null });
});
app.post('/api/register', async (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!/^[a-z0-9._@-]{3,40}$/.test(username)) return res.status(400).json({ error: 'Usuário inválido (3–40 caracteres).' });
  if (password.length < 10 || password.length > 128) return res.status(400).json({ error: 'Use uma senha entre 10 e 128 caracteres.' });
  if (store.users[username]) return res.status(409).json({ error: 'Esse usuário já existe.' });
  const salt = crypto.randomBytes(16).toString('hex');
  const user = { id: crypto.randomUUID(), username, salt, hash: scrypt(password, salt), createdAt: Date.now() };
  store.users[username] = user;
  await persist();
  req.session.regenerate(err => {
    if (err) return res.status(500).json({ error: 'Não foi possível iniciar a sessão.' });
    req.session.userId = user.id;
    res.json({ user: safeUser(user) });
  });
});
app.post('/api/login', (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const user = store.users[username];
  if (!user || !equalHash(scrypt(password, user.salt), user.hash)) return res.status(401).json({ error: 'Usuário ou senha incorretos.' });
  req.session.regenerate(err => {
    if (err) return res.status(500).json({ error: 'Não foi possível iniciar a sessão.' });
    req.session.userId = user.id;
    res.json({ user: safeUser(user) });
  });
});
app.post('/api/logout', requireAuth, (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get('/api/projects', requireAuth, (_req, res) => {
  const uid = _req.session.userId;
  res.json({ videos: Object.values(store.videos).filter(v => v.owner === uid), clips: Object.values(store.clips).filter(c => c.owner === uid) });
});
app.post('/api/videos', requireAuth, upload.single('video'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Nenhum vídeo recebido.' });
  const id = crypto.randomUUID();
  const ext = path.extname(req.file.originalname).replace(/[^.a-zA-Z0-9]/g, '').slice(0, 12) || '.video';
  const dest = path.join(uploadDir, `${id}${ext}`);
  await fs.rename(req.file.path, dest);
  const video = { id, owner: req.session.userId, name: path.basename(req.file.originalname), size: req.file.size, mime: req.file.mimetype, path: dest, createdAt: Date.now(), status: 'uploaded' };
  store.videos[id] = video;
  await persist();
  res.status(201).json({ video: { ...video, path: undefined } });
});
app.delete('/api/videos/:id', requireAuth, async (req, res) => {
  const v = store.videos[req.params.id];
  if (!v || v.owner !== req.session.userId) return res.status(404).json({ error: 'Vídeo não encontrado.' });
  await fs.rm(v.path, { force: true });
  delete store.videos[v.id];
  await persist();
  res.json({ ok: true });
});

async function run(command, args) {
  await new Promise((resolve, reject) => {
    const p = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', d => { err += d.toString(); if (err.length > 4000) err = err.slice(-4000); });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve() : reject(new Error(err || `${command} terminou com código ${code}`)));
  });
}
function ownedVideo(req, res) {
  const video = store.videos[req.params.id];
  if (!video || video.owner !== req.session.userId) { res.status(404).json({ error: 'Vídeo não encontrado.' }); return null; }
  return video;
}
async function transcribe(video) {
  if (!process.env.AI_API_URL || !process.env.AI_API_KEY) throw new Error('Configure AI_API_URL e AI_API_KEY para ativar transcrição.');
  const form = new FormData();
  const bytes = await fs.readFile(video.path);
  form.append('file', new Blob([bytes], { type: video.mime }), video.name);
  form.append('model', process.env.TRANSCRIPTION_MODEL || 'whisper-1');
  form.append('response_format', 'verbose_json');
  const response = await fetch(new URL('/v1/audio/transcriptions', process.env.AI_API_URL), { method: 'POST', headers: { Authorization: `Bearer ${process.env.AI_API_KEY}` }, body: form });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || data.error || `Transcrição falhou (${response.status}).`);
  return data;
}
async function rankMoments(transcript, duration) {
  const url = new URL('/v1/chat/completions', process.env.AI_API_URL);
  const response = await fetch(url, {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.AI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.AI_MODEL || 'gpt-4o-mini', temperature: 0.2,
      messages: [
        { role: 'system', content: 'Você é editor de clipes. Use somente trechos sustentados pela transcrição e tempos fornecidos. Não prometa viralização. Responda apenas JSON válido com {"moments":[{"start":number,"end":number,"title":string,"reason":string,"score":number,"platforms":string[]}]}.' },
        { role: 'user', content: `Duração do vídeo: ${duration}s. Transcrição com timestamps: ${JSON.stringify(transcript.segments || [])}. Selecione até 3 momentos independentes, contextualizados, com duração de 15 a 60 segundos, ajustando limites a frases completas. Score é estimativa de potencial (0–100), nunca garantia. Use só tempos e texto existentes.` }
      ]
    })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || `Análise falhou (${response.status}).`);
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new Error('A IA não retornou uma análise utilizável.');
  const parsed = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  return (parsed.moments || []).slice(0, 3).map(m => ({
    start: Math.max(0, Number(m.start)), end: Math.min(duration, Number(m.end)), title: String(m.title || 'Momento'),
    reason: String(m.reason || ''), score: Math.max(0, Math.min(100, Number(m.score) || 0)), platforms: Array.isArray(m.platforms) ? m.platforms.slice(0, 3) : []
  })).filter(m => Number.isFinite(m.start) && Number.isFinite(m.end) && m.end > m.start);
}
app.post('/api/videos/:id/analyze', requireAuth, async (req, res) => {
  const video = ownedVideo(req, res); if (!video) return;
  if (!process.env.AI_API_KEY || !process.env.AI_API_URL) return res.status(503).json({ error: 'Configure AI_API_URL e AI_API_KEY para usar a análise por IA.' });
  try {
    video.status = 'analyzing'; await persist();
    const probe = await new Promise((resolve, reject) => {
      const p = spawn(process.env.FFPROBE_PATH || 'ffprobe', ['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',video.path]);
      let out = ''; p.stdout.on('data', d => out += d); p.on('error', reject); p.on('close', c => c === 0 ? resolve(Number(out.trim())) : reject(new Error('Não foi possível ler duração do vídeo.')));
    });
    const transcription = await transcribe(video);
    const moments = await rankMoments(transcription, probe);
    video.duration = probe; video.transcript = transcription.text || ''; video.moments = moments; video.status = 'ready';
    await persist();
    res.json({ duration: probe, transcript: video.transcript, moments, scoreIsEstimate: true });
  } catch (e) { video.status = 'error'; await persist(); res.status(502).json({ error: e.message || 'Análise falhou.' }); }
});
app.post('/api/videos/:id/clips', requireAuth, async (req, res) => {
  const video = ownedVideo(req, res); if (!video) return;
  const start = Number(req.body?.start), end = Number(req.body?.end);
  const width = Number(req.body?.width || 720), height = Number(req.body?.height || 1280);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end - start > 180) return res.status(400).json({ error: 'Intervalo inválido (máximo de 180 segundos).' });
  if (![720,1080,1280].includes(width) || ![720,1080,1280].includes(height)) return res.status(400).json({ error: 'Resolução não permitida.' });
  const id = crypto.randomUUID(), target = path.join(outputDir, `${id}.mp4`);
  try {
    await run(process.env.FFMPEG_PATH || 'ffmpeg', ['-y','-ss',String(start),'-i',video.path,'-t',String(end-start),'-vf',`scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`,'-c:v','libx264','-preset','veryfast','-crf','23','-c:a','aac','-movflags','+faststart',target]);
    const clip = { id, owner: req.session.userId, videoId: video.id, name: `${path.parse(video.name).name}-clip.mp4`, path: target, start, end, format: `${width}x${height}`, createdAt: Date.now() };
    store.clips[id] = clip; await persist();
    res.status(201).json({ clip: { ...clip, path: undefined }, download: `/api/clips/${id}/download` });
  } catch (e) { await fs.rm(target, { force: true }); res.status(500).json({ error: e.message || 'Não foi possível exportar o clipe.' }); }
});
app.get('/api/clips/:id/download', requireAuth, async (req, res) => {
  const clip = store.clips[req.params.id];
  if (!clip || clip.owner !== req.session.userId) return res.status(404).json({ error: 'Clipe não encontrado.' });
  res.download(clip.path, clip.name);
});
app.delete('/api/clips/:id', requireAuth, async (req, res) => {
  const clip = store.clips[req.params.id];
  if (!clip || clip.owner !== req.session.userId) return res.status(404).json({ error: 'Clipe não encontrado.' });
  await fs.rm(clip.path, { force: true }); delete store.clips[clip.id]; await persist(); res.json({ ok: true });
});

if (appOrigin) app.use((req, res, next) => { res.setHeader('Access-Control-Allow-Origin', appOrigin); res.setHeader('Access-Control-Allow-Credentials', 'true'); if (req.method === 'OPTIONS') return res.sendStatus(204); next(); });
app.use(express.static(__dirname));
app.use((err, _req, res, _next) => {
  const status = err instanceof multer.MulterError ? (err.code === 'LIMIT_FILE_SIZE' ? 413 : 400) : 400;
  res.status(status).json({ error: err.message || 'Erro na solicitação.' });
});
app.listen(port, '0.0.0.0', () => console.log(`ClipZone disponível na porta ${port}`));
