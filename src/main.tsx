import { Devvit, useState, useAsync, SettingScope } from '@devvit/public-api';

// ─────────────────────────────────────────────────────────────────────────────
// CONFIGURATION — change these to tune Spark for your subreddit
// ─────────────────────────────────────────────────────────────────────────────
const CFG = {
  MAX_ACCOUNT_DAYS: 365,    // only track accounts younger than this
  MAX_KARMA: 100000,          // only track accounts with less karma than this
  SURFACE_AFTER_HOURS: 0,  // surface post if no reply after this many hours
  MIN_SIGNAL_SCORE: 0,     // minimum score to surface (0–16 scale)
  DAILY_SURFACE_CAP: 100,   // max newcomers surfaced per day (prevents noise)
  TRACK_TTL_DAYS: 7,       // how long to keep tracking a post
  SCHEDULER_HOURS: 0.016,      // how often the background check runs
};

// ─────────────────────────────────────────────────────────────────────────────
// PERMISSIONS
// ─────────────────────────────────────────────────────────────────────────────
Devvit.configure({
  redditAPI: true,
  redis: true,
  http: true,
});

// ─────────────────────────────────────────────────────────────────────────────
// SETTINGS (mods set these after install in the app settings panel)
// ─────────────────────────────────────────────────────────────────────────────
Devvit.addSettings([
  {
    name: 'groq_api_key',
    label: 'Groq API Key (free at console.groq.com)',
    helpText: 'Powers AI welcome message drafts. Free at console.groq.com — takes 30 seconds.',
    type: 'string',
    isSecret: false,
    scope: SettingScope.Installation,
  },
]);

// ─────────────────────────────────────────────────────────────────────────────
// REDIS KEY SCHEMA
// ─────────────────────────────────────────────────────────────────────────────
const KEY = {
  post:      (id: string)   => `spark:post:${id}`,
  pending:   (subId: string) => `spark:pending:${subId}`,
  surfaced:  (subId: string) => `spark:surfaced:${subId}`,
  stats:     (subId: string) => `spark:stats:${subId}:${new Date().toISOString().slice(0, 7)}`,
  daily:     (subId: string) => `spark:daily:${subId}:${new Date().toISOString().slice(0, 10)}`,
  dashboard: (subId: string) => `spark:dashboard:${subId}`,
};

// ─────────────────────────────────────────────────────────────────────────────
// LOST SIGNAL SCORE
// Returns a score (0–16) AND human-readable reason tags.
// Higher = more likely to be a genuine newcomer silently leaving.
// ─────────────────────────────────────────────────────────────────────────────
function lostSignalScore(p: {
  accountAgeDays: number;
  karma: number;
  postLength: number;
  hasQuestion: boolean;
  hoursElapsed: number;
}): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];

  // Freshness signals
  if (p.accountAgeDays < 3) {
    score += 5;
    reasons.push(`Brand new account (${Math.floor(p.accountAgeDays)}d old)`);
  } else if (p.accountAgeDays < 7) {
    score += 4;
    reasons.push(`Very new account (${Math.floor(p.accountAgeDays)}d old)`);
  } else if (p.accountAgeDays < 30) {
    score += 2;
    reasons.push(`New account (${Math.floor(p.accountAgeDays)}d old)`);
  }

  // Post substance signals (they made an effort)
  if (p.postLength > 300) {
    score += 3;
    reasons.push('Wrote a detailed post');
  } else if (p.postLength > 100) {
    score += 2;
    reasons.push('Wrote a substantial post');
  } else if (p.postLength > 30) {
    score += 1;
    reasons.push('Made a real effort');
  }

  // Question signal (highest-intent newcomer behavior)
  if (p.hasQuestion) {
    score += 3;
    reasons.push('Asked a genuine question');
  }

  // Abandonment signals
  if (p.hoursElapsed > 24) {
    score += 3;
    reasons.push(`Ignored for ${Math.floor(p.hoursElapsed)}h`);
  } else if (p.hoursElapsed > 12) {
    score += 2;
    reasons.push(`No reply after ${Math.floor(p.hoursElapsed)}h`);
  } else if (p.hoursElapsed > 6) {
    score += 1;
    reasons.push(`No reply after ${Math.floor(p.hoursElapsed)}h`);
  }

  return { score, reasons };
}

