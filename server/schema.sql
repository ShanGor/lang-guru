CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE NOT NULL,
  password_hash text NOT NULL, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS devices (
  user_id uuid REFERENCES users, id text, platform text NOT NULL,
  last_seen_at timestamptz DEFAULT now(), PRIMARY KEY(user_id,id)
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, device_id text,
  expires_at timestamptz DEFAULT now()+interval '30 days',
  FOREIGN KEY(user_id,device_id) REFERENCES devices
);
CREATE TABLE IF NOT EXISTS settings (
  user_id uuid PRIMARY KEY REFERENCES users, value jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS content (
  text text PRIMARY KEY, kind text NOT NULL, ipa text, meaning text, example text, difficulty int
);
CREATE TABLE IF NOT EXISTS attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid REFERENCES users,
  target text NOT NULL, score jsonb NOT NULL, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES users,
  mode text, started_at timestamptz DEFAULT now(), ended_at timestamptz
);
CREATE TABLE IF NOT EXISTS messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid REFERENCES users,
  session_id uuid REFERENCES sessions, input text, reply text, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS corrections (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid REFERENCES users,
  error jsonb, mastered boolean DEFAULT false, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS reviews (
  id serial PRIMARY KEY, user_id uuid REFERENCES users, text text NOT NULL,
  due date DEFAULT current_date, mastered boolean DEFAULT false, UNIQUE(user_id,text)
);
CREATE TABLE IF NOT EXISTS usage_log (
  user_id uuid REFERENCES users, session_id uuid REFERENCES sessions, tokens int, purpose text,
  created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attempts_user_date ON attempts(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS messages_user_date ON messages(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS usage_user_date ON usage_log(user_id,created_at DESC);
CREATE OR REPLACE VIEW phoneme_stats AS
SELECT user_id, phone->>'ipa' AS phoneme, count(*)::int AS count, avg((phone->>'score')::int) AS avg_score
FROM attempts, jsonb_array_elements(score->'words') word, jsonb_array_elements(word->'phonemes') phone
WHERE (phone->>'low')::boolean AND created_at >= now()-interval '30 days'
GROUP BY user_id,phone->>'ipa';

INSERT INTO content(text,kind,ipa,meaning,example,difficulty) VALUES
('think','word','θɪŋk','思考','I think it will rain.',1),
('weather','word','ˈweðər','天气','The weather is lovely today.',1),
('coffee','word','ˈkɔːfi','咖啡','I would like a coffee.',1),
('friend','word','frend','朋友','My friend lives nearby.',1),
('travel','word','ˈtrævəl','旅行','I love to travel by train.',1),
('water','word','ˈwɔːtər','水','Can I have some water?',1),
('morning','word','ˈmɔːrnɪŋ','早晨','I walk every morning.',1),
('laugh','word','læf','笑','You make me laugh.',1),
('quiet','word','ˈkwaɪət','安静的','It is quiet here.',1),
('light','word','laɪt','光','Turn on the light.',1),
('breathe','word','briːð','呼吸','Take a moment to breathe.',2),
('schedule','word','ˈskedʒuːl','日程','Check your schedule.',2),
('curious','word','ˈkjʊriəs','好奇的','I am curious about your trip.',2),
('comfortable','word','ˈkʌmftəbəl','舒服的','This chair is comfortable.',2),
('develop','word','dɪˈveləp','发展','I want to develop my skills.',2),
('thoughtful','word','ˈθɔːtfəl','体贴的','That was very thoughtful.',2),
('arrange','word','əˈreɪndʒ','安排','Let us arrange a meeting.',2),
('improve','word','ɪmˈpruːv','提高','Practice helps me improve.',2),
('decide','word','dɪˈsaɪd','决定','We can decide tomorrow.',2),
('usually','word','ˈjuːʒuəli','通常','I usually walk to work.',2),
('perspective','word','pərˈspektɪv','观点','I appreciate your perspective.',3),
('enthusiasm','word','ɪnˈθuːziæzəm','热情','She spoke with enthusiasm.',3),
('I think this is great.','sentence',null,'我觉得这很棒。',null,1),
('Could I have a cup of coffee?','sentence',null,'可以给我一杯咖啡吗？',null,1),
('What do you do in the morning?','sentence',null,'你早上做什么？',null,1),
('I would love to travel with you.','sentence',null,'我很想和你一起旅行。',null,1),
('Could we arrange a meeting for tomorrow?','sentence',null,'我们可以安排明天开会吗？',null,2),
('I usually take the train to work.','sentence',null,'我通常坐火车上班。',null,2),
('What would you recommend for a first visit?','sentence',null,'第一次来这里你有什么推荐？',null,2),
('I appreciate your enthusiasm for this project.','sentence',null,'我很欣赏你对这个项目的热情。',null,3)
ON CONFLICT DO NOTHING;

ALTER TABLE content ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'en';
ALTER TABLE content ADD COLUMN IF NOT EXISTS pinyin text;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'en';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'en';
ALTER TABLE corrections ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'en';
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'en';

INSERT INTO content(text,kind,pinyin,meaning,example,difficulty,language) VALUES
('你好','word','nǐ hǎo','Hello','你好，我叫小明。',1,'zh'),
('谢谢','word','xiè xie','Thank you','谢谢你的帮助。',1,'zh'),
('朋友','word','péng you','Friend','他是我的朋友。',1,'zh'),
('水','word','shuǐ','Water','我想喝水。',1,'zh'),
('咖啡','word','kā fēi','Coffee','我喜欢喝咖啡。',1,'zh'),
('今天','word','jīn tiān','Today','今天很暖和。',1,'zh'),
('学校','word','xué xiào','School','我每天去学校。',1,'zh'),
('喜欢','word','xǐ huan','To like','你喜欢什么？',1,'zh'),
('早上','word','zǎo shang','Morning','早上好！',1,'zh'),
('再见','word','zài jiàn','Goodbye','明天见，再见！',1,'zh'),
('旅行','word','lǚ xíng','To travel','我想去北京旅行。',2,'zh'),
('安排','word','ān pái','To arrange','我来安排时间。',2,'zh'),
('习惯','word','xí guàn','Habit','早起是我的习惯。',2,'zh'),
('推荐','word','tuī jiàn','To recommend','你推荐哪道菜？',2,'zh'),
('方便','word','fāng biàn','Convenient','这里交通很方便。',2,'zh'),
('决定','word','jué dìng','To decide','我决定坐火车。',2,'zh'),
('附近','word','fù jìn','Nearby','附近有一家书店。',2,'zh'),
('经验','word','jīng yàn','Experience','她有很多经验。',2,'zh'),
('练习','word','liàn xí','To practice','我每天练习说中文。',2,'zh'),
('了解','word','liǎo jiě','To understand','我想了解你的想法。',2,'zh'),
('观点','word','guān diǎn','Viewpoint','我同意你的观点。',3,'zh'),
('耐心','word','nài xīn','Patience','学语言需要耐心。',3,'zh'),
('沟通','word','gōu tōng','To communicate','我们需要多沟通。',3,'zh'),
('挑战','word','tiǎo zhàn','Challenge','这对我来说是个挑战。',3,'zh'),
('适应','word','shì yìng','To adapt','我正在适应新的环境。',3,'zh'),
('效率','word','xiào lǜ','Efficiency','我们可以提高工作效率。',3,'zh'),
('坚持','word','jiān chí','To persist','她坚持每天跑步。',3,'zh'),
('灵活','word','líng huó','Flexible','时间安排很灵活。',3,'zh'),
('重视','word','zhòng shì','To value','我很重视这次机会。',3,'zh'),
('期待','word','qī dài','To look forward to','我期待和你见面。',3,'zh'),
('你叫什么名字？','sentence','nǐ jiào shén me míng zi?','What is your name?',null,1,'zh'),
('我想喝一杯水。','sentence','wǒ xiǎng hē yì bēi shuǐ.','I would like a glass of water.',null,1,'zh'),
('今天的天气很好。','sentence','jīn tiān de tiān qì hěn hǎo.','The weather is lovely today.',null,1,'zh'),
('请问，地铁站在哪里？','sentence','qǐng wèn, dì tiě zhàn zài nǎ lǐ?','Excuse me, where is the subway station?',null,2,'zh'),
('你明天有空吗？','sentence','nǐ míng tiān yǒu kòng ma?','Are you free tomorrow?',null,2,'zh'),
('我通常坐公交车上班。','sentence','wǒ tōng cháng zuò gōng jiāo chē shàng bān.','I usually take the bus to work.',null,2,'zh'),
('我想听听你的建议。','sentence','wǒ xiǎng tīng ting nǐ de jiàn yì.','I would like to hear your advice.',null,3,'zh'),
('虽然很忙，但我每天都坚持练习。','sentence','suī rán hěn máng, dàn wǒ měi tiān dōu jiān chí liàn xí.','Although I am busy, I practice every day.',null,3,'zh'),
('我们可以换个角度看这个问题。','sentence','wǒ men kě yǐ huàn ge jiǎo dù kàn zhè ge wèn tí.','We can look at this issue from another angle.',null,3,'zh')
ON CONFLICT DO NOTHING;
