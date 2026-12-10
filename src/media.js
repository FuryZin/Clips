import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
export function run(command, args, onProgress) {
  return new Promise((resolve, reject) => {
    const p = spawn(command, args, { stdio: ['ignore','ignore','pipe'] });
    let stderr = '';
    p.stderr.on('data', chunk => {
      const s = chunk.toString(); stderr = (stderr + s).slice(-8000);
      const time = s.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (time && onProgress) onProgress(Number(time[1])*3600 + Number(time[2])*60 + Number(time[3]));
    });
    p.once('error', reject);
    p.once('close', code => code === 0 ? resolve() : reject(new Error(stderr || `${command} terminou com código ${code}`)));
  });
}
export async function probe(file) {
  const { stdout } = await new Promise((resolve,reject) => {
    const p = spawn(ffprobe,['-v','error','-show_entries','format=duration:stream=codec_type,width,height','-of','json',file],{stdio:['ignore','pipe','ignore']});
    let out=''; p.stdout.on('data',d=>out+=d); p.once('error',reject); p.once('close',c=>c===0?resolve({stdout:out}):reject(new Error('FFprobe não conseguiu ler o arquivo.')));
  });
  const data = JSON.parse(stdout); const video = data.streams?.find(s=>s.codec_type==='video');
  const duration = Number(data.format?.duration);
  if (!video || !Number.isFinite(duration)) throw new Error('Arquivo sem faixa de vídeo ou duração válida.');
  return { duration, width: video.width, height: video.height };
}
export async function extractAudio(video, out) { await run(ffmpeg,['-y','-i',video,'-vn','-ac','1','-ar','16000','-b:a','64k',out]); }
function srtTime(value) { const n=Math.max(0,Math.round(value*1000)); const h=Math.floor(n/3600000),m=Math.floor(n/60000)%60,s=Math.floor(n/1000)%60,ms=n%1000; return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(ms).padStart(3,'0')}`; }
export function makeSrt(segments, start, end) {
  return segments.filter(s=>s.end>start&&s.start<end).map((s,i)=>`${i+1}\n${srtTime(Math.max(0,s.start-start))} --> ${srtTime(Math.min(end,s.end)-start)}\n${String(s.text||'').trim()}\n`).join('\n');
}
export async function exportClip({ source, output, start, end, width=720, height=1280, segments=[], caption='', subtitleStyle='classic' }) {
  if (end<=start || end-start>600) throw new Error('Duração do corte inválida (máximo de 10 minutos).');
  if (![[720,1280],[1080,1920],[1080,1080],[1280,720],[1920,1080]].some(([w,h])=>w===width&&h===height)) throw new Error('Resolução/formato não permitido.');
  const srtFile = `${output}.${crypto.randomUUID()}.srt`;
  const srt = makeSrt(segments,start,end);
  const args=['-y','-ss',String(start),'-i',source,'-t',String(end-start)];
  let vf=`scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`;
  if (caption) vf += `,drawtext=text='${caption.replace(/[\\:'%\[\]]/g,'\\$&').slice(0,160)}':fontcolor=white:fontsize=${Math.round(width/18)}:borderw=3:bordercolor=black:x=(w-text_w)/2:y=h*0.78`;
  if (srt) { await fs.writeFile(srtFile,srt); vf += `,subtitles='${srtFile.replace(/\\/g,'/').replace(/:/g,'\\:')}'`; }
  args.push('-vf',vf,'-c:v','libx264','-preset',process.env.FFMPEG_PRESET||'veryfast','-crf','21','-c:a','aac','-b:a','160k','-movflags','+faststart',output);
  try { await run(ffmpeg,args); } finally { await fs.rm(srtFile,{force:true}); }
}
export async function extractThumbnailFrame(video, at, output) { await run(ffmpeg,['-y','-ss',String(Math.max(0,at)),'-i',video,'-frames:v','1','-vf','scale=1280:-2','-q:v','2',output]); }
export async function concatTimeline({ clips, output }) {
  if (!clips.length) throw new Error('A timeline está vazia.');
  const list = path.join(path.dirname(output),`.concat-${crypto.randomUUID()}.txt`);
  await fs.writeFile(list,clips.map(p=>`file '${path.resolve(p).replaceAll("'","'\\''")}'`).join('\n'));
  try { await run(ffmpeg,['-y','-f','concat','-safe','0','-i',list,'-c:v','libx264','-preset','veryfast','-crf','21','-c:a','aac','-movflags','+faststart',output]); }
  finally { await fs.rm(list,{force:true}); }
}
