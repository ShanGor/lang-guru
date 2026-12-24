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

INSERT INTO content VALUES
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
