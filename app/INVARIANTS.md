# 不变量清单（2026-12-30 随整站重做改写）

「钉住」＝有自动化测试，改坏会红；括号里是测试文件。「未钉」＝靠约定或外部配置，改动时人工确认。
旧版 27 条里仍然有效的都并到了这里；只跟旧界面有关的（`?v=` 版本号、`app.js` 标记区、Memo 自动恢复的细节、`jl-` 控件）随旧界面一起退役。

## 记录不会丢（day.test / sync.test / browser）
1. **按栏保存**：一天的记录拆成一栏一条（`day_fields`：栏名、内容、最后动它的时刻、设备）。栏名只认 `core/day.js` 的 `FIELD_RE`，三个部分和全体的文各是各的栏，互不混。单栏内容 ≤8000 字符，每人每期 ≤300 栏。
2. **先存本机，再送服务器**：打一个字就写进 localStorage，服务器确认后才删。断网、刷新、关页面都不丢；没存上服务器时绝不显示「保存しました」。
3. **两台设备**：按栏比时刻，后写的留下。对方没见过的版本又不一样＝冲突，旧的那句放进 `other`，画面上能选回来。设备时钟不准时按服务器时钟折算。
4. **正在写的栏不被替换**：别的设备或 AI 的返回到了，等离开那一栏才换；光标和输入法变换中的字不动。
5. **退出登录前写的**，登录后并进本人的记录，不覆盖更新的。
6. **旧接口仍可写**：开着旧页面的设备走 `PUT /api/progress/:date`，内容同样并进 `day_fields`，不会把新页面写的冲掉。
7. **以前的记录不改**：没有 `day_fields` 的旧期由 `fromProgress` 现算出来显示；改一栏只动那一栏。旧页面只留在本机的 ④ 草稿（`jld-free-*`），打开 ④ 时并进来。新表的结果用 `toProgress` 写回 `progress`、`uncertain_words`、`ai_corrections`，所以列表、统计、每日任务读的表和以前一样。

## 谁能看见什么（worker.test / day.test / browser S16）
8. **逐字稿只给站长邮箱**：未登录和朋友账号的响应里没有 `transcriptText`／`transcriptLines`；列表、日历、latest、复习、AI 批改的返回也永不带全文。别人的 AI 批改只用公开的短句。
9. **按邮箱隔离**：progress、day_fields、cards、active_days、uncertain_words、reviews、free_sessions、ai_corrections、录音全部按 `user_email` 分开。写接口在 Worker 层鉴权，未登录返回 JSON 401。
10. **AI 的 key 和 base_url 不下发前端**；`AI_MODELS` 是白名单；`/api/ai/*` 未登录 401，每人每分钟 20 次。
11. **自己写的文只还给自己**：公开详情、`/api/stats`、learner-summary 不带复述、打字、听写的全文。例外只有 learner-summary 的错题短句（一直如此）和 `misheard`（听错的词），只给 `ADMIN_TOKEN`。
12. **答案不提前出现**：原文、参考文、题目讲解在 ③ 打开之前不在 DOM 里；④ 听写的原句在按「答えを見る」之前不在 DOM 里；`focusCards`、提示语只给角度。

## 完成、点数、连续天数（core.test / worker.test / day.test）
13. **一份代码**：完成判定和点数只在 `public/js/core/`，浏览器和 Worker 用同一个文件，不再抄两份。
14. **完成**＝听过 1 遍＋（写或说出 1 个部分／全体 ≥40 字或录音 ≥15 秒／「今日はとばす」）。题目和 ④ 不是条件。以前算完成的期不会变回未完成；传来的 `status` 不作数。没写完的句子（以助词或「、」结尾）、只有罗马字的不算 1 个部分。
15. **聞き取り**＝自评 50＋题目 50，每处听错减 5。**アウトプット**＝全体 30、部分 20、跟读和听写 15、句型回答 15、直した所 20。缺的项按剩下的权重折算，全缺为 null。写和说同权重。
16. **复习、自由练习、もう一段、「声でもう一度」不动当天的完成和点数**；自由练习不算连续天数。
17. **连续天数看 `active_days`**（练习当天的日期，JST）。改旧的一期不会把以前的日子挪走。今天还没练不算断。
18. **昨日の続き**：每天最多 3 张；顺序是听错 → 记下的词 → 打错 → 文法；连续两次答对就毕业；同一天重送只算一次；可以整个跳过。复习只列真正练过的期（+3／+7 天）。

