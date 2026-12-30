# 日语精听练习 · Cloudflare 应用

一个简单的非静态网页应用：Cloudflare Workers + D1，已部署上线。域名 `listening.chinnsenn.com` 公开能看练习，任何人经 Cloudflare Access 邮箱登录后都能写自己的记录（按邮箱区分，互不可见），每日自动任务用管理员密钥写新一期。第 1 期已上线。

导航只有三个：今日、練習、記録（issue #10，2026-12-21）。「練習」集中今日到期复习、もう一段与旧期自由练习（每期可选「聞いて言う」「真似する」）；「記録」含两条曲线与カレンダー／これまでの回／聞き取れなかった言葉三个子页签。顶栏右侧保留「AIに聞く」、连续天数与主题切换；「使い方」在 AI 面板与記録页底部，不再常驻。

界面（设计规范 issue #11，2026-12-21 落地）：

设计原则：

- 95% 中性色，颜色只表语义：蓝 = 当前/操作，绿 = 完成，橙 = 提醒和「アウトプット」，红 = 录音和错误。
- 层级靠间距和底色；阴影只给浮层（播放条、弹层、Toast）。
- 每屏最多一个 primary 按钮。
- 听的时候少看屏：暂停时最大的控件是录音键。
- 不剧透：字幕和逐字稿默认隐藏。
- 界面文案全日语（简单完整句、です・ます）；中文只用于理解脚手架，加 `lang="zh"`。

Token 与控件：颜色、字号、间距、圆角、阴影、控件高度、层级、动效全部收在 `public/tokens.css`（浅/深两套主题，`<html data-theme="dark">` 切换；字号层级 `.display/.title/.body/.caption/.label/.numeral/.transcript/.scaffold-zh` 也在该文件）。`public/components.css` 是 16 个基础控件（`jl-` 前缀：Button、IconButton、RecordButton、TextField、Switch、Segmented、Chip、Tag、Card、RoundProgress、ScoreChart、PlayerControls、SubtitleLine、Navigation、Toast、Dialog/BottomSheet/States），含全部变体与默认/悬停（`@media (hover:hover)`）/按下/聚焦（`:focus-visible` + `--focus-ring`）/禁用/加载/错误状态，桌面与手机（<720px）尺寸按规范表。`public/styles.css` 只剩页面布局与页面专属样式。**颜色只来自 tokens.css**：styles.css 与 components.css 不写裸十六进制/`rgb(`（白名单只有 `#fff` 开关/轨道滑块），静态测试钉住（INVARIANTS 第 26 条）。控件页 `public/ui.html` 静态列全部控件的变体与状态（`.is-hover/.is-active/.is-focus` 模拟状态、顶部浅/深切换、noindex、不进导航），直接访问 `/ui.html` 核对。对比度：正文/次要文字/按钮/标签文字 ≥4.5:1，控件边框（`--line-strong`）/聚焦环/图标 ≥3:1；`--good` 浅色 #007a29，不用 #8e8e93 作文字。`index.html` 按 tokens→components→styles 顺序带同一 `?v=` 加载，三者 `_headers` immutable 长缓存。

