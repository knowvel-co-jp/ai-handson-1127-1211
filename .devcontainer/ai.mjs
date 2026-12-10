// AIの窓口。プレビュー用のサーバー（同じフォルダーの server.mjs）が、/api/ で始まる呼び出しを受けたときに、ここを呼ぶ。
// 使い方は CLAUDE.md の「AIチャットの作り方」を見る。
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url)); // 作業フォルダー（この .devcontainer の1つ上）

// ============================================================
// AIの窓口（POST /api/chat）
//   index.html を読んだり書き換えたりできるAIを1回動かして、答えを返す。
//   AIは Claude Agent SDK（Claude Code を部品として呼ぶライブラリ）で動かす。
//   送るもの：{ message, chat, instructions, wiki }
//   返すもの：{ reply, changed }　失敗したときは { error }
//   会話は、会話の名前（chat）ごとに、ファイルに残す。どの端末から開いても、同じ名前なら同じ会話になる。
//   GET /api/chat?chat=名前 で会話を返す（名前を付けなければ、すべての会話）。
//   DELETE で、その会話をやり直す（前のやり取りは、別の名前で残る）。
// ============================================================

const AI = {
  model: process.env.CHAT_MODEL || 'haiku', // 使うモデル
  files: ['index.html'], // AIが読み書きできるファイル
  tools: { none: [], read: ['Read', 'Grep'], write: ['Read', 'Grep', 'Edit'] }, // wiki の値ごとに、AIに渡す道具
  maxTurns: 24, // AIが道具を使える回数の上限
  historyLimit: 20, // AIに渡す、これまでのやり取りの数
};
const backupDir = join(root, '.devcontainer', 'backup'); // AIが書き換える前のファイルの控え（プレビューには出ない）
const chatsFile = join(root, '.devcontainer', 'chats.json'); // 会話の記録（プレビューには出ない）

// 会話の記録。{ 会話の名前: [{ role: 'user' か 'ai', text, at }] }
let chats = {};
try {
  chats = JSON.parse(await readFile(chatsFile, 'utf8'));
} catch {}

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

// 準備ができているかを確かめるための窓口（GET /api/status）
function aiStatus() {
  return {
    model: AI.model,
    key: process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY
      ? 'あり'
      : process.env.CLAUDE_CODE_OAUTH_TOKEN
        ? 'なし（定額プランのトークンを使う）'
        : 'なし（Claude Code のログインを使う）',
    via: process.env.ANTHROPIC_BASE_URL || 'Anthropic',
  };
}