function isQuestion(text: string): boolean {
  const t = text.toLowerCase();
  return (
    t.includes('?') ||
    /\b(how|why|what|when|where|can i|should i|is there|does anyone|anyone know|help me|need help)\b/.test(t)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// TRIGGER: New post submitted
// ─────────────────────────────────────────────────────────────────────────────
Devvit.addTrigger({
  event: 'PostSubmit',
  onEvent: async (event, context) => {
    const post = event.post;
    if (!post?.authorId) return;
    if (post.authorName === 'AutoModerator') return;

    try {
      const author = await context.reddit.getUserById(post.authorId);
      if (!author) return;

      const accountAgeDays = (Date.now() - author.createdAt.getTime()) / 86_400_000;
      const karma = (author.linkKarma ?? 0) + (author.commentKarma ?? 0);

      // Skip established users
      if (accountAgeDays > CFG.MAX_ACCOUNT_DAYS || karma > CFG.MAX_KARMA) return;

      const text = [post.title, post.body].filter(Boolean).join(' ');

      // Store post data
      await context.redis.hSet(KEY.post(post.id), {
        postId: post.id,
        authorId: post.authorId,
        authorName: post.authorName ?? 'unknown',
        subredditId: post.subredditId,
        subredditName: post.subredditName ?? '',
        title: post.title ?? '',
        bodyPreview: text.slice(0, 250),
        accountAgeDays: String(Math.floor(accountAgeDays)),
        karma: String(karma),
        postLength: String(text.length),
        hasQuestion: isQuestion(text) ? '1' : '0',
        createdAt: String(Date.now()),
        status: 'pending',
      });

      // Auto-expire after TRACK_TTL_DAYS
      await context.redis.expire(
        KEY.post(post.id),
        CFG.TRACK_TTL_DAYS * 86_400
      );

      // Add to pending sorted set (score = createdAt for time ordering)
      await context.redis.zAdd(KEY.pending(post.subredditId), {
        score: Date.now(),
        member: post.id,
      });

    } catch (e) {
      console.error('[Spark] PostSubmit error:', e);
    }
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// TRIGGER: Comment arrives → check if it's a first reply to a tracked post
// ─────────────────────────────────────────────────────────────────────────────
Devvit.addTrigger({
  event: 'CommentSubmit',
  onEvent: async (event, context) => {
    const comment = event.comment;
    if (!comment?.postId) return;

    try {
      const postData = await context.redis.hGetAll(KEY.post(comment.postId));

      // Only process posts we're tracking that are still pending
      if (!postData || !['pending', 'surfaced'].includes(postData.status ?? '')) return;

      // Don't count the author replying to their own post
      if (comment.authorId === postData.authorId) return;

      // Mark as retained (someone engaged!)
      await context.redis.hSet(KEY.post(comment.postId), {
        status: 'retained',
        retainedAt: String(Date.now()),
      });

      // Remove from pending/surfaced queues
      await context.redis.zRem(KEY.pending(postData.subredditId), comment.postId);
      await context.redis.zRem(KEY.surfaced(postData.subredditId), comment.postId);

      // Update monthly stats
      await context.redis.hIncrBy(KEY.stats(postData.subredditId), 'retained', 1);

    } catch (e) {
      console.error('[Spark] CommentSubmit error:', e);
    }
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// SCHEDULER: Find unengaged newcomers and surface them
// ─────────────────────────────────────────────────────────────────────────────
Devvit.addSchedulerJob({
  name: 'spark_check',
  onRun: async (event, context) => {
    const subredditId = (event.data as { subredditId: string }).subredditId;
    if (!subredditId) return;

    // Check daily cap — never surface more than DAILY_SURFACE_CAP per day
    const dailyKey = KEY.daily(subredditId);
    const dailyCount = Number((await context.redis.get(dailyKey)) ?? '0');

    if (dailyCount >= CFG.DAILY_SURFACE_CAP) {
      // Cap hit — just reschedule and return
      await context.scheduler.runJob({
        name: 'spark_check',
        data: { subredditId },
        runAt: new Date(Date.now() + CFG.SCHEDULER_HOURS * 3_600_000),
      });
      return;
    }

    // Get all pending posts older than SURFACE_AFTER_HOURS
    const cutoff = Date.now() - CFG.SURFACE_AFTER_HOURS * 3_600_000;
    const postIds = await context.redis.zRange(
      KEY.pending(subredditId),
      0,
      cutoff,
      { by: 'score' }
    );

    let surfacedCount = dailyCount;

    for (const postId of postIds) {
      if (surfacedCount >= CFG.DAILY_SURFACE_CAP) break;

      const data = await context.redis.hGetAll(KEY.post(postId));
      if (!data || data.status !== 'pending') continue;

      const hoursElapsed = (Date.now() - Number(data.createdAt)) / 3_600_000;

      const { score, reasons } = lostSignalScore({
        accountAgeDays: Number(data.accountAgeDays),
        karma: Number(data.karma),
        postLength: Number(data.postLength),
        hasQuestion: data.hasQuestion === '1',
        hoursElapsed,
      });

      // Skip low signal posts
      if (score < CFG.MIN_SIGNAL_SCORE) continue;

      // Surface it
      await context.redis.hSet(KEY.post(postId), {
        status: 'surfaced',
        lostSignalScore: String(score),
        reasons: JSON.stringify(reasons),
        surfacedAt: String(Date.now()),
      });

      // Add to surfaced sorted set — score = Lost Signal Score (highest = most urgent)
      await context.redis.zAdd(KEY.surfaced(subredditId), {
        score,
        member: postId,
      });

      await context.redis.zRem(KEY.pending(subredditId), postId);

      surfacedCount++;
      await context.redis.set(dailyKey, String(surfacedCount));
      await context.redis.expire(dailyKey, 86_400); // resets tomorrow

      // Update monthly stats
      await context.redis.hIncrBy(KEY.stats(subredditId), 'surfaced', 1);
    }

    // Schedule next check
    await context.scheduler.runJob({
      name: 'spark_check',
      data: { subredditId },
      runAt: new Date(Date.now() + CFG.SCHEDULER_HOURS * 3_600_000),
    });
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// APP INSTALL: kick off the scheduler
// ─────────────────────────────────────────────────────────────────────────────
Devvit.addTrigger({
  event: 'AppInstall',
  onEvent: async (event, context) => {
    const sub = await context.reddit.getCurrentSubreddit();
    await context.scheduler.runJob({
      name: 'spark_check',
      data: { subredditId: sub.id },
      runAt: new Date(Date.now() + 60_000), // first run in 1 minute
    });
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// MOD MENU ITEM: reset dashboard (clears cached post ID)
// ─────────────────────────────────────────────────────────────────────────────
Devvit.addMenuItem({
  label: '✦ Spark — Reset Dashboard',
  location: 'subreddit',
  forUserType: 'moderator',
  onPress: async (_event, context) => {
    const sub = await context.reddit.getCurrentSubreddit();
    await context.redis.del(KEY.dashboard(sub.id));
    context.ui.showToast('Dashboard reset! Click Newcomer Queue to recreate it.');
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// MOD MENU ITEM: manually run the check now (for testing)
// ─────────────────────────────────────────────────────────────────────────────
Devvit.addMenuItem({
  label: '✦ Spark — Run Check Now',
  location: 'subreddit',
  forUserType: 'moderator',
  onPress: async (_event, context) => {
    const sub = await context.reddit.getCurrentSubreddit();
    await context.scheduler.runJob({
      name: 'spark_check',
      data: { subredditId: sub.id },
      runAt: new Date(Date.now() + 1000),
    });
    context.ui.showToast('✦ Spark is checking for newcomers now...');
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// MOD MENU ITEM: opens the Spark dashboard
// ─────────────────────────────────────────────────────────────────────────────
Devvit.addMenuItem({
  label: '✦ Spark — Newcomer Queue',
  location: 'subreddit',
  forUserType: 'moderator',
  onPress: async (_event, context) => {
    const sub = await context.reddit.getCurrentSubreddit();
    let dashPostId = await context.redis.get(KEY.dashboard(sub.id));

    if (!dashPostId) {
      const dashPost = await context.reddit.submitPost({
        subredditName: sub.name,
        title: '✦ Spark — Newcomer Queue [MOD TOOL — do not remove]',
        preview: (
          <vstack alignment="center middle" grow>
            <text size="large">Loading Spark...</text>
          </vstack>
        ),
      });
      dashPostId = dashPost.id;
      await context.redis.set(KEY.dashboard(sub.id), dashPostId);
    }

    const postUrl = `https://www.reddit.com/r/${sub.name}/comments/${dashPostId.replace('t3_', '')}/`;
    context.ui.navigateTo(postUrl);
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// DASHBOARD CUSTOM POST
// ─────────────────────────────────────────────────────────────────────────────
Devvit.addCustomPostType({
  name: 'Spark Dashboard',
  height: 'tall',
  render: (context) => {

    // State
    const [posts, setPosts]           = useState<any[]>([]);
    const [stats, setStats]           = useState({ surfaced: 0, retained: 0 });
    const [loading, setLoading]       = useState(true);
    const [groqKey, setGroqKey]       = useState('');
    const [drafts, setDrafts]         = useState<Record<string, string>>({});
    const [draftLoading, setDraftLoading] = useState<string | null>(null);

    // Load data on mount
    const { data: asyncData } = useAsync(async () => {
      const sub = await context.reddit.getCurrentSubreddit();

      // Load Groq key from settings
      const settings = await context.settings.getAll();
      const groq = (settings['groq_api_key'] as string) ?? '';

      // Get surfaced posts, highest Lost Signal Score first
      const ids = await context.redis.zRange(
        KEY.surfaced(sub.id),
        0, -1,
        { reverse: true }
      );

      const loaded: any[] = [];
      for (const id of ids.slice(0, 8)) {
        const d = await context.redis.hGetAll(KEY.post(id));
        if (d?.status === 'surfaced') loaded.push(d);
      }

      // Monthly stats
      const rawStats = await context.redis.hGetAll(KEY.stats(sub.id));

      return {
        groq,
        posts: loaded,
        surfaced: Number(rawStats?.surfaced ?? 0),
        retained: Number(rawStats?.retained ?? 0),
      };
    });

    // Apply loaded data
    if (asyncData && loading) {
      setGroqKey(asyncData.groq);
      setPosts(asyncData.posts);
      setStats({ surfaced: asyncData.surfaced, retained: asyncData.retained });
      setLoading(false);
    }

    // Manually inject a test post for demo purposes
    const injectTestPost = async () => {
      const sub = await context.reddit.getCurrentSubreddit();
      const fakeId = 'test_' + Date.now();
      const testPost = {
        postId: fakeId,
        authorId: 'test_author',
        authorName: 'No-Acadia8938',
        subredditId: sub.id,
        subredditName: sub.name,
        title: 'hello — haven\'t got a reply yet',
        bodyPreview: 'Just joined and feeling a bit lost, would love some guidance!',
        accountAgeDays: '1',
        karma: '0',
        postLength: '60',
        hasQuestion: '1',
        createdAt: String(Date.now() - 7 * 3600 * 1000),
        status: 'surfaced',
        lostSignalScore: '11',
        reasons: JSON.stringify(['Brand new account (1d old)', 'Asked a genuine question', 'Ignored for 7h']),
        surfacedAt: String(Date.now()),
      };
      await context.redis.hSet(KEY.post(fakeId), testPost);
      await context.redis.zAdd(KEY.surfaced(sub.id), {
        score: 11,
        member: fakeId,
      });
      setPosts([testPost]);
      setStats({ surfaced: 1, retained: 0 });
    };

    // Dismiss a post from the queue
    const dismissPost = async (postId: string, subredditId: string) => {
      await context.redis.hSet(KEY.post(postId), { status: 'dismissed' });
      await context.redis.zRem(KEY.surfaced(subredditId), postId);
      setPosts(posts.filter(p => p.postId !== postId));
    };

    // Generate welcome draft via Groq (falls back to template if no key)
    const draftWelcome = async (post: any) => {
      setDraftLoading(post.postId);

      let draft = '';

      try {
        if (groqKey) {
          const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${groqKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: 'llama3-8b-8192',
              max_tokens: 120,
              messages: [{
                role: 'system',
                content: 'You write brief, warm Reddit mod welcome replies. Never use "Welcome to our community!" Never use hashtags. Sound like a real person, not a bot. 2 sentences max.',
              }, {
                role: 'user',
                content: `New user (account ${post.accountAgeDays} days old) posted this: "${post.title}". ${post.bodyPreview ? `Post content: "${post.bodyPreview.slice(0, 150)}"` : ''}. Write a warm mod welcome reply.`,
              }],
            }),
          });

          if (res.ok) {
            const data = await res.json();
            draft = data.choices?.[0]?.message?.content?.trim() ?? '';
          }
        }
      } catch (e) {
        console.error('[Spark] Groq error:', e);
      }

      // Fallback template (used if no API key or Groq fails)
      if (!draft) {
        draft = post.hasQuestion === '1'
          ? `Hey u/${post.authorName}, great question! Happy to help — let me know if you need more info.`
          : `Hey u/${post.authorName}, welcome! Glad you found us — hope you enjoy being part of the community.`;
      }

      setDrafts({ ...drafts, [post.postId]: draft });
      setDraftLoading(null);
    };

    // ── Calculated values ──
    const retentionRate = stats.surfaced > 0
      ? Math.round((stats.retained / stats.surfaced) * 100)
      : 0;

    // ── Loading state ──
    if (loading) {
      return (
        <vstack alignment="center middle" grow>
          <text size="xlarge">✦</text>
          <text size="large">Loading Spark...</text>
        </vstack>
      );
    }

    // ── Empty state ──
    if (posts.length === 0) {
      return (
        <vstack alignment="center middle" grow gap="small" padding="medium">
          <text size="xxlarge">✦</text>
          <text style="heading" size="large" weight="bold">No newcomers need attention</text>
          <text style="metadata">Spark is watching your community.</text>
          <spacer size="small" />
          <hstack gap="large">
            <vstack alignment="center">
              <text style="heading" size="xlarge" weight="bold">{stats.surfaced}</text>
              <text style="metadata">surfaced this month</text>
            </vstack>
            <vstack alignment="center">
              <text style="heading" size="xlarge" weight="bold">{retentionRate}%</text>
              <text style="metadata">engaged after surfaced</text>
            </vstack>
          </hstack>
          <spacer size="small" />
          <button size="small" appearance="secondary" onPress={injectTestPost}>
            ✦ Load demo newcomer
          </button>
        </vstack>
      );
    }

    // ── Main dashboard ──
    return (
      <vstack grow padding="medium" gap="medium">

        {/* Header */}
        <hstack gap="small" alignment="middle">
          <text style="heading" size="xxlarge" weight="bold">✦ Spark</text>
          <spacer grow />
          <text style="metadata">{posts.length} need attention</text>
        </hstack>

        {/* Stats bar */}
        <hstack
          gap="medium"
          backgroundColor="neutral-background-weak"
          padding="medium"
          cornerRadius="medium"
        >
          <vstack alignment="center" grow>
            <text style="heading" size="xxlarge" weight="bold">{posts.length}</text>
            <text style="metadata" size="small">at risk now</text>
          </vstack>
          <vstack alignment="center" grow>
            <text style="heading" size="xxlarge" weight="bold">{stats.surfaced}</text>
            <text style="metadata" size="small">surfaced this month</text>
          </vstack>
          <vstack alignment="center" grow>
            <text style="heading" size="xxlarge" weight="bold"
              color={retentionRate >= 50 ? 'success-plain' : 'caution-plain'}>
              {retentionRate}%
            </text>
            <text style="metadata" size="small">engaged after surfaced</text>
          </vstack>
        </hstack>

        {/* Newcomer queue */}
        <vstack gap="small" grow>
          {posts.map((p, i) => {
            const reasons: string[] = (() => {
              try { return JSON.parse(p.reasons ?? '[]'); }
              catch { return []; }
            })();
            const hasDraft = !!drafts[p.postId];
            const isLoadingDraft = draftLoading === p.postId;

            return (
              <vstack
                key={String(i)}
                backgroundColor="neutral-background-weak"
                padding="small"
                cornerRadius="medium"
                gap="xsmall"
              >
                {/* Row 1: name + score + actions */}
                <hstack gap="small" alignment="middle">
                  <vstack grow>
                    <text weight="bold" size="medium">u/{p.authorName}</text>
                    <text style="metadata" size="small" numberOfLines={1}>{p.title}</text>
                  </vstack>
                  <text style="metadata" size="small"
                    color="caution-plain">
                    ▲{p.lostSignalScore}
                  </text>
                  <button size="small" appearance="primary"
                    onPress={() => context.ui.navigateTo(`https://www.reddit.com/${p.postId}`)}>
                    View
                  </button>
                  <button size="small" appearance="secondary"
                    onPress={() => dismissPost(p.postId, p.subredditId)}>
                    ✕
                  </button>
                </hstack>

                {/* Row 2: reason tags */}
                {reasons.length > 0 && (
                  <hstack gap="small" wrap>
                    {reasons.map((r: string, ri: number) => (
                      <text key={String(ri)} style="metadata" size="xsmall" color="caution-plain">
                        · {r}
                      </text>
                    ))}
                  </hstack>
                )}

                {/* Row 3: AI welcome draft */}
                {hasDraft ? (
                  <vstack backgroundColor="neutral-background" padding="xsmall" cornerRadius="small" gap="xsmall">
                    <text style="metadata" size="xsmall">Draft welcome:</text>
                    <text size="small">{drafts[p.postId]}</text>
                  </vstack>
                ) : (
                  <button
                    size="small"
                    appearance="secondary"
                    onPress={() => draftWelcome(p)}
                    disabled={isLoadingDraft}
                  >
                    {isLoadingDraft ? 'Drafting...' : '✦ Draft welcome message'}
                  </button>
                )}
              </vstack>
            );
          })}
        </vstack>

      </vstack>
    );
  },
});

export default Devvit;