流程（issue #10 按「边听边说」重建）：今日练习按听的轮次分四段——①聞く（播完 5 档理解自评）→ ②聞いて言う（复述点自动暂停、提示音、按住说话录音、続きを聞く；整段复述折叠保留）→ ③真似する（自动选 ≤2 句、文字默认折叠、原音/自分波形对比、AB 次数与速度）→ 確かめる（结构题 + 句型造句与口头回答同屏；答完在結果才注入逐字稿与「詳しい解説」，此前 DOM 里也没有逐字稿文本）。**①②做完即今日完成**（最小完成 issue #7：盲听≥1＋开口关卡，关卡＝整段复述录音≥15秒、分段复述做一个、或「今日はスキップ」任一；③与確かめる是加分项，界面明示；旧已完成且过关卡的保留），完成显示绿色横条与连续天数、不弹窗，无手动状态。想多练的固定去处：結果页「もう一段 聞く」为主要下一步（播放从加练起点、iframe 不重建），「練習」页集中复习/もう一段/旧期自由练习。結果页两分数卡（本期+上期）+ 最近 5 期两条曲线：「聞き取り」（实线）= 第1遍自评50%+结构题50%，「アウトプット」（虚线）= 整段复述30%+分段复述20%+跟读15%+句型口头回答15%+AI批改20%（回答与 AI 每错一处扣20分，缺项按剩余权重折算，全部缺失为 null）。取消底部步进条，下一步按钮在每个状态卡片里；可点五段带文字进度条回前一段，不能进入段点了弹 toast 说明原因。布局三断点（issue #23）：≥1100px 练习中两栏（左 360px 播放器卡+停靠 Memo、右主内容，最大宽 1320px，练习中无侧栏，①合図卡/②言ったこと/③跟读句都在主栏；開始/結果主栏+340px 侧栏）；720–1099px 播放器顶部横条吸顶+单栏、Memo 底部抽屉；<720px 单栏（进度条只显编号、当前段显名字，录音大键在拇指区、最底部迷你播放条带「✎ メモ」、练习中隐藏底部 Tab、打字自动暂停不变）。合図标记为轨道刻度+下方编号，只在②/もう一段第2遍/自由练习聞いて言う显示。按住说话：指针按下录音松开停止（桌面 ②长按空格、③长按 R；②暂停卡空格短按=続きを聞く），松开后显示转写或「文字にできませんでした」，不支持 SpeechRecognition 只显示时长；提示音为 WebAudio 短音（到复述点前约 0.3 秒、设置可关、不加资源文件）。③自动选句纯函数 `pickShadowTargets`：优先 ②录音短于 4 秒或「今回は言わない」点附近的句，其次 Memo 记词时间点附近，最多 2 句。状态机纯函数 `roundState`/`canEnter` 由旧 progress 字段映射（不改数据表/评分/完成规则），旧期打开已完成段显示完成。渐进披露：每段说明折叠进「やり方」；首次 Onboarding 4 枚可跳过。中文脚手架保留在题目 explanation、框架 meaning、精读中文意思、whyText、applyText。

## 架构

