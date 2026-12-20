# 日语精听练习

每天一期 N3～N2 精听练习的档案仓库。素材、出题、关键表达和练习记录都放在这里，按日期归档。

## 怎么运作

- 每天早上 6:00（Asia/Tokyo）自动准备新一期：从 YouTube 上的日语 Podcast 频道里选 90 秒到 3 分钟的片段，轮换频道，不重复已用素材。
- 每期结构固定：盲听三遍分工（第 1 遍抓大意结构、第 2 遍按焦点卡听信号、第 3 遍暂停/AB 查漏）→ 复述与套用（录音，框架速览默认折叠）→ 句型框架 → 4 道结构题（检验，讲解中文）→ 短跟读与沉淀（记最多 3 个没听懂的词）→ 精读提取（折叠）。
- 练习页面有两个版本：
  - 同步版「日语精听记录」（Muse Space，slug `ri-yu-jing-ting-ji-lu`）：作答、跟读进度和没听懂的词跨设备保存。
  - 分享版「日语精听练习」：https://muse.ai/s/ri-yu-jing-ting-lian-xi-xgq6rl4te9i0/oh8tKqQpWxCZAJ9ibn6TEuOv6re49vLv0Mtr-GmsoEk （公开链接，每天更新成新一期，不保存数据）

## 目录

- `episodes/` — 每期一个文件，`YYYY-MM-DD-<slug>.md`，含素材链接、片段、题目、表达、复述和练习记录。
- `records/progress.md` — 练习进度日志。
- `records/missed-words.md` — 没听懂的词汇总，复习用。
- `data/episodes.json` — 机器可读的期数索引（去重和自动任务用）。
- `templates/episode.md` — 新一期的文件模板。
- `PROMPT.md` — 每日自动任务的完整提示词。

## 规则

- 素材只用 YouTube 链接并内嵌播放（限定精听片段），不限频道，任何日语 Podcast 都可以。
- 出题题干和选项用日语，讲解用中文。
- 不复制视频全文文本，只留短表达。
- 日语例句用简单完整的句子，不混中文词汇。