// AIが道具を使う直前に呼ばれる。決めたファイル以外を使おうとしたら断る
async function guard(input) {
  const args = input.tool_input ?? {};
  const path = input.tool_name === 'Grep' ? args.path : args.file_path;
  if (typeof path === 'string' && AI.files.some((file) => resolve(root, path) === join(root, file))) return {};
  const reason = `使えるファイルは ${AI.files.join('、')} だけです。場所に、そのファイルの名前を指定してください。`;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

// ページの中のプログラムに、書きまちがい（文法エラー）がいくつあるかを数える
function countBrokenScripts(html) {
  let count = 0;
  for (const match of html.matchAll(/<script(?![^>]*\b(src|type)\s*=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      new vm.Script(match[2]);
    } catch {
      count += 1;
    }
  }
  return count;
}

function explainError(text) {
  const message = String(text ?? '');
  if (/not logged in|401|unauthorized|invalid.*(key|token)|authentication/i.test(message)) return 'AIにつながりませんでした（鍵を確かめる必要があります）。スタッフを呼んでください。';
  if (/429|rate.?limit|overloaded|529/i.test(message)) return 'いま、AIが混み合っています。少し待ってから、もう一度送ってください。';
  if (/402|credit|quota/i.test(message)) return 'AIを使える量の上限に達しました。スタッフを呼んでください。';
  return `AIから答えを受け取れませんでした：${message.slice(0, 200)}`;
}

async function askAI({ message, history, instructions, wiki }) {
  const tools = AI.tools[wiki] ?? [];

  // 指示文は、呼ぶ側が書いたものをそのまま使う。道具があるときだけ、使い方の説明を後ろに足す
  let systemPrompt = instructions || 'あなたは、親切なアシスタントです。日本語で答えてください。';
  if (tools.length) {
    systemPrompt +=
      `\n\n---\n（システムからの補足）\n` +
      `- 装置Wikiは、いまいるフォルダーの ${AI.files[0]} です。道具（${tools.join('・')}）で使えるファイルは、${AI.files.join('、')} だけです。\n` +
      `- 道具の場所には、必ずファイルの名前を指定してください（Grep は path、Read は file_path）。長いファイルなので、Grep で行番号を調べてから、Read に offset と limit を付けて必要な所だけ読んでください。\n`;
    if (tools.includes('Edit')) systemPrompt += '- 書き換えるときは、その前後を Read で読み、まわりと同じ書き方に合わせて、必要な所だけを Edit で直してください。\n';
  }

  // これまでのやり取りを、質問の前に付けて渡す
  const past = history.slice(-AI.historyLimit).map((m) => `${m.role === 'user' ? '利用者' : 'あなた'}：${String(m.text ?? '').slice(0, 2000)}`);
  const prompt = past.length ? `（これまでの会話）\n${past.join('\n')}\n\n（今回の質問）\n${message}` : message;

  const wikiFile = join(root, AI.files[0]);
  const before = await readFile(wikiFile, 'utf8').catch(() => '');
  let reply = '';
  let error = '';
  try {
    for await (const msg of query({
      prompt,
      options: {
        cwd: root,
        model: AI.model,
        systemPrompt,
        tools, // AIに見せる道具
        allowedTools: tools, // 聞かずに使ってよい道具
        permissionMode: 'dontAsk', // それ以外は、聞かずに断る
        settingSources: [], // このフォルダーの Claude Code の設定や CLAUDE.md を持ち込まない
        maxTurns: AI.maxTurns,
        hooks: { PreToolUse: [{ hooks: [guard] }] },
      },
    })) {
      if (msg.type !== 'result') continue;
      if (msg.subtype === 'success' && !msg.is_error) reply = msg.result ?? '';
      else if (msg.subtype === 'error_max_turns') error = '考える回数の上限に達しました。頼みごとを小さく分けてください。';
      else error = explainError(msg.result ?? msg.subtype);
    }
  } catch (cause) {
    if (!reply && !error) error = explainError(cause?.message ?? cause);
  }
  if (/^(Not logged in|Invalid API key|API Error|Credit balance)/i.test(reply)) error = explainError(reply); // 鍵のまちがいは、答えの形で返ってくることがある
  if (error) return { error };

  // AIが書き換えていたら、前の状態を控えに残す。ページのプログラムが壊れていたら、元に戻す
  const after = await readFile(wikiFile, 'utf8').catch(() => '');
  const changed = after !== before;
  if (changed && countBrokenScripts(after) > countBrokenScripts(before)) {
    await writeFile(wikiFile, before);
    return { reply: '書き換えようとしましたが、ページのプログラムが壊れてしまったので、元に戻しました。頼み方を変えて、もう一度試してください。', changed: false };
  }
  if (changed) {
    await mkdir(backupDir, { recursive: true });
    await writeFile(join(backupDir, `index_${Date.now()}.html`), before);
  }
  return { reply, changed };
}

export async function handleApi(request, response) {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/api/status') return sendJson(response, 200, aiStatus());
  if (url.pathname !== '/api/chat') return sendJson(response, 404, { error: 'この窓口はありません' });

  // 会話を返す
  if (request.method === 'GET') {
    const name = url.searchParams.get('chat');
    return sendJson(response, 200, name ? { messages: chats[name] ?? [] } : { chats });
  }
  // ここから下は、ほかのサイトのページからは呼べないようにする（JSON と明示した送り方だけ受け付ける）
  if (!String(request.headers['content-type']).includes('application/json')) return sendJson(response, 415, { error: 'JSON で送ってください' });

  // 会話をやり直す。前のやり取りは消さずに、別の名前で残す（あとで、質問のログとして使えるように）
  if (request.method === 'DELETE') {
    const name = url.searchParams.get('chat') || 'main';
    if (chats[name]?.length) {
      const until = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 19).replace('T', ' '); // 日本時間
      chats[`${name}（${until} まで）`] = chats[name];
      delete chats[name];
      await writeFile(chatsFile, JSON.stringify(chats, null, 1));
    }
    return sendJson(response, 200, { messages: [] });
  }
  if (request.method !== 'POST') return sendJson(response, 405, { error: 'この呼び方はできません' });

  // AIに質問する
  let body;
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return sendJson(response, 400, { error: '送られた内容を読めませんでした' });
  }
  const message = typeof body?.message === 'string' ? body.message.trim() : '';
  if (!message) return sendJson(response, 400, { error: 'message（質問）が空です' });
  const name = typeof body.chat === 'string' && body.chat ? body.chat : 'main';

  try {
    const result = await askAI({
      message,
      history: chats[name] ?? [],
      instructions: typeof body.instructions === 'string' ? body.instructions : '',
      wiki: typeof body.wiki === 'string' ? body.wiki : 'none',
    });
    if (result.reply) {
      // 質問と答えを、会話の記録に足す
      const at = new Date().toISOString();
      chats[name] = [...(chats[name] ?? []), { role: 'user', text: message, at }, { role: 'ai', text: result.reply, at }];
      await writeFile(chatsFile, JSON.stringify(chats, null, 1));
    }
    sendJson(response, result.error ? 500 : 200, result);
  } catch (cause) {
    sendJson(response, 500, { error: `AIの窓口でエラーが起きました：${cause.message}` });
  }
}