- `src/index.js` — Worker 入口。`/api/*` 走后端逻辑，其余交给静态资源。
- `public/` — 前端单页（原生 HTML/CSS/JS，无构建步骤），通过 Workers Static Assets 发布。样式三层：`tokens.css`（设计 token）→ `components.css`（jl- 基础控件）→ `styles.css`（页面布局）；`ui.html` 是控件页（noindex）。
- `schema.sql` — D1 表结构：`episodes`、`progress`、`uncertain_words`、`reviews`；后三表带 `user_email`，progress 主键为 `(episode_id, user_email)`，reviews 主键为 `(episode_id, user_email, offset_days)`。
- `migrations/015-quiet-mode.sql` — 静かモード（2026-12-23 issue #25）：`progress` 加 `retell_mode`/`dictations_json`、`free_sessions` 与 `ai_corrections` 加 `input_mode`。手动执行到远程 D1 后再推代码（已执行并核对四列与默认值）。
- `migrations/014-free-sessions.sql` — 新表 `free_sessions`（2026-12-21 自由練習 issue #6）：过去期的自由练习按邮箱单独记次数（mode=listen/retell/shadow），不改 progress/点数/复习队列/连续天数。手动执行到远程 D1 后再推代码。
- `migrations/013-extra-segments.sql` — episodes 加 `extra_segments_json`、progress 加 `extra_progress_json`（2026-12-21 もう一段 issue #5）：同一视频相邻加练片段与按邮箱的加练进度。手动执行到远程 D1 后再推代码。
- `migrations/007-retell-gate.sql` — progress 加 `retell_score`/`retell_transcript`/`retell_done`/`retell_skipped`（2026-12-20 声に出す関門）：第 2 步录音满 15 秒或点「今日はスキップ」才能标记整期完成（前端拦截 + 服务端把无关卡的 done 降级 in_progress）；录音时并行跑浏览器 SpeechRecognition（ja-JP）转写，本地评分＝框架关键词覆盖 50＋时长 30（45 秒满分）＋转写字数 20（120 字满分），反馈中文指出缺哪个框架；无转写时降级时长 60＋自评 40。转写只存本人 progress，不进公开/stats 接口。记录卡加复述分数曲线与跳过次数（只呈现数字）。手动执行到远程 D1 后再推代码。
- `migrations/006-first-listen-pct.sql` — progress 加 `first_listen_pct`（第 1 遍理解自评 0–100，可空；2026-12-20 手动执行到远程 D1）。首页左栏「記録」卡显示连续天数（按 progress 在 JST 的活动日期算：当天没练不算断、隔天没练才断，另显历史最长与总天数）、自评折线、录音列表对比；数据走 `GET /api/stats`，按邮箱隔离，未登录 401。
- `migrations/004-reviews.sql` — 复习队列表（2026-12-18 已手动执行到远程 D1）。
- `migrations/001-multi-user.sql` — 单人版升多用户的一次性迁移（已执行，旧记录归站长邮箱）。
- `migrations/002-transcript-text.sql` — episodes 加 `transcript_text` 列（片段逐字稿，私有）。SQLite 无 ADD COLUMN IF NOT EXISTS，执行前先查 `PRAGMA table_info(episodes)`，列不存在才跑。
- `scripts/generate-assets.mjs` — 重新生成 `src/assets.generated.js`（只内嵌 PNG 图标的 base64：GitHub 快照推送是纯 UTF-8，CI 里没有 PNG 文件）。文本资源由 Workers Static Assets 绑定直接供，不再内嵌进 Worker（2026-12-20 瘦身，bundle 内嵌部分 248KB→59KB）。改图标后跑 `npm run assets`，不要手改生成文件。
- `public/_headers` — 静态资源缓存：`app.js`/`tokens.css`/`components.css`/`styles.css` 带 `?v=NN` 版本号、immutable 长缓存；**发版改前端必须 bump index.html 里的 `?v=`**，否则浏览器拿旧缓存。
- `INVARIANTS.md` — 隐含不变量清单，哪些已被测试钉住、哪些没有。
- 播放器（2026-12-20）：YouTube iframe 常驻底部播放条内（index.html 静态 `#player`），默认裁切隐藏（200×113、opacity 0 + clip-path，不用 display:none 以免浏览器暂停），「動画を表示」只切 CSS class 展开、绝不重建 iframe；四段与复习/自由练习共用同一播放器（桌面左栏卡、平板顶部横条、手机底部迷你条，同一 DOM 节点不搬动）。
- `seed.sql` — 第 1 期种子数据和初始进度。
- `test/worker.test.mjs` — Node 测试，mock D1 验证路由和鉴权。
- `wrangler.toml` — Worker、静态资源、D1 binding 和 custom domain 配置。

权限分三层：

