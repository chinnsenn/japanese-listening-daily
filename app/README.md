# 精聴ノート · Cloudflare 应用

每天一段 1〜3 分钟的真实日语：听一遍，用自己的话写（或说）出来，和原文对照，再拿来说自己的事。Cloudflare Workers + D1 + R2，域名 `listening.chinnsenn.com` 公开能看，任何人经 Cloudflare Access 邮箱登录后能写自己的记录（按邮箱分开，互相看不见），每日任务用管理员密钥写新一期。

2026-12-30 整站重做：前端全部重写，服务端加了按栏保存和「昨日の続き」。原有功能都保留，旧记录照样能看能改，每日任务的接口不变。

## 一天怎么走

| | 做什么 | 说明 |
|---|---|---|
| 昨日の続き | 最多 3 张 | 前一天听错、没听出来、写错的地方，连续两次答对就毕业。可以跳过 |
| ① 聞く | 不停，听一遍 | 没听清按「？」，声音不停。听完选一个大概听懂多少 |
| ② 書く／話す | 分成 2〜4 段，用自己的话 | 三段一直都能写，听到哪段的结尾自动停。写完 1 段当天就算完成 |
| ③ 答え合わせ | 4 道题 → 自己的文和原文并排 | AI 对照原文，分成听错、打错、文法、没写到。选最多 3 处留到明天。最後に「原文の構造を見る」で逐句结构解析（成分着色、骨組み、文型、聞く合図、中文；含原文整句，只给站长，③ 打开前不出现） |
| ④ 使う | 听写或跟读 2 句，用句型说自己的事 | 加分项 |
| まとめ | 两个分数，接下来几天要做的 | もう一段、写一句感想 |

另外两页：**練習**（+3／+7 天复习、もう一段、声でもう一度、旧期的自由练习）和 **記録**（按日期的书架或一览、每一天的页面、分数曲线、没听懂的词和批改）。

**写还是说**随时能换（②和④的右上角、設定）。默认写，在图书馆、咖啡厅不用出声就能做完全部；两种方式完成条件和分数权重一样。

设计上的几条规矩：每个画面只有 1 个蓝色按钮，就是下一步；三种字体分开三种话（界面＝黑体，节目里的话＝明朝，自己写的＝铅笔字）；界面全日语、です・ます，中文只作理解用的小字并加 `lang="zh"`；没存上就明说没存上。控件样张在 `/ui.html`。

## 架构

没有构建步骤。前端是原生 ES 模块，用 Preact + htm + signals（三个库合成一个文件 `public/js/vendor/ui.js`，不走 CDN）。要升级这三个库：装好后写一个只有 `export { h, render, Fragment } from "preact"; export { useState, useEffect, useLayoutEffect, useRef } from "preact/hooks"; export { signal, computed, effect, batch, untracked } from "@preact/signals"; import htm from "htm"; import { h } from "preact"; export const html = htm.bind(h);` 的文件，用 `esbuild --bundle --minify --format=esm` 打成一个。

- `public/js/core/` — 纯计算，**浏览器和 Worker 用同一份**：`day`（一天的记录和新旧表的互换）、`score`（完成判定和点数）、`play`（在哪里停）、`carry`（明日もう一度）、`text`、`sync`（先存本机再送服务器）。
- `public/js/views/` — 画面，一个画面一个文件；`parts` 是共用控件，`dock` 是播放条，`panel` 是设置、AI 等弹层。
- `public/js/store.js` 状态和动作，`player.js` 播放逻辑，`youtube.js` 唯一的 iframe，`recorder.js` 录音，`route.js` 地址（`#/2026-12-30/write` 这种，刷新、返回键都有效）。
- `public/css/app.css` — 全部样式和颜色（浅、深两套）。
- `src/index.js` — Worker 入口和接口；`src/day.js` 按栏保存、昨日の続き；`src/daycheck.js` 和原文对照的 AI 批改。
- `schema.sql` — D1 的表。`migrations/` 按编号手动执行，做法写在各文件开头。
- `scripts/` — `generate-assets.mjs`（PNG 图标的内嵌 base64，改图标后 `npm run assets`）、`preload.mjs`（加了模块后 `npm run preload`）、`check.mjs`。
- `INVARIANTS.md` — 改代码前先看：哪些事不能变，哪些有测试钉住。

