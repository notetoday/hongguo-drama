import process from 'node:process';
import hongguo from '../src/native/hongguo.js';

const server = String(process.env.HONGGUO_SERVER || '').replace(/\/+$/, '');
const token = String(process.env.HONGGUO_AGENT_TOKEN || '').trim();
if (!/^https?:\/\//.test(server) || !token) {
  console.error('请设置 HONGGUO_SERVER（如 https://你的域名）和 HONGGUO_AGENT_TOKEN');
  process.exit(1);
}

const headers = { 'x-source-token': token };
let stopping = false;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readSource(vid, sid) {
  const first = await hongguo.fetchPlayUrlSingle(vid, sid, { quality: '720p', allowLowerQuality: true });
  if (first?.url) return first;
  const fallback = await hongguo.fetchPlayUrlSingle(vid, sid, { quality: 'auto', allowLowerQuality: true });
  return fallback?.url ? fallback : first;
}

async function postResult(id, result, error) {
  const response = await fetch(`${server}/api/source-result`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ id, result, error }),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`结果提交失败 HTTP ${response.status}`);
}

async function loop() {
  let backoff = 3000;
  while (!stopping) {
    let response;
    try {
      response = await fetch(`${server}/api/source-next`, {
        headers,
        signal: AbortSignal.timeout(35000),
      });
    } catch (error) {
      console.error(`连接服务器失败：${error?.message || error}`);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 30000);
      continue;
    }
    backoff = 3000;
    if (response.status === 204) continue;
    if (!response.ok) {
      console.error(`取源轮询失败：HTTP ${response.status}`);
      await sleep(backoff);
      continue;
    }
    const { job } = await response.json().catch(() => ({}));
    if (!job?.id || !job?.vid) continue;
    console.log(`取源：分集 ${job.vid}`);
    try {
      const play = await readSource(String(job.vid), String(job.sid || ''));
      if (!play?.url) throw new Error(play?.error || '未取得片源');
      await postResult(job.id, {
        url: play.url,
        userAgent: play.userAgent || '',
        referer: play.referer || '',
        codec: play.codec || '',
        quality: play.quality || '',
        title: play.title || '',
        contentKey: play.contentKey || '',
      });
      console.log(`已提交：分集 ${job.vid}（${play.quality || play.codec || '片源'}）`);
    } catch (error) {
      console.error(`取源失败：分集 ${job.vid}：${String(error?.message || error).slice(0, 120)}`);
      await postResult(job.id, null, String(error?.message || error).slice(0, 200)).catch(() => {});
    }
  }
}

console.log(`取源助手已启动：${server}`);
loop().catch((error) => {
  console.error(error);
  process.exit(1);
});