- 公开只读：练习列表、单期详情、日历。带 `Cache-Control`，另有内存计数限流（每 IP 每分钟 120 次）。注意内存限流只在单个 isolate 内有效、冷启动清零，只是挡突发；要真防护在 Cloudflare 面板加 rate limiting 规则。
- 邮箱登录（多用户）：Cloudflare Access 邮箱验证码登录，任意邮箱可登录，只保护 `/api/login`（保存等写接口靠 Worker 自己的 session cookie 鉴权，Access 拦截会让保存失败，2026-12-18 已收窄）。Worker 认 Access 注入的邮箱头，并把邮箱写进签名 session cookie；进度、没听懂的词、日历/列表状态都按当前邮箱过滤，互不可见。写接口另有内存限流（每 IP+邮箱每分钟 300 次）。
- 管理员：`Authorization: Bearer <ADMIN_TOKEN>`，每日任务写新一期、把讲解写回待讲解条目、选材前读站长表现摘要（issue #8）。写新一期是按日期 upsert，不覆盖已有进度。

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
npm run assets   # 改过 public/ 时先重新生成内嵌前端
npm run check && npm test
npx wrangler deploy
```

secret（`SESSION_SECRET`、`ADMIN_TOKEN`）已在 Cloudflare 侧设置，不要写进代码或仓库；轮换用 `npx wrangler secret put <名字>`。本地开发：`npm run dev`，本地 `.dev.vars` 放测试值，不要提交。

## API 一览

公开只读：

- `GET /api/episodes` — 全部期数摘要（含状态），按日期倒序。
- `GET /api/episodes/latest` — 今日一期（今天或最近一期）详情，首屏一发请求；响应同 `:date`。
- `GET /api/episodes/:date` — 单期详情；登录时附带进度和「听出来了但意思不准」条目。仅当登录邮箱是站长本人（`OWNER_EMAIL`，默认 iamchinnsenn@gmail.com）时，响应才带 `transcriptText`（片段逐字稿）；未登录、朋友账号、列表和日历接口一律不返回该字段。
- `GET /api/calendar?month=YYYY-MM` — 某月任务。
- `GET /api/reviews?today=YYYY-MM-DD` — 复习队列：每期在播出后第 3 天和第 7 天到期（按 episode date 算，过期保留并标逾期天数），含框架、原句时间戳（只给时间不给逐字稿）、登录用户的生词/意思不准条目和造句草稿；无到期时给 `nextDueDate` 和 upcoming。`today` 缺省为东京日期。

登录：

- `GET /api/login` — Cloudflare Access 保护，邮箱登录后跳回首页（前端「登录」按钮指向这里）。
- `POST /api/logout`
- `GET /api/me` — `{ "loggedIn": true/false, "email": "..." }`

登录后写（只读写自己邮箱的记录）：

- `POST /api/free-sessions/:date` — 记录一次自由练习（登录后）：body `{mode: listen|retell|shadow, durationSec}`（时长夹 0–3600 秒，非法 mode 400、期不存在 404、未登录 401），返回 session 与本周次数。只写 `free_sessions`，不碰 progress。`GET /api/free-sessions?from=&to=` 查本人记录（from/to 为记录日的 JST 日期，可选，格式不对 400；最多 200 条，含 episode date）。`/api/stats` 附带 `freeWeekly`（最近 4 个 7 天桶，以 today 为终点、JST 日期，旧→新）与 `freeThisWeek`（最后一桶）；连续天数只看 progress 活动日期，自由练习不计。
- `PUT /api/progress/:date` — 保存作答、得分、盲听、跟读、没听懂的词、状态、备注。`chunkRetells`（第 2 遍小复述，最多 4 条 `{i,durationSec,transcript,at}`，单条转写 ≤400 字，只存转写和时长不存音频）只在本人的 progress 里返回，公开详情、他人账号、`/api/stats` 永不带；省略该字段时保留已有值。`extraProgress`（もう一段加练进度，最多 2 条 `{i,blindDone,chunkRetells,doneAt}`，blindDone 夹 0–2）同样只在本人的 progress 里返回、省略保留；完成加练不改变主片段完成判定与点数，连续天数按 progress 活动日期算（含只有加练活动）。
- `GET /api/uncertain-words` — 没听懂的词汇总（两类）。
- `POST /api/uncertain-words` — body `{ "date", "heardText", "context", "atSec" }`。边听边记：入口只有一个 Memo（issue #23）：桌面停靠在左栏播放器下方卡片，平板/手机从迷你播放条「✎ メモ」打开底部抽屉（遮罩/Esc/閉じる关闭；层级低于 AI 面板与右键菜单），开始打字自动暂停播放，回车保存成功或 Esc 取消后若暂停前在播则自动恢复（保存失败保持暂停可重试，手动播放操作取消恢复预约），`atSec` 为开始打字时冻结的播放位置自动回退 6 秒（反应+打字延迟，钳制不早于片段起点；点播从回退点播约 8 秒覆盖该词，界面显示回退后时间）；同词重复记合并到已有条目（补位置/上下文，不重复计数）。记下的词同步出现在結果页同一列表，带时间戳按钮可点播回听那一处；与止まった言葉（missedWordsText）合并去重显示。右键菜单「加入」走同一通道并带当前时间。migration `010-uncertain-at-sec.sql` 须先手动执行到远程 D1 再推代码。
- `PATCH /api/uncertain-words/:id` — 编辑自己的条目（heardText/context/atSec）；改词本身会清掉已写讲解、状态回待讲解；改成已有词返回 409。第 5 步每条有 AIに聞く（带词与时间问 AI 讲解）/直す/消す。
- `DELETE /api/uncertain-words/:id`
- `PUT /api/reviews/:date/:offset`（offset 为 3 或 7）— 保存复习造句草稿。
- `POST /api/reviews/:date/:offset/complete` — 标记该轮复习完成（两轮分别记，幂等）。
- `GET /api/ai/models` / `POST /api/ai/chat` — AI 询问（登录后，见下「AIに聞く」）。
- `POST /api/ai/check` — AI 批改自由产出（登录后）：body `{date, kind: retell|frame|apply|review|answer, text, task?, frameText?, model?, inputMode?: voice|type}`（issue #25：`inputMode=type` 时 retell/answer 提示词按打字文看、ひらがなだけ不算错，缺省/非法按 voice 且 voice 提示词不变；错误行存 `input_mode`）。服务端拼提示词（本期框架+任务+原句，要求只输出 JSON：verdict/usedFrame/errors[{type,original,corrected,explanation}]/corrected/comment；复述与口头回答转写注明同音汉字不算错，`answer` 先判断是否回答问题、是否用上框架，`usedFrame` 缺省按 false），错误按邮箱存 `ai_corrections`（一错一行，type 为 particle/tense/conjugation/collocation/word_order/meaning/other）；同一句重查替换旧错误不重复计数。入口：第 2 步录音转写、套用造句输入、第 3 步每框架造句输入与「声で答える」（问题→录音转写可改→批改，结果显示「フレームを使いました／使っていません」；不支持语音识别自动切打字回答）、复习造句输入，按钮均为「AIにチェックしてもらう」。`GET /api/corrections` 查本人错题列表与按类型统计；`/api/stats` 附带最近 5 条与统计（记录卡显示，完整列表在「言葉」页）。migration `009-ai-corrections.sql`、`012-ai-answer-kind.sql`（ai_corrections 重建表加 `answer` kind：建新表→复制全部数据→删旧表→改名→重建索引）须先手动执行到远程 D1 再推代码。
- `PUT /api/recordings/:date?duration=秒` — 上传复述录音（audio/*，≤10MB），存 R2 bucket `japanese-listening-recordings`，key 为 `邮箱/日期`，每期只保留最近一次；`GET` 回放自己的，`DELETE` 删除。单期详情和复习队列附带 `recording` 元信息（时长/保存时间）。
- `PUT /api/recordings/:date/shadow/:a?duration=秒&b=秒` — 上传跟读录音（issue #3，audio/*，单条 ≤30 秒、≤2MB，A–B 区間 ≤30 秒），存同一 R2 bucket，key 为 `邮箱/日期/shadow-<A点整数秒>`，b/时长/保存时间在 customMetadata；每人每期最多 5 条，第 6 条替换最旧一条。`GET /api/recordings/:date/shadow` 列本人该期元信息（a/b/时长/保存时间/大小），`GET .../shadow/:a` 回放自己的（他人 404、未登录 401），`DELETE .../shadow/:a` 删除。鉴权与限流同复述录音；复述录音 key 与接口不变。前端在第 1 步第 3 遍用 AB 选区跟读（关键句点按设 AB），录完「原音→自分」先播 A–B 原声（B 点停）再播自己的录音；第 5 步关键句在 A 点落在句 t 前后 1 秒内时自动打勾。

管理员（Bearer `ADMIN_TOKEN`）：

- `POST /api/admin/episodes` — 按日期 upsert 新一期，不覆盖进度。
- `GET /api/admin/learner-summary?days=7` — 站长最近 N 天表现摘要（issue #8，`days` 夹 1–30、缺省 7）：每期日期/频道/片段秒数/第 1 遍自评/聞き取り分/アウトプット分/是否完成、漏词（词/次数/最近日期）、AI 错题按类型计数与最近 5 条（原句/改正句），附两分均值与完成期数。issue #25 起每期另加 `outputMode`（voice/type/mixed/null）、`typedChunkAvgSec`、`dictationSelf:{ok,partly,miss}`，汇总加 `voiceDays`/`typedDays`；只数自评、不出任何打字/听写文字。只返回 `OWNER_EMAIL` 的数据，不接受指定其他邮箱；不含逐字稿、复述转写、chunk 转写。无/错 token 401。每日任务选材前调用，调整规则见仓库根 `PROMPT.md` 第 12 条。
- `GET /api/admin/uncertain-words` — 待讲解条目列表。
- `PATCH /api/admin/uncertain-words/:id` — 写回讲解（reading/meaning/difference/example），状态变已讲解。

## AIに聞く（内嵌 AI 询问）

顶栏「AIに聞く」打开面板，可就当期练习提问（快捷问题、流式回答、当期会话历史）。自动带入当期标题和句型框架；逐字稿仅站长本人登录时带入，且只发给配置的 AI 服务，界面有注明。内置提示词（角色为精通中文的日语母语老师、默认用简体中文解释、日语例句简单完整并带中文意思、讲清原句意思与相近表达区别并给生活例句、不直接给题目答案）在面板里可修改并保存到 localStorage，可一键恢复默认。默认提示词带版本号：浏览器里存的是旧默认时自动更新为新默认，用户改过的保留并提示可恢复默认。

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
    "retellText": "日语复述参考",
    "applyText": "套用到自己身上的日语句子",
    "whyText": "为什么选这一期"
  }'
```

