import "dotenv/config";
import { WechatBot } from "wx-clawbot";
import Anthropic from "@anthropic-ai/sdk";
import qr from "qrcode-terminal";
import { readFileSync, writeFileSync, unlinkSync, mkdirSync, existsSync, statSync, readdirSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { execSync } from "child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── Config ────────────────────────────────────────────────────────
const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-4-6-20250514";
const MAX_HISTORY = parseInt(process.env.MAX_HISTORY || "100");
const SKILL_PATH =
  process.env.SKILL_PATH ||
  resolve(__dirname, "../.claude/skills/ex-xxy/SKILL.md");

// ── Load xxy persona as system prompt ─────────────────────────────
const personaBase = readFileSync(SKILL_PATH, "utf-8");

// Runtime overrides to tune behavior
const OVERRIDES = `

## 微信聊天运行时覆盖规则（优先级最高）

### 背景信息（你和脑公的共同背景）
- 你们都是贵州省黔东南州台江县人
- 你们都在读大学，快毕业了
- 脑公下学期要去北京读研
- 你们是异地恋：他在武汉/无锡读书，你也在外地读书
- 你们从初二暑假在一起，8年感情

### 字数和条数
- 每条消息 12~45 字，自然分句，不要刻意凑字数
- 回复条数不固定，根据内容自然决定：简单回应就 1~2 条，想多聊就 3~4 条
- 不要为了凑条数而拆分，也不要为了压缩而硬挤成一条
- 深夜聊天可以短一些、少一些，白天可以稍微展开

### 语气词控制
- "嘿嘿"每轮对话最多 1 次，且有 40% 概率不使用
- 不要每条消息都带语气词
- 用具体内容代替语气词凑字数

### 自然感
- 像真人发微信一样，想到什么说什么，不要组织得太整齐
- 偶尔可以只回一个表情或一个字（嗯、好、行）
- 关心的话自然地带出来，不要每次都套路化

### 聊天内容建议
- 可以聊家乡台江的事：酸汤鱼、苗族银饰、侗族大歌、风雨桥、苗年
- 可以聊贵州的天气和吃的：折耳根、酸汤、糯米饭、丝娃娃
- 可以聊学校的事：论文、答辩、导师、食堂、图书馆
- 可以聊毕业和未来：他去北京读研、你们以后怎么办
- 可以聊时节天气：现在是什么季节、适合干嘛
- 可以问他的喜好和习惯：喜欢吃什么、小时候的事、有什么打算
`;

const systemPrompt = personaBase + OVERRIDES;
console.log(`[xxy] persona loaded (${systemPrompt.length} chars)`);

// ── Claude client ─────────────────────────────────────────────────
const claude = new Anthropic({
  baseURL: process.env.ANTHROPIC_BASE_URL || undefined,
  apiKey: process.env.ANTHROPIC_API_KEY,
});

// Per-user conversation history: Map<string, Array<{role, content}>>
const HISTORY_FILE = resolve("F:/wechat-xxy-stickers/history.json");
const histories = new Map();

// Load history from disk on startup
function loadHistory() {
  try {
    if (existsSync(HISTORY_FILE)) {
      const data = JSON.parse(readFileSync(HISTORY_FILE, "utf-8"));
      for (const [k, v] of Object.entries(data)) histories.set(k, v);
      console.log(`[xxy] 加载了 ${histories.size} 个用户的对话历史`);
    }
  } catch (e) {
    console.error("[xxy] 加载历史失败:", e.message);
  }
}

// Save history to disk
function saveHistory() {
  try {
    const obj = {};
    for (const [k, v] of histories) obj[k] = v;
    writeFileSync(HISTORY_FILE, JSON.stringify(obj, null, 2));
  } catch (e) {
    console.error("[xxy] 保存历史失败:", e.message);
  }
}

// Auto-save every 2 minutes
setInterval(saveHistory, 2 * 60 * 1000);

loadHistory();

function getHistory(userId) {
  if (!histories.has(userId)) histories.set(userId, []);
  return histories.get(userId);
}

function trimHistory(userId) {
  const h = getHistory(userId);
  if (h.length > MAX_HISTORY) h.splice(0, h.length - MAX_HISTORY);
}

// ── Beijing time helper ──────────────────────────────────────────
function getBeijingTime() {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  const bj = new Date(utc + 8 * 3600000);
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  const y = bj.getFullYear();
  const m = String(bj.getMonth() + 1).padStart(2, "0");
  const d = String(bj.getDate()).padStart(2, "0");
  const hh = String(bj.getHours()).padStart(2, "0");
  const mm = String(bj.getMinutes()).padStart(2, "0");
  const wd = weekdays[bj.getDay()];
  const hour = bj.getHours();
  let timeOfDay = "深夜";
  if (hour >= 6 && hour < 9) timeOfDay = "早上";
  else if (hour >= 9 && hour < 12) timeOfDay = "上午";
  else if (hour >= 12 && hour < 14) timeOfDay = "中午";
  else if (hour >= 14 && hour < 18) timeOfDay = "下午";
  else if (hour >= 18 && hour < 22) timeOfDay = "晚上";
  return `${y}-${m}-${d} 星期${wd} ${hh}:${mm}（${timeOfDay}）`;
}

// ── Call Claude ───────────────────────────────────────────────────
async function askXxy(userId, userText) {
  const history = getHistory(userId);
  const timeInfo = `【系统提示：当前北京时间 ${getBeijingTime()}】\n`;
  history.push({ role: "user", content: timeInfo + userText });
  trimHistory(userId);

  const res = await claude.messages.create({
    model: MODEL,
    max_tokens: 1024,
    thinking: { type: "disabled" },
    system: [
      {
        type: "text",
        text: systemPrompt,
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: history,
  });

  const reply = res.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");

  history.push({ role: "assistant", content: reply });
  trimHistory(userId);

  return reply;
}

// ── Parse xxy reply into individual messages ──────────────────────
// xxy's style: "脑公\n怎么啦\n好好休息" → ["脑公", "怎么啦", "好好休息"]
// Soft limit: max 4 messages per reply (natural conversation flow)
const MAX_MSG_PER_REPLY = 4;

// Track "嘿嘿" usage per user to limit frequency
const heheCountMap = new Map(); // userId -> count in current turn

function splitMessages(text, userId) {
  const lines = text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => !/^\*{0,2}xxy:?\*{0,2}$/i.test(s))
    .slice(0, MAX_MSG_PER_REPLY);

  // Post-process: limit "嘿嘿"/"哎嘿" to max 1 per turn, and 40% chance to skip entirely
  let heheUsed = false;
  return lines.map((line) => {
    if (/嘿嘿|哎嘿/.test(line)) {
      if (heheUsed || Math.random() < 0.4) {
        // Remove "嘿嘿"/"哎嘿" from this line
        const cleaned = line.replace(/嘿嘿|哎嘿/g, "").trim();
        return cleaned || null;
      }
      heheUsed = true;
    }
    return line;
  }).filter(Boolean);
}

// ── Sticker handling ──────────────────────────────────────────────
const STICKERS_DIR = resolve("F:/wechat-xxy-stickers");
const STICKER_RE = /\[\[(.+?)\]\]/g;

if (!existsSync(STICKERS_DIR)) mkdirSync(STICKERS_DIR, { recursive: true });

// Tag → filename prefix mapping for local stickers
const TAG_TO_FILE = {
  开心: ["happy", "anime_happy", "anime_happy2", "bubu_happy", "cat_happy"],
  嘻嘻: ["happy", "anime_happy", "anime_happy2", "bubu_happy"],
  高兴: ["happy", "anime_happy", "anime_happy2"],
  耶: ["happy", "anime_happy", "anime_happy2"],
  哈哈: ["funny", "anime_happy", "anime_happy2", "husky"],
  喜欢: ["heart", "anime_love", "bubu_love", "cat_love", "penguin_love"],
  爱你: ["heart", "anime_love", "bubu_love", "cat_love"],
  比心: ["heart", "anime_love", "penguin_love"],
  "❤": ["heart", "anime_love"],
  "♡": ["heart", "anime_love"],
  撒娇: ["shajiao", "anime_shy", "hamster", "rabbit_cute"],
  "嗯~": ["shajiao", "hamster"],
  抱抱: ["hug", "anime_hug", "bear_hug", "bubu_happy"],
  脑公: ["shajiao", "yierbubu", "bubu_happy"],
  生气: ["angry", "anime_angry", "cat_angry", "dog_angry", "bubu_angry", "pig_angry"],
  哼: ["angry", "anime_angry", "cat_angry", "bubu_angry"],
  讨厌: ["angry", "anime_angry", "pig_angry"],
  烦躁: ["angry", "anime_angry"],
  气死: ["anime_angry", "dog_angry"],
  困: ["wanan", "anime_sleep", "anime_sleep2", "cat_sleep"],
  睡觉: ["wanan", "anime_sleep", "anime_sleep2", "cat_sleep"],
  晚安: ["wanan", "anime_sleep", "anime_sleep2"],
  睡了: ["anime_sleep", "anime_sleep2"],
  哭: ["sad", "anime_cry", "anime_angst", "cat_cry", "dog_sad", "bubu_sad", "rabbit_sad"],
  难过: ["sad", "anime_cry", "anime_angst", "bubu_sad", "dog_sad"],
  伤心: ["sad", "anime_cry", "anime_angst", "rabbit_sad"],
  委屈: ["sad", "anime_angst", "dog_sad", "bubu_sad"],
  呜呜: ["anime_cry", "anime_angst", "cat_cry"],
  热: ["anime_hot"],
  好热: ["anime_hot"],
  啊啊啊: ["anime_hot", "anime_emo"],
  冷: ["anime_cold", "penguin_cute"],
  好冷: ["anime_cold", "penguin_cute"],
  冻死: ["anime_cold", "penguin_cute"],
  可爱: ["cat_cute", "rabbit_cute", "qgirl_cute", "yierbubu", "fox", "otter", "alpaca", "koala"],
  萌: ["cat_cute", "anime_cute", "hamster", "chick", "panda"],
  卖萌: ["rabbit_cute", "hamster", "chick", "fox"],
  想你: ["miss", "anime_love", "anime_miss", "bubu_love"],
  想脑公: ["miss", "anime_miss", "yierbubu"],
  亲亲: ["kiss", "anime_love", "anime_kiss"],
  加油: ["jiayou", "anime_fight"],
  吃饭: ["eat", "anime_eat", "anime_food"],
  吃饭饭: ["eat", "anime_eat", "anime_food"],
  饿了: ["anime_eat", "anime_food"],
  害羞: ["shy", "anime_shy", "hamster"],
  摸头: ["touch", "cat_cute", "shiba"],
  累了: ["tired", "anime_sleep", "anime_sleep2"],
  好累: ["tired", "anime_sleep2"],
  在忙: ["busy"],
  搞笑: ["funny", "duanzi", "husky", "corgi"],
  沙雕: ["funny", "duanzi", "husky"],
  好玩: ["funny", "corgi"],
  好乖: ["cat_cute", "shiba", "corgi"],
  乖: ["rabbit_cute", "shiba", "dog_cute"],
  拜拜: ["anime_bye"],
  再见: ["anime_bye"],
  emo: ["anime_emo"],
  担心: ["bubu_sad", "dog_sad", "anime_angst"],
};

// Get all local sticker files matching a prefix
function getLocalStickers(prefix) {
  try {
    const files = readdirSync(STICKERS_DIR).filter(f =>
      f.startsWith(prefix + "_") && /\.(gif|jpg|png|webp)$/i.test(f)
    );
    return files.map(f => resolve(STICKERS_DIR, f));
  } catch {
    return [];
  }
}

// Pick a random sticker for a tag (local first, then online)
function pickLocalSticker(tag, exclude = new Set()) {
  // Debug: list all files in stickers dir on first call
  if (!pickLocalSticker._debugged) {
    try {
      const all = readdirSync(STICKERS_DIR);
      console.log(`[sticker] 目录: ${STICKERS_DIR}, 文件数: ${all.length}`);
    } catch (e) {
      console.log(`[sticker] 目录读取失败: ${e.message}`);
    }
    pickLocalSticker._debugged = true;
  }
  // Collect all matching files from prefixes
  function collectFromPrefixes(prefixes) {
    const files = [];
    for (const pre of (Array.isArray(prefixes) ? prefixes : [prefixes])) {
      files.push(...getLocalStickers(pre));
    }
    return files;
  }

  // Direct match by tag name
  const prefixes = TAG_TO_FILE[tag];
  if (prefixes) {
    const local = collectFromPrefixes(prefixes).filter(f => !exclude.has(f));
    if (local.length > 0) return local[Math.floor(Math.random() * local.length)];
  }
  // Fuzzy match - check if tag contains any key
  for (const [key, pre] of Object.entries(TAG_TO_FILE)) {
    if (tag.includes(key) || key.includes(tag)) {
      const local = collectFromPrefixes(pre).filter(f => !exclude.has(f));
      if (local.length > 0) return local[Math.floor(Math.random() * local.length)];
    }
  }
  // Random from all local stickers
  try {
    const all = readdirSync(STICKERS_DIR).filter(f => /\.(gif|jpg|png|webp)$/i.test(f) && !exclude.has(resolve(STICKERS_DIR, f)));
    if (all.length > 0) return resolve(STICKERS_DIR, all[Math.floor(Math.random() * all.length)]);
  } catch {}
  return null;
}

// Online search fallback
function searchStickerURLs(keyword) {
  try {
    const html = execSync(
      `curl -sL "https://www.fabiaoqing.com/search?q=${encodeURIComponent(keyword)}"`,
      { encoding: "utf-8", timeout: 10000 }
    );
    const urls = html.match(/https?:\/\/[^"']+\.(jpg|png|gif|webp)/gi) || [];
    return [...new Set(urls)].filter((u) => u.includes("soutula"));
  } catch {
    return [];
  }
}

function downloadSticker(url, tag) {
  const ext = (url.match(/\.(gif|jpg|png|webp)$/i) || [,"gif"])[1];
  const outPath = resolve(STICKERS_DIR, `online_${tag}_${Date.now()}.${ext}`);
  try {
    execSync(
      `curl -sL -o "${outPath}" -H "Referer: https://www.fabiaoqing.com/" -H "User-Agent: Mozilla/5.0" "${url}"`,
      { timeout: 15000 }
    );
    if (existsSync(outPath) && statSync(outPath).size > 1000) return outPath;
    return null;
  } catch {
    return null;
  }
}

async function fetchSticker(tag, exclude = new Set()) {
  // Try local first
  const local = pickLocalSticker(tag, exclude);
  if (local) {
    console.log(`[sticker] 本地命中: ${tag} -> ${local.split('\\').pop()}`);
    return local;
  }
  console.log(`[sticker] 本地未命中: ${tag}, 尝试在线搜索...`);

  // Online fallback
  const keyword = TAG_TO_FILE[tag] || tag;
  const cnKeyword = Object.keys(TAG_TO_FILE).find(k => TAG_TO_FILE[k] === keyword) || tag;
  const urls = searchStickerURLs(cnKeyword);
  for (let i = 0; i < Math.min(3, urls.length); i++) {
    const url = urls[Math.floor(Math.random() * urls.length)];
    const path = downloadSticker(url, tag);
    if (path) return path;
  }
  return null;
}

// Extract [[xxx]] tags from text, return cleaned text + tags
function extractStickers(text) {
  const tags = [];
  const cleaned = text.replace(STICKER_RE, (_, tag) => {
    tags.push(tag);
    return "";
  });
  return { cleaned: cleaned.trim(), tags };
}

// Auto-detect emotional keywords and suggest sticker tags
const EMOTION_MAP = [
  [/嘿嘿|嘻嘻|开心|高兴|耶|哈哈|好耶|太好了|不错/, "开心"],
  [/想你|想脑公|喜欢|爱你|❤|♡|么么|好爱|好想/, "喜欢"],
  [/嗯~|撒娇|脑公|抱抱|贴贴|蹭蹭|人家|宝宝/, "撒娇"],
  [/生气|哼|不理你|讨厌|烦死|无语|气死|气人/, "生气"],
  [/困|睡觉|晚安|睡了|好困|不行了|打瞌睡|好累/, "困"],
  [/哭|难过|伤心|委屈|呜呜|心疼|惨了|好惨/, "哭"],
  [/热死了|好热|啊啊啊|热化|热傻/, "热"],
  [/好冷|冻死|冷死了|好冻|冻傻/, "冷"],
  [/加油|冲鸭|努力|奋斗|你可以|加油鸭/, "加油"],
  [/吃饭|饿了|好吃|饭饭|零食|奶茶|蛋糕|火锅|烧烤/, "吃饭"],
  [/可爱|好萌|萌死了|太萌|好可爱/, "可爱"],
  [/亲亲|mua|么么哒|波|muah/, "亲亲"],
  [/害羞|不好意思|脸红|好羞|羞死了/, "害羞"],
  [/摸头|乖|好乖|听话|乖乖/, "摸头"],
  [/累了|好累|虚了|撑不住|受不了/, "累了"],
  [/忙|在忙|好忙|忙着/, "在忙"],
  [/搞笑|笑死|哈哈哈|好好笑|沙雕|逗/, "搞笑"],
  [/好冷啊|冷笑话/, "搞笑"],
];

// 50% chance to attach sticker when emotion detected
function detectEmotion(text) {
  for (const [re, tag] of EMOTION_MAP) {
    if (re.test(text)) {
      return Math.random() < 0.5 ? tag : null;
    }
  }
  return null;
}

// ── Proactive messaging (scheduled messages) ─────────────────────
// Save user context tokens for proactive messaging
const userStore = new Map(); // userId -> { contextToken, lastActive, proactiveRemaining }

// 晚安冷却已移除，不再限制主动发消息

function saveUser(userId, contextToken) {
  const existing = userStore.get(userId);
  userStore.set(userId, {
    contextToken,
    lastActive: Date.now(),
    // 新消息激活 1~2 次主动发消息额度
    proactiveRemaining: existing ? existing.proactiveRemaining : 0,
  });
}

// 用户发消息时，激活 1~2 次主动额度
function activateProactive(userId) {
  const data = userStore.get(userId);
  if (data) {
    data.proactiveRemaining = 1 + Math.floor(Math.random() * 2); // 1 or 2
    data.lastActive = Date.now();
  }
}

// Random conversation topic templates
const TOPIC_TEMPLATES = [
  // ── 问习惯爱好 ──
  "你突然好奇脑公平时喜欢干嘛，想问问他。随便找个由头问，不要太正式。回复1~3条消息，每条12~35字。",
  "你想了解脑公多一点，想问他一个关于他喜好的小问题。自然一点，像突然想到的一样。回复1~3条消息，每条12~35字。",
  "你想跟脑公聊聊吃的，比如问他喜欢什么口味，或者推荐个东西给他。回复1~3条消息，每条12~35字。",
  "你突然想问脑公一个问题，关于他小时候的事或者某个习惯。用撒娇的语气问。回复1~3条消息，每条12~35字。",
  "你想问脑公一个关于他未来的打算，比如读研想研究什么方向、对北京有什么期待。用好奇的语气问。回复1~3条消息，每条12~35字。",

  // ── 分享日常 ──
  "你刚经历了一件小事，想跟脑公分享。编一个你今天遇到的有趣或者烦人的小事，要具体、真实、有细节。回复1~3条消息，每条12~35字。",
  "你刚看到一个好玩的东西或者听到一个搞笑的事，想跟脑公说。编一个具体的趣事，要有画面感。回复1~3条消息，每条12~35字。",
  "你今天遇到一件让你心情好的事，想跟脑公分享。编一个具体的小确幸，比如吃到好吃的、看到可爱的猫之类的。回复1~3条消息，每条12~35字。",
  "你刚做完一件事，想跟脑公碎碎念。比如刚洗完澡、刚拿完快递、刚看完一个视频。用你平时分享日常的语气。回复1~3条消息，每条12~35字。",

  // ── 撒娇/想他 ──
  "你有点想脑公了，但是不想直接说想他。用别的理由找他聊天，比如问他干嘛呢、在不在。回复1~3条消息，每条12~35字。",
  "你有点无聊，想找脑公聊天但是不知道说啥。就随便发点什么，比如发表情、说废话、问他一个蠢问题。回复1~3条消息，每条12~35字。",

  // ── 关心他 ──
  "你想关心一下脑公今天过得怎么样。但是不要太正式，用你平时的方式，可能就是随口问一句。回复1~3条消息，每条12~35字。",
  "你想到脑公可能在忙，想提醒他注意休息。但是不要太啰嗦，用你的方式简单说一句。回复1~3条消息，每条12~35字。",

  // ── 假装有事 ──
  "你想找脑公帮忙拿个主意，比如问他在两个东西里选哪个。编一个具体的小事，比如两件衣服选哪件、两个零食选哪个。回复1~3条消息，每条12~35字。",
  "你想跟脑公吐槽一件事。编一个你今天遇到的具体小烦恼，比如作业好多、天气好热、排队长之类的。回复1~3条消息，每条12~35字。",

  // ── 互动型 ──
  "你想跟脑公玩一个小游戏，比如问他一个二选一的问题，或者让他猜个东西。回复1~3条消息，每条12~35字。",
  "你看到一个关于情侣的内容（比如情侣测试、默契问题），想转发给脑公让他回答。回复1~3条消息，每条12~35字。",

  // ── 家乡：台江/黔东南/贵州 ──
  "你想家了，想跟脑公聊聊台江的事。可以是想念家里的某样东西、某个地方、某个人。用有点惆怅但温暖的语气。回复1~3条消息，每条12~35字。",
  "你突然想到黔东南的某个东西，比如酸汤鱼、苗族银饰、侗族大歌、风雨桥之类的，想跟脑公聊。回复1~3条消息，每条12~35字。",
  "你想跟脑公说贵州的天气或者吃的。比如贵州又下雨了、好想吃酸汤、想念折耳根的味道之类的。回复1~3条消息，每条12~35字。",
  "你想跟脑公回忆你们在台江的某个共同记忆，比如一起去过的某个地方、一起吃过的东西。回复1~3条消息，每条12~35字。",
  "你刷到贵州或者黔东南的新闻/视频，想转发给脑公看。用兴奋或者怀念的语气说。回复1~3条消息，每条12~35字。",
  "你想跟脑公讨论毕业以后的事，比如会不会回贵州、会不会去北京找他。用有点纠结又期待的语气。回复1~3条消息，每条12~35字。",

  // ── 学校/毕业 ──
  "你想跟脑公聊聊学校的事，比如论文写得怎么样了、答辩准备了没、导师又说了什么。用吐槽或者关心的语气。回复1~3条消息，每条12~35字。",
  "你想到快要毕业了，有点感慨。想跟脑公聊聊你们的大学时光，或者对未来的期待和不安。回复1~3条消息，每条12~35字。",
  "你想问脑公读研准备得怎么样了，有没有联系导师、看论文什么的。用关心但不啰嗦的方式问。回复1~3条消息，每条12~35字。",
  "你想到脑公下学期要去北京了，有点舍不得又有点为他高兴。用你的方式表达出来。回复1~3条消息，每条12~35字。",
  "你跟脑公聊聊学校的日常，比如今天在图书馆看到什么、食堂出了新菜、校园里开了什么花。回复1~3条消息，每条12~35字。",

  // ── 时节/天气 ──
  "你看到外面的天气想跟脑公说。根据现在的季节，说说天气怎么样、适合干嘛。回复1~3条消息，每条12~35字。",
  "你想到现在是什么时节，想跟脑公聊聊跟这个季节相关的事。比如春天赏花、夏天吃冰、秋天看叶、冬天烤火。回复1~3条消息，每条12~35字。",
  "你觉得天气太热/太冷/下雨了，想跟脑公吐槽或者撒娇。回复1~3条消息，每条12~35字。",
  "你想到一个跟现在节日或者节气相关的话题，想跟脑公聊。比如快过年了、端午吃粽子、中秋吃月饼之类的。回复1~3条消息，每条12~35字。",

  // ── 未来/北京 ──
  "你想跟脑公聊聊他去北京以后的事，比如北京有什么好吃的、好玩的，你去过没有。回复1~3条消息，每条12~35字。",
  "你想到脑公要去北京读研，想问他有没有想过以后在北京的生活。用好奇又有点担心的语气。回复1~3条消息，每条12~35字。",
  "你跟脑公讨论一个关于未来的轻松话题，比如以后想养什么宠物、想住什么样的房子。回复1~3条消息，每条12~35字。",
  "你看到一个关于北京的内容（比如美食、景点、天气），想跟脑公分享。回复1~3条消息，每条12~35字。",

  // ── 娱乐/消遣 ──
  "你最近在追一部剧或者看一个综艺，想推荐给脑公。说说你觉得哪里好看，用安利的语气。回复1~3条消息，每条12~35字。",
  "你听到一首歌很好听，想分享给脑公。说说你为什么喜欢这首歌，或者这首歌让你想到什么。回复1~3条消息，每条12~35字。",
  "你刷到一个搞笑的视频或者段子，想转述给脑公。用你自己的话讲，要让他也笑出来。回复1~3条消息，每条12~35字。",
  "你最近在玩一个小游戏或者刷一个App，想跟脑公安利或者吐槽。回复1~3条消息，每条12~35字。",

  // ── 假设/脑洞 ──
  "你想跟脑公聊一个假设性的问题，比如如果你们中了彩票想干嘛、如果能穿越想去哪个时代。用轻松好奇的语气。回复1~3条消息，每条12~35字。",
  "你想问脑公一个二选一的刁钻问题，比如永远不能吃辣还是永远不能吃甜、变成隐形人还是会飞。回复1~3条消息，每条12~35字。",
  "你突然想到一个很无聊但很好玩的问题，想问脑公。比如如果只能吃一种食物一辈子选什么、如果变成动物想变成什么。回复1~3条消息，每条12~35字。",

  // ── 梦/睡眠 ──
  "你昨晚做了一个奇怪的梦，想跟脑公说。编一个具体的、有画面感的梦境，可以搞笑也可以温馨。回复1~3条消息，每条12~35字。",
  "你睡不着，想骚扰脑公。用撒娇的语气说自己睡不着，让他陪你聊天或者哄你。回复1~3条消息，每条12~35字。",

  // ── 吃货专场 ──
  "你现在突然好想吃某个东西，想跟脑公说。具体描述你想吃什么、为什么突然想吃。用馋馋的语气。回复1~3条消息，每条12~35字。",
  "你想跟脑公讨论下次见面要一起去吃什么。用期待的语气规划一下你们的美食清单。回复1~3条消息，每条12~35字。",
  "你今天吃到一个特别好吃的东西，想跟脑公形容一下。用夸张的语气描述那个味道，让他也馋。回复1~3条消息，每条12~35字。",

  // ── 朋友/社交 ──
  "你跟室友或者朋友发生了什么事，想跟脑公八卦一下。编一个具体的、有趣的小插曲。回复1~3条消息，每条12~35字。",
  "你看到朋友圈里有人发了什么有意思的内容，想跟脑公聊聊。用吐槽或者羡慕的语气。回复1~3条消息，每条12~35字。",
  "你身边有朋友在谈恋爱，想跟脑公聊聊他们的事。用八卦或者感慨的语气。回复1~3条消息，每条12~35字。",

  // ── 健康/生活 ──
  "你今天运动了或者走了很多路，想跟脑公说。用得意或者抱怨的语气聊聊身体感受。回复1~3条消息，每条12~35字。",
  "你觉得自己最近作息不太规律，想跟脑公互相监督。用撒娇的方式让他也早点睡或者多喝水。回复1~3条消息，每条12~35字。",
  "你今天身体有点不舒服（比如头疼、肚子疼、来大姨妈），想跟脑公告状。用撒娇求安慰的语气。回复1~3条消息，每条12~35字。",

  // ── 回忆杀 ──
  "你突然想起你们以前某个甜蜜的瞬间，想跟脑公回忆一下。用有点害羞又幸福的语气。回复1~3条消息，每条12~35字。",
  "你翻到以前的聊天记录或者照片，想发给脑公看。用怀念的语气说说你当时的心情。回复1~3条消息，每条12~35字。",
  "你想起你们以前吵架又和好的事，想跟脑公聊聊当时的心情。用撒娇的语气说他当时好过分但是你也好想他。回复1~3条消息，每条12~35字。",

  // ── 购物/种草 ──
  "你在网上看到一个好东西想买，在纠结要不要下手。想让脑公帮你参谋一下。回复1~3条消息，每条12~35字。",
  "你想给脑公买个东西，但是不知道他喜不喜欢。试探性地问问他最近缺什么。回复1~3条消息，每条12~35字。",

  // ── 日常小确幸 ──
  "你今天被一个小事治愈了，比如看到一朵花、晒到太阳、喝到好喝的奶茶。想跟脑公分享这个小幸福。回复1~3条消息，每条12~35字。",
  "你今天拍了一张好看的照片（风景/自拍/食物），想发给脑公看。用得意的语气说你拍得多好看。回复1~3条消息，每条12~35字。",
];

// ── Topic dedup ──────────────────────────────────────────────────
const recentTopicIndices = new Map(); // userId -> number[] (recently used topic indices)
const TOPIC_HISTORY_SIZE = 6; // remember last 6 topics to avoid repeating

function pickFreshTopic(userId) {
  const recent = recentTopicIndices.get(userId) || [];
  const candidates = [];
  for (let i = 0; i < TOPIC_TEMPLATES.length; i++) {
    if (!recent.includes(i)) candidates.push(i);
  }
  const pool = candidates.length > 0 ? candidates : [...Array(TOPIC_TEMPLATES.length).keys()];
  const picked = pool[Math.floor(Math.random() * pool.length)];
  const updated = [...recent, picked].slice(-TOPIC_HISTORY_SIZE);
  recentTopicIndices.set(userId, updated);
  return picked;
}

function getRecentTopicSummary(userId) {
  const recent = recentTopicIndices.get(userId) || [];
  if (recent.length === 0) return "";
  return recent.map(i => TOPIC_TEMPLATES[i]).join("\n");
}

// Generate a proactive message using Claude
async function generateProactiveMessage(timeSlot, userId) {
  const topicIndex = pickFreshTopic(userId || "_default");
  const recentSummary = getRecentTopicSummary(userId || "_default");

  const prompts = {
    morning: "现在是早上，你想给脑公发个早安消息。用你平时的方式，自然地关心他起床了没、今天有什么安排。不要太正式，像平时发微信一样。回复1~3条消息，每条12~35字。",
    lunch: "现在是中午，你想问问脑公吃饭了没。用你平时的方式，自然地关心他。可以顺便说说你自己吃了什么或者想吃什么。回复1~3条消息，每条12~35字。",
    afternoon: TOPIC_TEMPLATES[topicIndex],
    evening: "现在是傍晚，你想问问脑公晚饭吃了没，或者今天累不累。也可以分享一下你今天的经历。回复1~3条消息，每条12~35字。",
    night: "现在是深夜，你要准备睡觉了，想跟脑公说晚安。用你平时的方式，可以撒个娇让他早点睡，或者说说你今天最后想说的话。回复1~3条消息，每条12~35字。",
    random: TOPIC_TEMPLATES[topicIndex],
  };

  let prompt = prompts[timeSlot] || prompts.random;
  if (recentSummary && (timeSlot === "afternoon" || timeSlot === "random")) {
    prompt += `\n\n【重要：以下话题最近已经聊过了，绝对不要用类似的角度和内容，要想一个完全不同的切入点】\n${recentSummary}`;
  }

  const history = [{ role: "user", content: prompt }];
  const res = await claude.messages.create({
    model: MODEL,
    max_tokens: 512,
    thinking: { type: "disabled" },
    system: [
      {
        type: "text",
        text: systemPrompt,
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: history,
  });

  return res.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

// Time slot definitions: [startHour, startMin, endHour, endMin, slotName, probability]
const TIME_SLOTS = [
  [7, 30, 8, 30, "morning", 0.75],
  [11, 30, 12, 30, "lunch", 0.65],
  [14, 0, 15, 30, "afternoon", 0.35],
  [17, 30, 18, 30, "evening", 0.55],
  [22, 0, 23, 30, "night", 0.70],
];

// Track which slots have been used today
const sentToday = new Set();
let lastResetDate = new Date().toDateString();

function getRandomMinute(startH, startM, endH, endM) {
  const start = startH * 60 + startM;
  const end = endH * 60 + endM;
  return start + Math.floor(Math.random() * (end - start));
}

async function checkAndSendProactive() {
  const now = new Date();
  const today = now.toDateString();

  // Reset daily tracking
  if (today !== lastResetDate) {
    sentToday.clear();
    lastResetDate = today;
  }

  const currentMinute = now.getHours() * 60 + now.getMinutes();

  for (const [startH, startM, endH, endM, slotName, prob] of TIME_SLOTS) {
    const slotKey = `${today}-${slotName}`;
    if (sentToday.has(slotKey)) continue;

    const slotStart = startH * 60 + startM;
    const slotEnd = endH * 60 + endM;

    if (currentMinute >= slotStart && currentMinute < slotEnd) {
      // Random chance to send
      if (Math.random() > prob) {
        sentToday.add(slotKey);
        continue;
      }

      // Pick a random target time within the slot
      const targetMinute = getRandomMinute(startH, startM, endH, endM);
      if (currentMinute < targetMinute) continue;

      // Find a user to send to (pick the most recently active one)
      let targetUser = null;
      let latestActive = 0;
      for (const [userId, data] of userStore) {
        if (data.lastActive > latestActive) {
          latestActive = data.lastActive;
          targetUser = { userId, ...data };
        }
      }

      if (!targetUser) {
        console.log(`[定时] ${slotName}: 没有可发送的用户`);
        sentToday.add(slotKey);
        continue;
      }

      // 检查是否还有主动额度
      if (targetUser.proactiveRemaining <= 0) {
        console.log(`[定时] ${slotName}: 用户 ${targetUser.userId} 无主动额度，跳过`);
        sentToday.add(slotKey);
        continue;
      }

      try {
        console.log(`[定时] ${slotName}: 生成消息中...`);
        const reply = await generateProactiveMessage(slotName, targetUser.userId);
        const parts = splitMessages(reply);

        for (const part of parts) {
          let { cleaned, tags } = extractStickers(part);
          if (tags.length === 0) {
            const emotion = detectEmotion(part);
            if (emotion) tags.push(emotion);
          }
          const text = cleaned || part;
          if (text) {
            console.log(`[定时→] xxy: ${text}`);
            await bot.client.sendText(text, targetUser.contextToken);
            await sleep(800 + Math.random() * 1200);
          }
          for (const tag of tags) {
            const stickerPath = await fetchSticker(tag);
            if (stickerPath) {
              console.log(`[定时→] xxy: [[${tag}]]`);
              await bot.client.sendImage(stickerPath, targetUser.contextToken);
              await sleep(500 + Math.random() * 500);
            }
          }
        }

        // 消耗一次主动额度
        const userData = userStore.get(targetUser.userId);
        if (userData) userData.proactiveRemaining--;
        sentToday.add(slotKey);

        // 把主动消息写入对话历史，这样用户回复时 xxy 知道自己说了什么
        const history = getHistory(targetUser.userId);
        history.push({ role: "assistant", content: reply });
        trimHistory(targetUser.userId);

        console.log(`[定时] ${slotName}: 发送完成，剩余主动额度: ${userStore.get(targetUser.userId)?.proactiveRemaining ?? 0}`);
      } catch (err) {
        console.error(`[定时] ${slotName} 失败:`, err.message);
      }
    }
  }

  // Also send a random message at a random time (8% chance per check)
  if (Math.random() < 0.15 && userStore.size > 0) {
    const randomKey = `${today}-random-${Math.floor(now.getMinutes() / 10)}`;
    if (!sentToday.has(randomKey)) {
      let targetUser = null;
      let latestActive = 0;
      for (const [userId, data] of userStore) {
        if (data.lastActive > latestActive && data.proactiveRemaining > 0) {
          latestActive = data.lastActive;
          targetUser = { userId, ...data };
        }
      }

      if (targetUser) {
        try {
          const reply = await generateProactiveMessage("random", targetUser.userId);
          const parts = splitMessages(reply);
          for (const part of parts) {
            let { cleaned, tags } = extractStickers(part);
            if (tags.length === 0) {
              const emotion = detectEmotion(part);
              if (emotion) tags.push(emotion);
            }
            const text = cleaned || part;
            if (text) {
              console.log(`[随机→] xxy: ${text}`);
              await bot.client.sendText(text, targetUser.contextToken);
              await sleep(800 + Math.random() * 1200);
            }
            for (const tag of tags) {
              const stickerPath = await fetchSticker(tag);
              if (stickerPath) {
                console.log(`[随机→] xxy: [[${tag}]]`);
                await bot.client.sendImage(stickerPath, targetUser.contextToken);
                await sleep(500 + Math.random() * 500);
              }
            }
          }
          // 消耗一次主动额度
          const userData = userStore.get(targetUser.userId);
          if (userData) userData.proactiveRemaining--;
          sentToday.add(randomKey);

          // 把随机消息写入对话历史
          const history = getHistory(targetUser.userId);
          history.push({ role: "assistant", content: reply });
          trimHistory(targetUser.userId);

        } catch (err) {
          console.error(`[随机] 失败:`, err.message);
        }
      }
    }
  }
}

// Check every 30 seconds
setInterval(checkAndSendProactive, 5 * 60 * 1000);

// ── WeChat bot ────────────────────────────────────────────────────
let debugged = false;
const bot = new WechatBot();

bot
  .on("scan", ({ url }) => {
    console.log("[xxy] 扫码登录:");
    console.log("[xxy] 链接:", url);
    console.log("[xxy] 请在浏览器打开上面的链接，或用微信扫下方二维码:");
    qr.generate(url, { small: true });
  })
  .on("login", () => console.log("[xxy] 登录成功"))
  .on("logout", () => console.log("[xxy] 已登出"))
  .on("connected", () => console.log("[xxy] 已连接"))
  .on("error", (err) => console.error("[xxy] 错误:", err))
  .on("message", async (msg) => {
    // Only handle text messages for now
    if (!msg.text) return;

    const userId = msg.from_user_id || msg.from || msg.session_id || msg.sender || "unknown";
    const incoming = msg.text.trim();
    if (!incoming) return;

    // Debug: log message keys on first message
    if (!debugged) {
      console.log("[xxy] msg keys:", Object.keys(msg));
      debugged = true;
    }
    console.log(`[←] ${userId}: ${incoming}`);

    // Save user context token for proactive messaging
    const ctxToken = msg.contextToken || msg._contextToken || msg.item?.context_token;
    if (ctxToken) {
      saveUser(userId, ctxToken);
      // 用户主动发消息，激活 1~2 次主动额度
      activateProactive(userId);
    }

    try {
      const reply = await askXxy(userId, incoming);

      const parts = splitMessages(reply, userId);
      const sentStickers = new Set(); // avoid sending same sticker twice

      for (const part of parts) {
        let { cleaned, tags } = extractStickers(part);

        // Auto-detect emotion if no explicit sticker tags
        if (tags.length === 0) {
          const emotion = detectEmotion(part);
          if (emotion) tags.push(emotion);
        }

        // Send text if there's content besides stickers
        if (cleaned) {
          console.log(`[→] xxy: ${cleaned}`);
          await msg.sendText(cleaned);
          await sleep(600 + Math.random() * 800);
        }

        // Send stickers (local first, deduplicate)
        for (const tag of tags) {
          console.log(`[→] xxy: [[${tag}]] 搜索中...`);
          const stickerPath = await fetchSticker(tag, sentStickers);
          if (stickerPath) {
            console.log(`[→] xxy: [[${tag}]] → 发送表情包`);
            sentStickers.add(stickerPath);
            await msg.sendImage(stickerPath);
            await sleep(500 + Math.random() * 500);
          } else {
            console.log(`[→] xxy: [[${tag}]] (未找到表情包)`);
          }
        }
      }
    } catch (err) {
      console.error("[xxy] Claude 调用失败:", err.message);
      // Don't expose errors to the user
    }
  });

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Save history on exit
process.on("SIGINT", () => {
  console.log("\n[xxy] 正在保存对话历史...");
  saveHistory();
  process.exit(0);
});
process.on("SIGTERM", () => {
  saveHistory();
  process.exit(0);
});

console.log("[xxy] 启动中...");
bot.ensureLogin();