记录怎么存：新页面把一天拆成一栏一条写进 `day_fields`（每栏带最后动它的时刻），再由服务器写回以前的 `progress`、`uncertain_words`、`ai_corrections`。所以列表、统计、每日任务读的还是原来的表。`cards` 是昨日の続き，`active_days` 是练习过的日子。

权限分三层：

- 公开只读：练习列表、单期详情、日历。带 `Cache-Control`，每 IP 每分钟 120 次（单 isolate 内存计数，只挡突发）。
- 邮箱登录：Cloudflare Access 只保护 `/api/login`；保存等写接口靠 Worker 自己的 session cookie。写接口每 IP＋邮箱每分钟 300 次。
- 管理员：`Authorization: Bearer <ADMIN_TOKEN>`，每日任务写新一期、写回讲解、读站长的表现摘要。

## 部署状态

已部署（2026-12-17）：

- 域名：`listening.chinnsenn.com`（custom domain，公开访问）
- Worker：`japanese-listening-daily`
- D1 数据库：`japanese-listening-daily`（database_id 已填入 `wrangler.toml`），表结构与第 1 期种子已灌入
- 登录：Cloudflare Access 邮箱登录，任意邮箱可登录、记录按邮箱区分，只保护 `/api/login`
- 管理员接口：`Authorization: Bearer <ADMIN_TOKEN>`；token 值不在仓库里，由每日任务从本地私有文件读取
- 前端文本资源走 Static Assets 绑定；只有 PNG 图标内嵌在 `src/assets.generated.js`

重新部署（CI/CD，2026-12-18 起；2026-12-21 改为只打 tag 触发）：打版本 tag（如 `v56`）推送后，GitHub Actions（`.github/workflows/deploy.yml`）自动跑：生成内嵌前端（`npm run assets`）→ `npm run check` → `npm test` → `wrangler deploy`。普通推送/合并到 `main` 不再触发部署。也可以在仓库 Actions 页手动 Run workflow。部署凭据是仓库 secret `CLOUDFLARE_API_TOKEN`（Cloudflare API Token，「Edit Cloudflare Workers」模板 + Account D1 Edit，限定 chinnsenn 账号和 chinnsenn.com zone），account ID 写在 workflow 里（不是密钥）。D1 migration 不进 CI，表结构变更仍手动执行，避免推代码误改数据。

手动部署（备用）：

```bash
cd app
npm run assets   # 改过图标时才需要
npm run check && npm test
npx wrangler deploy
```

secret（`SESSION_SECRET`、`ADMIN_TOKEN`）已在 Cloudflare 侧设置，不要写进代码或仓库；轮换用 `npx wrangler secret put <名字>`。本地开发：`npm run dev`，本地 `.dev.vars` 放测试值，不要提交。

## API 一览

公开只读：

- `GET /api/episodes` — 全部期数摘要（含状态），按日期倒序。
- `GET /api/episodes/latest` — 今日一期（今天或最近一期）详情，首屏一发请求；响应同 `:date`。
- `GET /api/episodes/:date?today=YYYY-MM-DD` — 单期详情；登录时附带本人的 `fields`（按栏的记录）、`cards`（今天要做的昨日の続き）、`words`（没听懂的词）和以前格式的 `progress`。只有登录邮箱是站长本人（`OWNER_EMAIL`）时才带 `transcriptText`、`transcriptLines`、`sentenceParse`（逐句结构解析，issue #31）；未登录、朋友账号、列表和日历接口一律不返回。
- `GET /api/calendar?month=YYYY-MM` — 某月任务。
- `GET /api/reviews?today=YYYY-MM-DD` — 复习队列：练过的期在第 3 天和第 7 天到期（按 episode date 算，过期保留并标逾期天数），含框架、问题、原句时间戳（只给时间不给逐字稿）、本人写过的文和生词；`doneToday` 是今天已做的。无到期时给 `nextDueDate`。`today` 缺省为东京日期。登录的人只列练过的期。

登录：