约定：素材只用 YouTube、约 2 分钟片段（目标 90 秒–2 分 30 秒，须构成完整意思单元：一个话题/论点讲完，完整意思优先可略超、不默认接近 3 分钟）、出题日语讲解中文、界面全日语（脚手架中文除外）、结构优先五步流程、整期 20 分钟封顶不听写。逐字稿带时间戳分句写 `transcriptLines`（[{t:句首秒,text}]，整期或片段前后约1分钟，页面片段内高亮、片段外弱化、点时间戳 seek 播放/再点暂停、当前句跟随高亮）、只进私有字段（仅站长邮箱登录可见）；GitHub 和通知里只放官方链接和定位，不放全文。逐字稿须与片段起止同步（改边界必须同步改文本），并按语义格式化：分段空行、一句一行、去时间戳和重复行、保留原话。第 1 步三张听力焦点卡写 `focusCards`（恰好 3 张 {title,hint,zh}）：基于本期片段真实结构生成，只指结构信号（如分类、否定、转折、因果的信号词），绝不透露内容结论、人物结果或题目答案；title/hint 日语简单完整句，zh 中文小字。缺省时页面回退通用模板，管理员重写不带 focusCards 时保留已有卡。每个句型框架必须带 `original`（音频原句短引）和 `examples`（3 个新句子，简单完整日语，至少 1 个套本人生活：便利店打工/求职面试/在日生活）。`transcriptText` 缺省时保留库里已有文本，传空字符串则清空。每步题目/提示都按本期实际内容构建（2026-12-20 用户定）：`stepPrompts.retell` 2–3 条复述角度——复述步在做题前，只给角度和必须包含的要素类型，绝不给结论/答案；`apply` 结合本期框架与他的生活（便利店/求职/在日生活）出具体套用任务；`frameTasks` 与 expressions 等长，每条是该框架的具体造句任务；`frameQuestions` 与 expressions 等长，每条是能用该框架自然回答的日语问题（和便利店打工/求职/在日生活有关，简单完整です・ます），长度不等整体丢弃、页面回退用 frameTasks 文字当问题，管理员重写省略 frameQuestions（或整个 stepPrompts）时保留旧值；`shadow` 指定本期 1–2 句关键原句（短引），时间戳由服务端从私有逐字稿推导、页面可点播。缺省时页面回退通用提示，管理员重写不带 stepPrompts 时保留已有。