## 播放（core.test / browser S3・S4・L3・L4・プレーヤー）
19. **停在哪里，按下去时只决定一次**（`core/play.js` 的 `stopTarget`）：往后找最近的合图；听某一部分时只看那一部分的结尾，经过的合图不再停。
20. **YouTube 只有一个 iframe**，放在 `#yt`，不归 Preact 管，换页面、显示或隐藏视频都不重建；隐藏时不用 `display:none`。
21. **记 `？` 不停声音**；开始写字才停，「残す」后接着放。时刻往回减（写字 6 秒、按 `？` 2 秒），不早于片段起点。
22. **录音开始就停声音**，只在按住时录，在按钮外松开也会停；短于 0.5 秒不留。声音盖掉原来的句子时能「元に戻す」。不支持语音识别的浏览器只记时长，不清空已写的字。
23. **输入法**：变换中的 Enter、Esc、空格什么都不做；Enter 只换行。焦点在输入栏里时，快捷键（空格、←→、R）不生效。

## 每日任务的接口（worker.test）
24. 管理员写新一期是按日期 upsert，**不碰任何人的记录**；省略 `transcriptText`、`studyNotes`、`focusCards`、`stepPrompts`、`retellCheckpoints`、`extraSegments` 时保留旧值。
25. `focusCards` 恰好 3 张才用；`retellCheckpoints` 2–4 个、递增、间隔 ≥15 秒、在 `[起点+5, 终点-1]` 内，否则整体丢弃、页面均分 3 段；`frameQuestions` 与 `expressions` 等长才用；`extraSegments` 最多 2 段、60–150 秒、不重叠。跟读句的时刻由服务端从逐字稿推导，只给时刻。
26. `GET /api/admin/learner-summary` 只认 Bearer `ADMIN_TOKEN`，只返回 `OWNER_EMAIL` 的数据。只加项、不改已有的项（重做时加了 `misheard`）。
27. AI 批改（`/api/ai/day-check`）返回的内容不直接相信：听错的「正确词」必须真的在原文里，要改的那段必须真的在自己的文里，否则丢掉（`src/daycheck.js`）。说出来的文不报「打错」。读不懂的返回给 502，不清掉已有的批改。
28. 录音：复述每人每期 1 条（≤10MB），跟读每期 ≤5 条（≤30 秒、≤2MB），别人 404。

## 前端文件
29. `/js/*`、`/css/*` 是 `no-cache`（每次问一下有没有变，没变 304），**不再需要改版本号**。加了模块要跑 `npm run preload`，`npm run check` 会检查 `index.html` 的列表。
30. 颜色、字、间距只在 `public/css/app.css`；`public/ui.html` 是控件样张（noindex）。

## 未钉住（外部配置／约定）
- Cloudflare Access 只保护 `/api/login`。若有人把范围扩到 `/api/*`，保存会被拦（2026-12-18 事故）。
- `OWNER_EMAIL`、`SESSION_SECRET`、`ADMIN_TOKEN`、`AI_*` 是 Worker 的 secret 或变量。
- 限流是单 isolate 的内存计数，只挡突发。
- D1 migration 不进 CI。**016 要先在远程 D1 执行，再部署**，否则保存会报错。
- 逐字稿与片段起止同步、焦点卡不剧透：每日任务自查。
- `POST /api/login` 的密码登录前端没有入口，是 Access 故障时的备用，别删。
- PNG 图标以 base64 内嵌在 `src/assets.generated.js`（`npm run assets` 生成）。
- 真机没有测：手机输入法、键盘弹出时的位置、iOS 按住录音、真的 YouTube 和 AI 服务。
