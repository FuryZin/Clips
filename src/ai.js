import OpenAI from 'openai';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { spawn } from 'node:child_process';

function client() {
  const apiKey = process.env.AI_API_KEY;
  if (!apiKey) throw new Error('IA não configurada: defina AI_API_KEY.');
  return new OpenAI({ apiKey, baseURL: process.env.AI_BASE_URL || undefined, timeout: 180000, maxRetries: 2 });
}
const parseJSON = text => {
  const cleaned = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(cleaned); } catch {
    const a = cleaned.indexOf('{'), b = cleaned.lastIndexOf('}');
    if (a >= 0 && b > a) return JSON.parse(cleaned.slice(a, b + 1));
    throw new Error('A IA não retornou JSON válido.');
  }
};
export async function transcribe(file, mime, language = 'pt') {
  const c = client();
  const model = process.env.TRANSCRIPTION_MODEL || 'whisper-1';
  const result = await c.audio.transcriptions.create({
    file: createReadStream(file), model,
    response_format: 'verbose_json',
    ...(model === 'whisper-1' && language ? { language } : {})
  });
  return { text: result.text || '', language: result.language || language, segments: result.segments || [], words: result.words || [] };
}
export async function transcribeLong(file, workDir, language='pt') {
  const pattern=pathJoin(workDir,'audio-%03d.mp3');
  await new Promise((resolve,reject)=>{const p=spawn(process.env.FFMPEG_PATH||'ffmpeg',['-y','-i',file,'-f','segment','-segment_time','600','-reset_timestamps','1','-c','copy',pattern],{stdio:['ignore','ignore','pipe']});let err='';p.stderr.on('data',d=>err=(err+d).slice(-3000));p.once('error',reject);p.once('close',c=>c===0?resolve():reject(new Error(err||'Não foi possível dividir o áudio em partes.')))});
  const files=(await fs.readdir(workDir)).filter(n=>/^audio-\d{3}\.mp3$/.test(n)).sort();
  if(!files.length)throw new Error('Não foi possível preparar o áudio para transcrição.');
  const segments=[],words=[],texts=[];let seconds=0;
  for(const name of files){const part=await transcribe(pathJoin(workDir,name),'audio/mpeg',language);texts.push(part.text);for(const s of part.segments)segments.push({...s,start:Number(s.start)+seconds,end:Number(s.end)+seconds});for(const w of part.words)words.push({...w,start:Number(w.start)+seconds,end:Number(w.end)+seconds});seconds+=600;}
  return {text:texts.join(' ').trim(),language,segments,words};
}
function pathJoin(a,b){return `${a.replace(/[\\/]$/,'')}/${b}`}
async function extractFrames(file, dir, duration) {
  const count = Math.max(2, Math.min(8, Math.ceil(duration / 90)));
  const frames = [];
  for (let i = 0; i < count; i++) {
    const t = Math.max(0.1, Math.min(duration - 0.1, duration * (i + 0.5) / count));
    const out = `${dir}/frame-${i}.jpg`;
    await new Promise((resolve, reject) => {
      const p = spawn(process.env.FFMPEG_PATH || 'ffmpeg', ['-y','-ss',String(t),'-i',file,'-frames:v','1','-vf','scale=640:-2','-q:v','5',out], { stdio: 'ignore' });
      p.once('error', reject); p.once('close', c => c === 0 ? resolve() : reject(new Error('Falha ao capturar frames para análise visual.')));
    });
    frames.push({ at: t, data: (await fs.readFile(out)).toString('base64') });
  }
  return frames;
}
export async function analyzeVideo({ file, workDir, duration, transcript }) {
  const c = client();
  const frames = await extractFrames(file, workDir, duration);
  const parts = [
    { type: 'text', text: `Analise a transcrição e os frames amostrados. Idioma: português brasileiro. Não afirme eventos visuais que não aparecem nos frames e não prometa viralização. Ache momentos autônomos, engraçados, surpreendentes, emocionais, úteis ou intensos. Preserve frases completas com base nos timestamps. Duração ${duration}s. Transcrição: ${JSON.stringify(transcript.segments).slice(0, 45000)}. Frames e seus tempos: ${frames.map((f, i) => `frame ${i + 1} em ${f.at}s`).join(', ')}. Responda SOMENTE JSON: {"moments":[{"start":0,"end":20,"title":"...","reason":"...","score":0,"platforms":["Reels"],"visualSummary":"..."}],"visualSummary":"..."}. Gere no máximo 15 momentos em ordem decrescente de score. score é estimativa 0-100.` },
    ...frames.map(f => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${f.data}`, detail: 'low' } }))
  ];
  const response = await c.chat.completions.create({
    model: process.env.VISION_MODEL || process.env.AI_MODEL || 'gpt-4o-mini', temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: 'Você é um assistente editorial audiovisual. Evidencie incertezas, nunca invente fala ou acontecimentos.' }, { role: 'user', content: parts }]
  });
  const data = parseJSON(response.choices?.[0]?.message?.content);
  const moments = (data.moments || []).map(m => ({
    start: Math.max(0, Number(m.start) || 0), end: Math.min(duration, Number(m.end) || 0),
    title: String(m.title || 'Momento interessante').slice(0, 120), reason: String(m.reason || '').slice(0, 600),
    score: Math.max(0, Math.min(100, Math.round(Number(m.score) || 0))), platforms: Array.isArray(m.platforms) ? m.platforms.slice(0, 3) : [], visualSummary: String(m.visualSummary || '').slice(0, 500)
  })).filter(m => m.end > m.start).sort((a,b) => b.score-a.score).slice(0,15);
  return { moments, visualSummary: String(data.visualSummary || ''), sampledFrames: frames.length };
}
export async function editTimeline({ command, timeline, transcript }) {
  const c = client();
  const response = await c.chat.completions.create({
    model: process.env.AI_MODEL || 'gpt-4o-mini', temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: 'Você é assistente de edição. Retorne apenas JSON com {"summary":"...","changes":[{"type":"trim|remove_silence|caption|zoom|speed|color|audio_cleanup","start":0,"end":4,"value":{}}],"timeline":{...}}. A timeline tem mediaId,duration,tracks[], clips[]. Nunca use caminhos de arquivo. Preserve ids e dados não relacionados. Só proponha alterações reversíveis. Se não conseguir aplicar algo, coloque em unsupported[].' },
      { role: 'user', content: JSON.stringify({ command, timeline, transcript: (transcript || '').slice(0, 20000) }) }
    ]
  });
  return parseJSON(response.choices?.[0]?.message?.content);
}
export async function generateThumbnail({ prompt, frameBase64 }) {
  const c = client();
  const model = process.env.IMAGE_MODEL || 'gpt-image-1';
  const fullPrompt = `Crie uma thumbnail de vídeo de alto impacto, composição limpa e legível, sem letras deformadas. Instrução do usuário: ${prompt}. Não inclua logotipos de terceiros.`;
  if (frameBase64 && process.env.IMAGE_EDIT_SUPPORTED === 'true') {
    const blob = new Blob([Buffer.from(frameBase64, 'base64')], { type: 'image/png' });
    const result = await c.images.edit({ model, image: blob, prompt: fullPrompt, size: '1536x1024' });
    return result.data?.[0]?.b64_json;
  }
  const result = await c.images.generate({ model, prompt: fullPrompt, size: '1536x1024' });
  return result.data?.[0]?.b64_json;
}