## 本地验证

```bash
npm run check   # node --check 所有 JS
npm test        # mock D1 的路由/鉴权测试
```

CI 验证：2026-12-18 首次自动部署验证。

第 2 遍分段复述（issue #2）：`retellCheckpoints` 写 2–4 个复述点 `[{t,jp,zh}]`，点放在意思单元边界（依据 `transcriptLines`），`t` 在 `[segmentStartSec+5, segmentEndSec-1]` 内（最后一点不晚于终点前 1 秒，否则与片段结束判定竞合、卡片可能不弹）、严格递增、相邻间隔 ≥15 秒，`jp` 只给角度（如「ここまでの移動を一文で言ってください」），不给结论、不剧透题目答案。不合法整体丢弃存 `[]`，页面回退到把片段均分 3 段的默认点；管理员重写不带该字段时保留旧值。第 1 步有开关「2回目：区切りで言う」（默认开），只在第 2 遍（第 1 遍已打卡、第 2 遍未打卡）到点自动暂停弹出小复述卡（录音 + 浏览器语音转写，不支持转写的浏览器只计时），「次へ」从停点继续、「スキップ」跳过；AB 循环中、Memo 打字中不暂停，已完成的点往回拖也不重复触发，Memo 保存后的自动恢复不越过未完成复述点。第 2 步整段录音完成后出现「原音で確かめる」，从片段起点播放一遍对照。migration `011-retell-checkpoints.sql` 须先手动执行到远程 D1 再合并推送（CI 不跑 migration）。

