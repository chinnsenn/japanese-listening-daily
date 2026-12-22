# 隐含不变量清单（2026-12-20 整理）

「钉住」= 有自动化测试，改坏会红。「未钉」= 靠约定/外部配置，改动时人工确认。

## 已被测试钉住（test/worker.test.mjs）
1. 逐字稿只给站长邮箱：未登录/朋友账号响应里没有 transcriptText 字段；列表/日历/latest/复习接口永不带逐字稿全文（复习只给原句时间戳）。
2. 记录按邮箱隔离：progress、uncertain_words、reviews、录音都按 user_email 分开，别人看不见、删不掉。
3. 管理员 upsert 不覆盖 progress；重写时省略 transcriptText/studyNotes/focusCards/stepPrompts/retellCheckpoints/extraSegments 则保留旧值。
4. 写接口鉴权在 Worker 层：未登录 PUT /api/progress 返回 JSON 401（不是重定向），带 session cookie 能存。wrangler.toml 里 /api/* 必须 run_worker_first。
5. AI key/base_url 不下发前端：/api/ai/models 响应不含 key 和上游域名；public/ 源码里没有 AI_API_KEY 字样；未登录 AI 接口 401；AI_MODELS 是白名单。
6. blindDone 夹在 0–3（盲听三遍），score 夹在 0–100，answers/shadowing 长度有上限。
7. AB 循环 A<B：B 必须比 A 晚 0.3 秒以上否则拒绝；A 移到 B 之后时 B 自动解除（纯逻辑 pickFocusCards/abSetA/abSetB/ctxShouldOpen 在 app.js 标记区，测试抽出验证）。
8. focusCards 恰好 3 张完整卡才用，否则回退通用卡。
9. 右键菜单只在内容区选中文本时出：触屏长按、输入框内、内容区外、无选区都放行原生菜单。
10. 复习 +3/+7 天到期、逾期保留、两轮分开记、未到期不能提前完成。
11. 录音每人每期只留最新一条，类型/大小受限，别人取不到。
12. 前端资源带 ?v= 版本号且 _headers 给 immutable 缓存（发版必须 bump v，见 README）。
13. /api/episodes/latest 返回今天或最近一期，首屏一发请求。
14. YouTube iframe 只在 index.html 播放条内常驻一处，app.js 模板不重建 #player；默认隐藏用裁切（200×113、opacity 0 + clip-path），不用 display:none/visibility:hidden；「動画を表示」只切 class，不碰播放器对象。

15. /api/stats 按邮箱隔离（连续天数/自评/录音只出本人，未登录 401）；连续天数按 progress 的 JST 活动日期算，当天未练不算断、漏一整天才归零，历史最长保留；firstListenPct 夹在 0–100，旧记录为 null。

16. 声に出す関門（issue #7 改写）：関門＝全体の復述（retell_done）・区切り復述を1つ（chunkRetells に skipped でない記録）・「今日はスキップ」（retell_skipped）のどれか。progress status=done は関門が必須で、関門なしの done は服务端降级 in_progress（最小完成は盲听≥1＋関門、题目・跟读是加分项不是完成条件，见第20条）；retellScore 夹 0–100；复述转写只在本人的 progress 里返回，公开详情与 /api/stats 永不带转写（chunkRetells 转写同此，stats 只出分数）；stats 的复述分数/跳过次数按邮箱隔离。评分纯函数 scoreRetell（覆盖/时长/字数/降级自评/夹取）在 app.js 标记区，测试抽出验证。

17. stepPrompts（每步内容化提示）管理员重写不带时保留已有；frameQuestions（声で答える问题）与 expressions 等长且 jp 非空才保存，长度不等整体丢弃（前端回退 frameTasks 文字当问题，纯函数 pickFrameQuestion 在标记区），重写带 stepPrompts 但省略 frameQuestions 时保留旧值（仍按新 expressions 长度校验）；shadow 跟读句时间戳由服务端从私有逐字稿推导，只出时间戳不出逐字稿；复述角度不剧透是内容约定（见未钉住）。
18. AI 批改（/api/ai/check）登录才可用，提示词服务端拼装（框架/任务/原句、只输出 JSON、不混中文 IT 词、复述与口头回答转写同音汉字不算错）；kind 含 answer（第 3 步声で答える，issue #4：先判断是否回答问题/用上框架，输出 usedFrame 布尔、缺省 false，前端显示「フレームを使いました／使っていません」；不支持语音识别自动切打字，纯函数 frameAnswerMode/frameUsedLabel 在标记区）；错误存 ai_corrections 按邮箱隔离，公开接口不带，同一句重查替换旧错误；未知 kind 拒绝、未知 error_type 归 other，上游返事解析不了 502 且不落库（旧错误保留）。前端 buildCheckRequest 空句不发（纯逻辑标记区）。migration 012（ai_corrections 重建表加 answer）须先跑远程 D1 再推代码。

19. 边听边记：uncertain_words.at_sec 存记词位置（原视频秒，旧行 null）：冻结时刻自动回退 6 秒抵反应+打字延迟，钳制不早于片段起点，点播从回退点播约 8 秒；同人同期同词 POST 合并到已有条目（补 at_sec/context，不重复）；PATCH 编辑只动自己的条目，改词清讲解回待讲解，改成已有词 409；第 5 步/言葉页/复习页与 missedWordsText 合并去重（纯函数 captureAtSec/dedupeMissedWords 在标记区）；记词自动暂停：开始打字暂停、保存/Esc 后仅暂停前在播才恢复、保存失败保持暂停、手动播放取消恢复预约（纯函数 memoPauseTransition 在标记区；Memo 入口只有一个（issue #23）：桌面停靠在左栏播放器下方卡片（无拖动/位置记忆），平板/手机从迷你播放器「✎ メモ」开底部抽屉（遮罩/Esc/閉じる关闭，开闭存 localStorage，纯函数 memoDefaultCollapsed 在标记区），z40 低于 AI 面板与右键菜单；暂停时播放器说明行显示「メモを書いている間、止まっています。Enterで続きます。」）。migration 010 须先跑远程 D1 再推代码。

20. 構造改動（2026-12-21，issue #10 UI/UX 重設計；计分与完成条件仍 issue #7）：顶层导航只有今日／練習／記録（顶栏与手机 Tab 同步，练习中手机隐藏 Tab、開始/結果显示）；「練習」集中今日到期复习、もう一段、旧期自由练习（每期「聞いて言う」「真似する」两模式，不写今日进度，见第 23/25 条）；「記録」含聞き取り/アウトプット两条曲线与カレンダー／これまでの回／聞き取れなかった言葉子页签，底部与 AI 面板内可重看「使い方」。今日四段：①聞く（播完自评）→②聞いて言う（复述点自动暂停+WebAudio 提示音可关+按住说话，整段复述折叠保留）→③真似する（`pickShadowTargets` 自动选 ≤2 句：优先②短录音/跳过点附近、其次 Memo 时间点附近；文字默认折叠、原音/自分波形）→確かめる（结构题+句型造句/口头回答同屏）→結果（两分数卡+最近 5 期两曲线+もう一段为主要下一步+旧期重练）。①②做完即今日完成（第 19 条），③/確かめる加分项；无底部步进条，下一步在各状态卡内；四段进度条可回前段、不能跳未做段（`roundState`/`canEnter` 纯函数由旧 progress 映射，≥10 组含旧数据测试钉住；旧期已完成段显示完成）。逐字稿与「詳しい解説」只在進入結果时才注入 DOM，確かめる前任何位置（含 DOM）无逐字稿文本；造句产出只在確かめる。布局三断点（issue #23）：≥1100px 练习中两栏（左 360px 播放器卡+停靠 Memo / 右主内容，间距 40px，最大宽 1320px，练习中没有侧栏；①合図卡三列、②言ったこと、③跟读句都在主栏），開始/結果两栏（主栏+340px 侧栏，侧栏无 max-height/overflow、文字换行无横向滚动）；720–1099px 播放器顶部横条吸顶+单栏、Memo 底部抽屉、開始/結果侧栏排主栏下方；<720px 单栏拇指区大键+底部迷你播放条（「✎ メモ」开底部抽屉、安全区）。顶部进度条 5 段带文字（①聞く②聞いて言う③真似する加点✓確かめる加点◎結果），不能进入段 aria-disabled+toast 说明原因（纯函数 roundEnterBlock），手机只显编号、当前段显名字。合図标记为轨道刻度+轨道下方编号，只在②/もう一段第2遍/自由练习聞いて言う显示（纯函数 checkpointMarkersVisible），①③確かめる不显示。按住说话：指针按下/松开，桌面②长按空格（短按=続きを聞く）、③长按 R；录音键 `aria-label`/`aria-pressed`，暂停卡焦点到标题、`aria-live` 读「止まりました」。Onboarding 4 枚。颜色/控件只用第 26 条 token 与 `jl-`。完成自动判定 deriveStatus v2＝最小完成（盲听≥1＋声に出す関門，关门含分段复述，见第16条），题目与跟读为加分项，旧 done+关门保留，手动 status 忽略，旧规则下 done 的期在新规则下仍 done（单调放宽，测试以旧规则对照全输入网格钉住）。计分拆两条：聞き取り computeListenScore＝第1遍自评50＋结构题50，アウトプット computeOutputScore＝整段复述30＋分段复述20（済んだ区切り/総数，跳过不计分、无记录为缺项）＋跟读15（チェックした文/総数，无勾选为缺项）＋句型口头回答15（kind=answer 的 AI 错误每件-20）＋AI 批改20（answer 以外 kind 的错误每件-20，同一错误不重复计；AI 批改无错误不落库，读作缺项不扣分）；各分项缺失按剩余权重折算，全部缺失 null，夹 0–100。stats 的 listenScores/outputScores 按邮箱隔离（第15条），旧 dayScores（复述50+题目30+AI20）保留标注弃用、公式与行过滤不变。deriveStatus 与计分纯函数在 app.js pure-logic 标记区与 src/index.js scoring-logic 标记区各一份且一字一句相同，一致性测试对 ≥10 组输入跑两份实现结果必须相同。无 migration（字段均已有）。对应测试：structure（nav practice、无 bottombar、逐字稿延迟注入）、pure roundState/canEnter、pure pickShadowTargets、static issue #10 UI wiring。

21. 2回目の区切り復述（issue #2）：retellCheckpoints は2–4点・t が [segmentStartSec+5, segmentEndSec-1] 内（最後の点は終点の1秒前まで。終点ちょうどは終了判定と競合してカードが開かないことがある）・厳密増加・間隔15秒以上・jp 非空のときだけ保存し、不合法は全体破棄で []（前端は defaultCheckpoints で3等分に回退）；管理者重写で省略したら旧値を保持。chunkRetells は最大4条・転写400字まで・本人の progress だけに返し、公開详情/他人/stats に出さない。純関数 defaultCheckpoints/nextCheckpoint（AB中・メモ入力中は止まらない、済んだ点は戻っても再発火しない）は标记区でテスト抽出検証。声に出す関門は issue #7 以降、小復述1つでも過関する（第16条）。Memo 保存後の自動再開は未完了の区切り点を飛び越えない（点に届いていたらカードを開く）。カードを開いたtickでは区間繰り返し等の自動seekを走らせない。スキップした点は skipped 印付きで chunkRetells に保存し、刷新後に再発火しない。メモ入力中の判定は入力状態（再開予約・フォーカス）で見て、未保存の残り文字だけでは止めない。migration 011 须先跑远程 D1 再合并推送。

22. 3回目のシャドーイング（issue #3）：跟读录音 key `邮箱/日期/shadow-<A整数秒>`、每人每期最多5条（第6条替换最旧、永不替换刚存的）、单条≤30秒且≤2MB且A–B≤30秒、类型同复述录音；列表/回放/删除按邮箱隔离（他人404、未登录401）；复述录音 key `邮箱/日期` 与接口不变（第11条）。纯函数 shadowRangeState（AB未设禁用、>30秒提示缩短）/shadowAutoChecks（A点在关键句t±1秒内命中）/mergeShadowChecks（自动勾选与手动勾选对 deriveStatus 一致、手动画不被清）在标记区测试抽出验证。原音→自分はA–Bを1回だけ再生してB点で止め（AB繰り返し解除）、次に自分の録音を再生する。切替tickは suppressAuto で自動seek（区間繰り返し含む）を走らせない。録音の上報时长は上限（30秒）までに丸め、録り切っても保存できる。播放器 iframe 不重建（第14条）、AB A<B（第7条）不変。

23. もう一段（issue #5）：extraSegments 最大2段・每段60–150秒・与主片段及彼此不重叠（边界相接可），不合法的段逐个丢弃，字段白名单（逐字稿进不了公开详情，出口再校验一遍）；重写省略保留、传 [] 清空。extraProgress 按邮箱隔离（blindDone 夹0–2、chunkRetells 转写只在本人的 progress），完成加练不改变主片段 deriveStatus 和点数（聞き取り/アウトプット/旧 dayScores）；连续天数规则不变——progress 有活动（含只有 extraProgress）即算当天活动。前端「当前片段」切换只改 segStart/segEnd 与播放位置、不重建 iframe（第14条），AB 钳制/captureAtSec/pbAutoAction 以当前片段为准（纯函数 segmentBounds/extraEntryVisible 在标记区测试抽出验证），uncertain_words.at_sec 仍存原视频秒、点播回正确位置；入口只在主片段 done 且有加练段时显示，加练页顶部有「今日の区間に戻る」，简化流程盲听2遍→分段复述→跟读、不出题。migration 013 须先跑远程 D1 再合并推送。

24. 自由練習（issue #6）：过去期随时可重练（盲听/分段复述/跟读），记录单独存 free_sessions 按邮箱隔离（未登录 POST/GET 401、非法 mode 400、期不存在 404、durationSec 夹0–3600、GET from/to 按记录日 JST 日期过滤）。一次自由练习前后 progress 行逐字段相同、点数（listenScores/outputScores/旧 dayScores）不变、复习 +3/+7 队列不变（第10条）；自由练习不计连续天数——连续天数只看 progress 活动日期，stats 的 streak 查询不读 free_sessions（第15条），只有自由练习时 streak 为 0。stats 附 freeWeekly（最近4个7天桶、以 today 为终点、created_at 转 +9h 的 JST 日期，旧→新）与 freeThisWeek。前端 freeMode 中 scheduleSave 直接 no-op、collectProgress 不动 progress、applyShadowAutoChecks 不动、跟读录音只本地对比不 PUT R2 也不拉列表、盲听勾选与小复述只记本地（freeBlind/freeChunkList）；历史列表只有过去期（date<today）显示「もう一度練習」，自由页不出题不显逐字稿，退出回これまでの回、今日页重载不受影响。纯函数 freeModeLabel/freeEntryVisible/freeWeeklyCounts 在标记区测试抽出验证（与服务端桶口径一致）。migration 014 须先跑远程 D1 再合并推送。

25. 每日任务按表现调整（issue #8）：`GET /api/admin/learner-summary?days=7` 只有 Bearer ADMIN_TOKEN 能读（无/错 token、只登录站长账号都 401，第5条密钥不下发）；只返回 OWNER_EMAIL 最近 N 天（episode 日期、JST，days 夹1–30、缺省/非法7）的数据，`email` 等参数不能指定其他用户，他人 progress/漏词/AI 错题永不进响应（第2条隔离）。每期给日期/频道/片段秒数/第1遍自评/聞き取り分/アウトプット分（第20条公式）/是否完成（deriveStatus 最小完成），漏词按词聚合次数与最近日期，AI 错题按类型计数+最近5条原句/改正句，附两分均值与完成期数。查询不选 transcript_text/retell_transcript 字段，chunk_retells_json 只用于判定完成、转写永不出现在响应里（第1条逐字稿只给站长、第16条转写不进 stats 的同口径）；响应无 transcriptText/retellTranscript/chunkRetells 键。PROMPT.md 第12条的调整规则（均值≥75 放宽到150秒/快频道、≤40 约90秒/慢频道、≥2次漏词或同类错题进焦点卡或句型问题、whyText 写依据）是内容约定、代码无法验证（见未钉住）。无 migration、无前端改动。

## 未钉住（外部配置/约定）
- Cloudflare Access 只保护 /api/login。Access 配置在 Cloudflare 面板，不在仓库里；若有人把保护范围扩到 /api/*，保存会再次被拦截（2026-12-18 事故）。测试只能钉 Worker 层行为，钉不住面板配置。
- OWNER_EMAIL / SESSION_SECRET / ADMIN_TOKEN / AI_* 是 Worker secret，不在仓库；OWNER_EMAIL 写在 wrangler.toml vars 里保 CI 部署不丢。
- 限流是单 isolate 内存计数，冷启动清零，只挡突发（代码注释已说明）。
- 逐字稿与片段起止同步、焦点卡与复述角度不剧透、每步题目/提示基于真实文本（stepPrompts）：内容约定，靠每日任务自查，代码无法验证。
- PNG 图标内嵌 base64 是因为 GitHub 快照推送纯 UTF-8；若以后改用 git 直推，可删内嵌改走 Static Assets。
- APP_PASSWORD 密码登录（POST /api/login）前端无入口，是 Access 故障时的备用通道，保留勿删。
26. 设计 token 与基础控件（issue #11）：颜色只来自 `public/tokens.css`（浅/深两套主题定义全部颜色 token，`data-theme` 切换不变）；`styles.css` 与 `components.css` 不写裸十六进制/`rgb(`（白名单只有 `#fff` 开关/轨道滑块），旧变量别名（--bg2/--card/--muted/--blue/--btn/--bad/--nav/--dock/--shadow/--r-*）已删。`index.html` 按 tokens→components→styles 顺序带同一 `?v=` 加载，`_headers` 三者 immutable（第12条）；控件页 `public/ui.html` 静态列全部 16 个 jl- 控件变体/状态、noindex、不进导航。对比度修正：--good 浅色 #007a29、输入框/开关/未选控件边框 --line-strong、无 #8e8e93 文字。播放条只换 jl- 类名样式，`#player` 与播放逻辑不动（第14条），Memo 自动暂停不变（第19条）。静态测试钉住 token 完整性、加载顺序、裸颜色与控件清单。
