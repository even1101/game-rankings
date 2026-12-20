// Sushi Escape — leaderboard relay (Cloudflare Worker)
// Lets players submit a score without a GitHub account: the worker opens the issue with its own token.
//
// Setup (Cloudflare dashboard → Workers → Create → paste this file):
//   Secret   GITHUB_TOKEN  a fine-grained personal access token limited to even1101/sushi-stealth,
//                          permission "Issues: Read and write" only
//   Variable REPO          even1101/sushi-stealth
//   Variable ALLOW_ORIGIN  the site the game runs on, e.g. https://even1101.github.io
// Then put the worker URL in CONFIG.relayUrl inside index.html.

const TIERS = { easy: '簡單', normal: '正常', hard: '困難', boss: '魔王', god: '神級' };
const tierOf = v => (v > 100 ? 'god' : v > 90 ? 'boss' : v > 65 ? 'hard' : v > 35 ? 'normal' : 'easy');
const lastHit = new Map(); // best-effort per-IP throttle (resets when the worker restarts)

export default {
  async fetch(req, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOW_ORIGIN || '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    const reply = (msg, status = 200, json = false) =>
      new Response(msg, { status, headers: { ...cors, 'Content-Type': json ? 'application/json' : 'text/plain' } });

    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST') return reply('POST only', 405);

    const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
    const now = Date.now();
    if (now - (lastHit.get(ip) || 0) < 30000) return reply('Too many submissions, wait 30 seconds', 429);

    let d;
    try { ({ data: d } = await req.json()); } catch { return reply('Bad JSON', 400); }

    const name = String(d?.name || '').replace(/[\r\n<>]/g, '').trim().slice(0, 16);
    const score = Math.round(Number(d?.score));
    const time = Math.round(Number(d?.time) * 10) / 10;
    if (!name || !(score >= 1 && score <= 200) || !(time >= 0 && time <= 3600)) return reply('Invalid score', 400);
    const tier = tierOf(score); // recomputed here, never trusted from the client

    // Rebuild the issue text on the server instead of using the client's title/body.
    const payload = {
      v: 1, name, score, tier, time,
      char: String(d.char || '').slice(0, 12),
      escaped: !!d.escaped,
      diff: String(d.diff || '').slice(0, 10),
    };
    const json = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
    const body = [
      `難度：${TIERS[tier]}（${score} 分）`,
      `存活時間：${time} 秒`,
      `姓名：${name}`,
      `結果：${payload.escaped ? '成功逃脫' : '未逃脫'}`,
      '',
      `<!-- sushi-score ${json} -->`,
    ].join('\n');

    const res = await fetch(`https://api.github.com/repos/${env.REPO}/issues`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'sushi-escape-relay',
      },
      body: JSON.stringify({ title: `${TIERS[tier]}-${time}-${name}`, body }),
    });
    if (!res.ok) {
      // Pass GitHub's status and message back so setup problems are easy to spot (never includes the token).
      let why = '';
      try { why = (await res.json()).message || ''; } catch {}
      const missing = !env.GITHUB_TOKEN ? ' (GITHUB_TOKEN is not set)' : !env.REPO ? ' (REPO is not set)' : '';
      return reply(`GitHub refused the issue: ${res.status} ${why}${missing}`, 502);
    }

    lastHit.set(ip, now);
    const issue = await res.json();
    return reply(JSON.stringify({ url: issue.html_url }), 200, true);
  },
};