第 3 步声で答える（issue #4）：每个框架卡有「声で答える」——显示 `stepPrompts.frameQuestions` 里能用该框架回答的问题（与 expressions 等长才用，长度不等整体丢弃、回退 frameTasks 文字），录音复用第 2 遍小复述的 `startVoiceCapture`（只转写不存音频），转写可手动改后交 AI 批改（`kind=answer`，提示词注明口头转写同音汉字不算错、先判断是否回答问题与用上框架，输出 `usedFrame`，结果显示「フレームを使いました／使っていません」）；转写为空不发请求，打字回答常驻备用，不支持语音识别的浏览器自动切打字。migration `012-ai-answer-kind.sql` 须先手动执行到远程 D1 再合并推送（CI 不跑 migration）。

もう一段（issue #5）：每期可带 1–2 段同一视频的相邻加练片段 `extraSegments`（`[{startSec,endSec,label,retellCheckpoints?,focusCards?}]`，每段 60–150 秒、与主片段及彼此不重叠、边界相接可，不合法的段逐个丢弃、最多保留 2 段，字段白名单使逐字稿进不了公开详情；管理员重写省略时保留旧值、传 `[]` 清空）。主片段完成（deriveStatus=done）后才显示「もう一段」入口，没有加练段的旧期不显示；进入后简化流程：盲听 2 遍（第 2 遍分段复述，复用第 2 遍小复述卡）→ 跟读（复用 AB 跟读盒），不出题，顶部有「今日の区間に戻る」。切换片段只改播放器的 segStart/segEnd 与播放位置、不重建 iframe；AB 钳制、Memo 时间回退与钳制、片段结束判定都以当前片段为准，记词 `at_sec` 仍存原视频秒、从任何页面点播都回正确位置。加练进度 `extraProgress` 按邮箱隔离，完成加练不改变主片段完成判定和点数；连续天数规则不变（progress 有活动即算当天活动）。migration `013-extra-segments.sql` 须先手动执行到远程 D1 再合并推送（CI 不跑 migration）。

自由練習（issue #6）：「記録→これまでの回」里过去的每一期有「もう一度練習」，随时进入自由练习重练（盲听三遍+分段复述+跟读），不受第 3/7 天复习日限制，不出题、不显示逐字稿。自由练习页复用今日练习播放器与第 1 步组件（焦点卡/分段复述卡/跟读盒）；盲听勾选与小复述只记在页面本地，`scheduleSave` 在自由练习中直接 no-op，跟读录音只本地对比、不上传也不拉旧录音列表——该期原有 progress、点数、复习队列、连续天数都不变（连续天数只看 progress 活动日期）。顶部可选模式（聞く/言う/真似する）并显示已用时长，「終わって記録する」POST 记录一次并 toast 本周次数；记录卡显示「今週の自由練習 N回」。退出回「これまでの回」，今日页进入时重载、不受影响。migration `014-free-sessions.sql` 须先手动执行到远程 D1 再合并推送（CI 不跑 migration）。

计分拆分与最小完成（issue #7）：`GET /api/stats` 新增 `listenScores`（聞き取り＝第1遍自评50+结构题50）与 `outputScores`（アウトプット＝整段复述30+分段复述20+跟读15+句型口头回答15+AI批改20）两条序列，均按邮箱隔离；分段复述分＝非跳过的区切り数/区切り総数（无记录为缺项、全跳过为0），跟读分＝勾选文数/総数（无勾选为缺项），口头回答分只数 `kind=answer` 的 AI 错误、AI 批改分只数其余 kind（每错-20、同一错误不重复计；批改无错误不落库，读作缺项不扣分）。各分项缺失按剩余权重折算、全部缺失返回 null、夹 0–100。旧 `dayScores`（复述50+题目30+AI20）保留一个版本标注弃用，公式与行过滤不变。完成判定 `deriveStatus` v2 放宽为最小完成：盲听≥1＋声に出す関門（整段复述/分段复述任一/「今日はスキップ」），题目与跟读改为加分项；旧规则 done 的期新规则仍 done。纯函数在 `public/app.js` pure-logic 区与 `src/index.js` scoring-logic 区各一份且逐字相同，一致性测试对 ≥10 组输入比对两份实现。记录卡显示聞き取り/アウトプット两条曲线，完成文案显示两项分数。无 migration。