- `GET /api/login` — Cloudflare Access 保护，邮箱登录后跳回首页（前端「登录」按钮指向这里）。
- `POST /api/logout`
- `GET /api/me` — `{ "loggedIn": true/false, "email": "..." }`

登录后写（只读写自己邮箱的记录）：

- `POST /api/free-sessions/:date` — 记录一次自由练习（登录后）：body `{mode: listen|retell|shadow, durationSec}`（时长夹 0–3600 秒，非法 mode 400、期不存在 404、未登录 401），返回 session 与本周次数。只写 `free_sessions`，不碰 progress。`GET /api/free-sessions?from=&to=` 查本人记录（from/to 为记录日的 JST 日期，可选，格式不对 400；最多 200 条，含 episode date）。`/api/stats` 附带 `freeWeekly`（最近 4 个 7 天桶，以 today 为终点、JST 日期，旧→新）与 `freeThisWeek`（最后一桶）；连续天数只看 progress 活动日期，自由练习不计。
- `PUT /api/day/:date` — 保存一天的记录（新页面用）：body `{now, dev, fields: [{name, v, at, base, drop?}]}`，返回每栏现在的内容和当天状态。栏名见 `public/js/core/day.js` 的 `FIELD_RE`；`base` 是这台设备最后见过的版本，见过之后别处又改过就算冲突，旧的那句留在 `other`。
- `GET /api/cards` / `POST /api/cards/:id` — 昨日の続き：全部卡片；回答一张 `{ok, today}`。
- `POST /api/ai/day-check` — ③ 的批改：body `{date, model, texts: [{row, text, mode}]}`，返回 `{fixes}`，分 `mishear`／`typo`／`grammar`／`missing`。和原文对照（只有站长本人用逐字稿，别人用公开的短句）。
- `PUT /api/progress/:date` — 以前的保存接口。开着旧页面的设备还会用，内容同样并进新的记录。
- `GET /api/uncertain-words` — 没听懂的词汇总（两类）。
- `POST /api/uncertain-words` — body `{ "date", "heardText", "context", "atSec" }`。同一期同一个词合并到已有条目。新页面记的「？」和词走 `PUT /api/day`，由服务器同步到这里。
- `PATCH /api/uncertain-words/:id` — 编辑自己的条目（heardText/context/atSec）；改词本身会清掉已写讲解、状态回待讲解；改成已有词返回 409。
- `DELETE /api/uncertain-words/:id`
- `PUT /api/reviews/:date/:offset`（offset 为 3 或 7）— 保存复习造句草稿。
- `POST /api/reviews/:date/:offset/complete` — 标记该轮复习完成（两轮分别记，幂等）。
- `GET /api/ai/models` / `POST /api/ai/chat` — AI 询问（登录后，见下「AIに聞く」）。
- `POST /api/ai/check` — 批改一句（④ 的句型回答、复习、旧页面）：body `{date, kind: retell|frame|apply|review|answer, text, task?, frameText?, model?, inputMode?: voice|type}`，返回 verdict、usedFrame、errors、corrected、comment，错误按邮箱存 `ai_corrections`，同一句重查替换旧的。`GET /api/corrections` 查本人的批改和按类型的统计。
- `PUT /api/recordings/:date?duration=秒` — 上传复述录音（audio/*，≤10MB），存 R2 bucket `japanese-listening-recordings`，key 为 `邮箱/日期`，每期只保留最近一次；`GET` 回放自己的，`DELETE` 删除。单期详情和复习队列附带 `recording` 元信息（时长/保存时间）。
- `PUT /api/recordings/:date/shadow/:a?duration=秒&b=秒` — 上传跟读录音（issue #3，audio/*，单条 ≤30 秒、≤2MB，A–B 区間 ≤30 秒），存同一 R2 bucket，key 为 `邮箱/日期/shadow-<A点整数秒>`，b/时长/保存时间在 customMetadata；每人每期最多 5 条，第 6 条替换最旧一条。`GET /api/recordings/:date/shadow` 列本人该期元信息（a/b/时长/保存时间/大小），`GET .../shadow/:a` 回放自己的（他人 404、未登录 401），`DELETE .../shadow/:a` 删除。鉴权与限流同复述录音；复述录音 key 与接口不变。

管理员（Bearer `ADMIN_TOKEN`）：

- `POST /api/admin/episodes` — 按日期 upsert 新一期，不覆盖进度。
- `GET /api/admin/learner-summary?days=7` — 站长最近 N 天表现摘要（issue #8，`days` 夹 1–30、缺省 7）：每期日期/频道/片段秒数/第 1 遍自评/聞き取り分/アウトプット分/是否完成、漏词（词/次数/最近日期）、AI 错题按类型计数与最近 5 条（原句/改正句），附两分均值与完成期数。issue #25 起每期另加 `outputMode`（voice/type/mixed/null）、`typedChunkAvgSec`、`dictationSelf:{ok,partly,miss}`，汇总加 `voiceDays`/`typedDays`；只数自评、不出任何打字/听写文字。只返回 `OWNER_EMAIL` 的数据，不接受指定其他邮箱；不含逐字稿、复述转写、chunk 转写。无/错 token 401。重做时加了 `misheard`（听错的词：日期、正确的词、听成了什么），其余不变。每日任务选材前调用，调整规则见仓库根 `PROMPT.md` 第 12 条。
- `GET /api/admin/uncertain-words` — 待讲解条目列表。
- `PATCH /api/admin/uncertain-words/:id` — 写回讲解（reading/meaning/difference/example），状态变已讲解。

## AIに聞く（内嵌 AI 询问）

顶栏「AIに聞く」打开面板，可就当期练习提问（快捷问题、流式回答、当期会话历史）。自动带入当期标题和句型框架；逐字稿仅站长本人登录时带入，且只发给配置的 AI 服务，界面有注明。选中原文里的词，可以查意思、问 AI、留到明天。内置提示词（角色为精通中文的日语母语老师、默认用简体中文解释、日语例句简单完整并带中文意思、讲清原句意思与相近表达区别并给生活例句、不直接给题目答案）在面板里可修改并保存到 localStorage，可一键恢复默认。默认提示词带版本号：浏览器里存的是旧默认时自动更新为新默认，用户改过的保留并提示可恢复默认。

**配置（GitHub Secrets，单 provider）**：仓库 Settings → Secrets and variables → Actions 加 secret（前两个必填，后两个可选），CI 部署时注入为 Worker secrets：

| Secret | 必填 | 内容 |
|---|---|---|
| `AI_BASE_URL` | 是 | OpenAI 兼容 API 根，到 `/v1` 为止，如 `https://openrouter.ai/api/v1`（只允许公开 https） |
| `AI_API_KEY` | 是 | 该服务的 API key |
| `AI_MODELS` | 否 | 可选覆盖：逗号分隔模型列表，如 `openai/gpt-4o-mini,anthropic/claude-sonnet-4`。填了前端下拉用它且请求模型必须在列表内；不填则 Worker 带 key 自动请求上游 `GET {AI_BASE_URL}/models` 拉列表（缓存 5 分钟），拉取失败时面板报错并可手动输入模型名 |
| `AI_DEFAULT_MODEL` | 否 | 默认模型；不填用模型列表第一个 |

加完 secret 后 push 任意 `app/**` 改动（或 Actions 页手动 Run workflow）触发部署注入。base_url 和 key 永不下发前端：前端登录后调 `GET /api/ai/models` 只拿到模型列表（`AI_MODELS` 覆盖优先，否则上游 `/models` 的 `data[].id`）和是否已配置，提问经 `POST /api/ai/chat` 由 Worker 带 key 转发。CF Access 只保护 `/api/login`，`/api/ai/*` 由 Worker 自己验 session cookie，未登录 401；每用户每分钟限 20 次。未配置时接口返回 503 并写明要加的 secret 名。

## 每日任务如何写新一期

每天早上 6 点的自动任务选好素材、出好题之后，往管理员接口发一个 POST，同时继续往 GitHub 仓库存档：

```bash
curl -X POST https://listening.chinnsenn.com/api/admin/episodes \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "content-type: application/json" \
  -d '{
    "date": "2026-12-18",
    "issueNo": 2,
    "channel": "频道名",
    "title": "标题",
    "youtubeUrl": "https://www.youtube.com/watch?v=VIDEO_ID",
    "videoId": "VIDEO_ID",
    "segmentStartSec": 120,
    "segmentEndSec": 260,
    "segmentLabel": "2:00–4:20",
    "transcriptUrl": "官方文本页链接",
    "transcriptLocator": "片段在文本中的定位说明",
    "transcriptLines": [{"t": 92.9, "text": "带时间戳分句逐字稿（整期或片段前后；仅站长邮箱登录可见，片段内高亮、点时间戳跳转）"}],
    "transcriptText": "旧格式纯文本逐字稿（transcriptLines 优先）",
    "questions": [
      { "question": "日语题干", "options": ["选项1", "选项2", "选项3"],
        "answer": 0, "explanation": "中文讲解" }
    ],
    "focusCards": [
      { "title": "二つの場合", "hint": "二つの場合を比べています。違いはどこですか。「1つ目は」「もう1つは」を聞いてください。", "zh": "两种情况，区别在哪" }
    ],
    "expressions": [
      { "text": "○○の経験がなかったので、最初は○○で働きました", "reading": "读音", "meaning": "中文说明：框架意思和套用方法",
        "original": "音频中的原句（短引，可公开）", "examples": ["新句子1", "新句子2（套本人生活）", "新句子3"] }
    ],
    "retellCheckpoints": [
      { "t": 330, "jp": "ここまでの移動を一文で言ってください。", "zh": "用一句话说刚才的移动" }
    ],
    "extraSegments": [
      { "startSec": 410, "endSec": 520, "label": "仕事の話の続きです",
        "retellCheckpoints": [{ "t": 445, "jp": "ここまでを一文で言ってください。", "zh": "用一句话说刚才这一小段" }],
        "focusCards": [{ "title": "誰が", "hint": "誰が何をしましたか。", "zh": "谁对谁做了什么" }] }
    ],
    "stepPrompts": {
      "retell": [{ "jp": "复述角度（日语，只给角度和要素类型，不给结论）", "zh": "中文小字" }],
      "apply": { "jp": "套用任务（结合本期框架和他的生活）", "zh": "中文小字" },
      "frameTasks": ["每个框架一条具体造句任务（与 expressions 等长）"],
      "frameQuestions": [{ "jp": "能用该框架自然回答的日语问题（与 expressions 等长）", "zh": "中文小字" }],
      "shadow": [{ "text": "跟读关键原句（短引）", "note": "中文说明为什么跟这句" }]
    },
    "sentenceParse": [
      { "chunks": [{ "text": "家族が", "role": "subj" }, { "text": "料理を", "role": "obj" }, { "text": "囲みます", "role": "pred" }],
        "skeleton": "家族が → 囲みます", "mods": ["お正月には：いつの話か"],
        "pattern": "○○が△△を囲みます", "cue": "「を」のあとに述語が来ます", "zh": "家人围着菜肴" }
    ],
    "retellText": "日语复述参考",
    "applyText": "套用到自己身上的日语句子",
    "whyText": "为什么选这一期"
  }'
```

约定：素材只用 YouTube、约 2 分钟片段（目标 90 秒–2 分 30 秒，须构成完整意思单元：一个话题/论点讲完，完整意思优先可略超、不默认接近 3 分钟）、出题日语讲解中文、界面全日语（脚手架中文除外）、整期 20 分钟封顶。逐字稿带时间戳分句写 `transcriptLines`（[{t:句首秒,text}]，整期或片段前后约1分钟，③ 里点时间就从那一句放）、只进私有字段（仅站长邮箱登录可见）；GitHub 和通知里只放官方链接和定位，不放全文。逐字稿须与片段起止同步（改边界必须同步改文本），并按语义格式化：分段空行、一句一行、去时间戳和重复行、保留原话。① 的三张听力焦点卡写 `focusCards`（恰好 3 张 {title,hint,zh}）：基于本期片段真实结构生成，只指结构信号（如分类、否定、转折、因果的信号词），绝不透露内容结论、人物结果或题目答案；title/hint 日语简单完整句，zh 中文小字。缺省时页面回退通用模板，管理员重写不带 focusCards 时保留已有卡。每个句型框架必须带 `original`（音频原句短引）和 `examples`（3 个新句子，简单完整日语，至少 1 个套本人生活：便利店打工/求职面试/在日生活）。`transcriptText` 缺省时保留库里已有文本，传空字符串则清空。每步题目/提示都按本期实际内容构建（2026-12-20 用户定）：`stepPrompts.retell` 2–3 条复述角度——复述在做题前，只给角度和必须包含的要素类型，绝不给结论/答案；`apply` 结合本期框架与他的生活（便利店/求职/在日生活）出具体套用任务；`frameTasks` 与 expressions 等长，每条是该框架的具体造句任务；`frameQuestions` 与 expressions 等长，每条是能用该框架自然回答的日语问题（和便利店打工/求职/在日生活有关，简单完整です・ます），长度不等整体丢弃、页面回退用 frameTasks 文字当问题，管理员重写省略 frameQuestions（或整个 stepPrompts）时保留旧值；`shadow` 指定本期 1–2 句关键原句（短引），时间戳由服务端从私有逐字稿推导、页面可点播。缺省时页面回退通用提示，管理员重写不带 stepPrompts 时保留已有。

## 新一期各字段用在哪里

- `focusCards` — ① 听的时候看的三个手がかり。
- `retellCheckpoints` — ② 分段的地方和提示语。2–4 个 `[{t,jp,zh}]`，放在意思单元边界，`t` 在 `[segmentStartSec+5, segmentEndSec-1]` 内、严格递增、间隔 ≥15 秒，`jp` 只给角度不给结论。提示语里的「言ってください」在写的模式下显示为「書いてください」。不合法就整体丢弃，页面均分 3 段；重写时省略则保留旧值。
- `questions` — ③ 的题。`transcriptLines` — ③ 的原文（仅站长本人）。
- `stepPrompts.shadow` — ④ 听写或跟读的句子（最多用 2 句，要能在逐字稿里找到）。`expressions` 和 `stepPrompts.frameQuestions`／`frameTasks` — ④ 的句型和问题，也用于复习。`frameQuestions` 与 `expressions` 等长才用。
- `stepPrompts.retell` — ② 全体の文 和自由练习「思い出して出す」的角度。`retellText` — 参考の文，自己打开才看得到。
- `studyNotes` — ③ 最后的「文型と言葉」。`whyText` — 「この回について」。
- `sentenceParse` — ③ 最后的逐句结构解析（issue #31）：每句 `{chunks:[{text,role}], skeleton, mods, pattern, cue, zh}`，role 只认 `subj`（主語）/`obj`（対象）/`pred`（述語）/`mod`（修飾）/`conn`（つなぎ），其余落到修飾，坏条目丢弃，最多 60 句。含原文整句，与逐字稿同级：只进私有字段、只给站长邮箱，GitHub 存档和通知不放。省略保留旧值，传 `[]` 清空；没有解析的期界面显示「この期はまだありません」。
- `extraSegments` — もう一段，最多 2 段 `[{startSec,endSec,label,retellCheckpoints?,focusCards?}]`，每段 60–150 秒，与主片段及彼此不重叠；省略保留旧值，传 `[]` 清空。

每日任务按表现调整选材的规则见仓库根 `PROMPT.md` 第 12 条。

## 本地验证

```bash
npm run check   # 全部 JS 的语法、index.html 的模块列表
npm test        # 接口、保存、同步、点数（Node 22 自带的 SQLite，不用装东西）
```

浏览器测试按用户故事走一遍，桌面和手机两种大小。Worker 是真的，数据库是真的 SQLite，YouTube、语音识别和 AI 服务是替身。需要另外装 `playwright-core` 和 Chromium，不在 CI 里跑：

```bash
npm i --no-save playwright-core
CHROMIUM=/path/to/chrome npm run test:browser              # 全部
CHROMIUM=/path/to/chrome npm run test:browser -- S6 --phone  # 名字含 S6 的，只跑手机
```

本机看页面：`node test/browser/server.mjs 8821`，打开 `http://localhost:8821`（数据是虚构的，每次启动清空）。
