-- Episode 1 seed. Safe to run after schema.sql.
INSERT INTO episodes (
  date, issue_no, channel, title, youtube_url, video_id,
  segment_start_sec, segment_end_sec, segment_label,
  transcript_url, transcript_locator, questions_json, expressions_json,
  retell_text, apply_text, why_text, updated_at
) VALUES (
  '2026-12-17', 1, 'Learn Japanese with Noriko',
  'Season 3-37『イギリスでの仕事の経験について』',
  'https://www.youtube.com/watch?v=K8EmFTqXdvg', 'K8EmFTqXdvg',
  295, 410, '約5:00–6:50（从4:55开始）',
  'https://www.japanesewithnoriko.com/season-3-transcription/season-3-37-jobhunting-uk',
  '从想在英国公司上班附近，到终于拿到办公室工作附近。在官方文本页里搜索这两处附近的句子定位。',
  '[{"question": "Norikoさんは、イギリスで最初にどんな仕事をしましたか。", "options": ["オフィスの仕事", "カフェのウェイトレスの仕事", "日本語教師の仕事"], "answer": 1, "explanation": "她最初在咖啡店做服务员，不是办公室工作，也不是日语教师。"}, {"question": "なぜその仕事が好きではありませんでしたか。", "options": ["カフェに行くことが嫌いだったからです", "給料が安くて、自分に向いている仕事だとは思わなかったからです", "一緒に働く人と仲が悪かったからです"], "answer": 1, "explanation": "原因是工资低，而且她觉得这份工作不适合自己。她喜欢去咖啡店，只是不喜欢在那里工作。"}, {"question": "なぜその仕事を続けましたか。", "options": ["経験のためで、履歴書にも書くことができたからです", "英語の会話を練習したかったからです", "たくさんの人と知り合いたかったからです"], "answer": 0, "explanation": "她把这份工作当作积累经验、写进简历的准备，所以坚持了下来。"}, {"question": "なぜボランティアの仕事もしましたか。", "options": ["給料がもらえたからです", "履歴書に書くことができて、推薦もしてもらえたからです", "すぐに正社員になれたからです"], "answer": 1, "explanation": "志愿者工作没有工资，但能写进简历，还能得到推荐。"}]',
  '[{"text": "会社員の経験がない", "reading": "かいしゃいんの けいけんが ない", "meaning": "没有当公司职员的经验。"}, {"text": "私に向いている仕事", "reading": "わたしに むいている しごと", "meaning": "适合我的工作。「向いている」表示适合、合得来。"}, {"text": "あくまでも経験のため", "reading": "あくまでも けいけんの ため", "meaning": "纯粹是为了积累经验。「あくまでも」强调只到这个程度为止。"}, {"text": "履歴書に書くことができる", "reading": "りれきしょに かくことが できる", "meaning": "可以写进简历里。"}, {"text": "積極的にする", "reading": "せっきょくてきに する", "meaning": "主动积极地去做。"}, {"text": "ようやく仕事をもらえた", "reading": "ようやく しごとを もらえた", "meaning": "终于拿到了工作。「ようやく」表示等了很久之后终于。"}]',
  'Norikoさんは、イギリスで会社員の経験がなかったので、最初はカフェで働きました。給料は安くて、自分に向いている仕事だとは思いませんでしたが、経験と履歴書のために続けました。その後、ボランティアもして、約1年後にようやくオフィスの仕事をもらいました。',
  '今はコンビニでアルバイトをしています。これはあくまでも生活のためです。将来は、Androidエンジニアとして正社員で働きたいです。',
  '讲在英国没经验、语言不够时，怎么从咖啡店打工和志愿者做起，攒简历找正式工作。和现在在日本找工作的处境很像。',
  datetime('now')
)
ON CONFLICT(date) DO UPDATE SET
  issue_no=excluded.issue_no, channel=excluded.channel, title=excluded.title,
  youtube_url=excluded.youtube_url, video_id=excluded.video_id,
  segment_start_sec=excluded.segment_start_sec, segment_end_sec=excluded.segment_end_sec,
  segment_label=excluded.segment_label, transcript_url=excluded.transcript_url,
  transcript_locator=excluded.transcript_locator, questions_json=excluded.questions_json,
  expressions_json=excluded.expressions_json, retell_text=excluded.retell_text,
  apply_text=excluded.apply_text, why_text=excluded.why_text, updated_at=datetime('now');

INSERT INTO progress (episode_id, user_email, status, notes, updated_at)
SELECT id, 'iamchinnsenn@gmail.com', 'in_progress', '逐句听写 4:52–6:50 用了一个多小时，有些词没听懂，听写待核对。', datetime('now')
FROM episodes WHERE date='2026-12-17'
ON CONFLICT(episode_id, user_email) DO NOTHING;