每日任务按表现调整（issue #8）：新增管理员接口 `GET /api/admin/learner-summary?days=7`（Bearer `ADMIN_TOKEN`，`days` 夹 1–30、缺省/非法为 7），返回站长（`OWNER_EMAIL`）最近 N 天（按 episode 日期、JST）每期的频道、片段秒数、第 1 遍自评、聞き取り/アウトプット分（issue #7 公式）、是否完成（deriveStatus 最小完成），漏词聚合（词/次数/最近日期，来自 `uncertain_words`），AI 错题按类型计数与最近 5 条（原句/改正句），以及两分均值 `listenScoreAvg`/`outputScoreAvg` 与 `completedCount`。不接受指定其他邮箱（`email` 参数忽略），响应不选逐字稿/复述转写/chunk 转写字段、永不带全文。`PROMPT.md` 第 12 条定调整规则：7 天聞き取り均值 ≥75 片段上限放宽到 150 秒或换语速快的频道，≤40 片段约 90 秒选语速慢的频道，≥2 次漏词或同类错题进至少一张焦点卡或一个句型问题，`whyText` 一句话写明依据。无 migration、无前端改动（不 bump `?v=`）。

静かモード（issue #25）：图书馆/咖啡厅不方便说话时，開始页或顶栏 chip（手机为进度条右侧「静か」）可切「書いて言う」。②合図改打一文（不限时、记 typingSec）、全体復述改书写（≥40 字完成、scoreRetellTyped 计分）、③改書き取る听写（答え合わせ前不显原句、逐字 diff、自评计数同手动勾选）、確かめる/復習以书写为主、もう一段/自由練習同样复用。完成条件与アウトプット权重不变，书写日在结果/记录标「書いて」、曲线空心点，并提供「声でもう一度」补练（进自由練習，不改原 progress）。模式存设备 localStorage `jld-output-mode`；打字/听写文本只在本人的 progress，`GET /api/stats` 的 `outputScores` 每行只加 `mode`（另带 answerErrors/aiErrors 计数），learner-summary 只加模式与计数。IME 变换中 Enter 不提交，输入聚焦时播放器快捷键不误触。migration `015-quiet-mode.sql` 须先手动执行远程 D1 再推代码。

草稿层＋②工作台（issue #27）：所有输入（②合図一文打字/语音转写、全体を書く、③書き取り、確かめる造句/声で答える、Memo）边打边自动存本机 localStorage `jld-draft-<日期>-<种类>-<序号>`（JSON `{text, at}`，旧 `jld-free-*` 草稿可读），界面常驻显示「下書き保存済み HH:MM」；復習造句沿用服务端草稿并补保存时刻显示。重听、切段、声/書く切换、刷新、切页面都不清草稿；删除只有明确的「消す」按钮并可撤销（Memo/合図行）。全体を書く从两层折叠中拿出、不到 40 字也存草稿；听写不点自评也存草稿。②改为合図工作台：全部合図从进入②就列出，当前行展开常驻输入框、其余行显示草稿可点开修改；「この部分をもう一度聞く」只从上一合図点重播、不收起不清输入，播到目标合図自动暂停（自动暂停可开关，暂停只高亮当前行、不弹窗不滚动不抢焦点）；进度条合図圆圈可点跳转；Enter 不提交、记录是明确按钮；②完成后再重听不重置记录（界面明示，書き直し只改该合図）；「次へ」不灰置、旁边写清还差什么。最小完成、计分公式、静かモード同分、逐字稿延迟注入与站长限定、iframe 不重建均不变。无 migration，前端 `?v=66`。
