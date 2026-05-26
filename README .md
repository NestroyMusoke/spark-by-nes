# ✦ Spark — Newcomer Retention for Reddit

Spark detects silent churn events — quality newcomers being ignored — and surfaces them to moderators before they leave forever.

---

## The Problem

Moderators have tools for everything they remove. There is no tool for what they lose.

Every day, genuine new members post quality content, receive zero engagement, and leave forever. This churn is invisible, endemic, and never measured.

---

## How It Works

1. **Monitors** every post from new community members (configurable account age + karma thresholds)
2. **Scores** unanswered posts using the **Lost Signal Score** — a transparent 0–16 ranking that weighs:
   - Account freshness (newer = higher signal)
   - Post substance (longer = more effort)
   - Question intent (asked a genuine question?)
   - Abandonment time (how long they've been ignored)
3. **Surfaces** high-signal posts in the **Newcomer Queue** — a mod dashboard ranked by urgency, with human-readable reason tags
4. **Optionally drafts** a contextual AI welcome reply via [Groq's free API](https://console.groq.com)

---

## Installation

```bash
# Install Devvit CLI
npm install -g devvit

# Upload to Reddit
cd spark
devvit upload
```

Then go to your subreddit → Mod Menu → **✦ Spark — Newcomer Queue**.

---

## Configuration

All thresholds are in `CFG` at the top of `src/main.tsx`:

| Setting | Default | Description |
|---|---|---|
| `MAX_ACCOUNT_DAYS` | 30 | Only track accounts younger than this |
| `MAX_KARMA` | 100 | Only track accounts with less karma than this |
| `SURFACE_AFTER_HOURS` | 6 | Surface post if no reply after this many hours |
| `MIN_SIGNAL_SCORE` | 4 | Minimum Lost Signal Score to surface (0–16) |
| `DAILY_SURFACE_CAP` | 10 | Max newcomers surfaced per day |
| `TRACK_TTL_DAYS` | 7 | How long to keep tracking a post |
| `SCHEDULER_HOURS` | 4 | How often the background check runs |

---

## AI Welcome Messages (Optional)

Spark can draft contextual welcome messages using Groq's free LLaMA 3 API.

1. Get a free key at [console.groq.com](https://console.groq.com) (takes ~30 seconds)
2. After installing, go to **App Settings** in your subreddit and paste the key into **Groq API Key**

If no key is provided, Spark falls back to a smart template based on the post content.

---

## Dashboard Features

- **Newcomer Queue** — surfaced posts ranked by Lost Signal Score (most at-risk first)
- **Reason tags** — human-readable explanation of why each post was flagged
- **View** — jump directly to the post in one tap
- **Dismiss** — remove false positives from the queue
- **Draft welcome** — generate a contextual reply that acknowledges what the user actually wrote
- **Monthly stats** — surfaced count + engagement rate after mod intervention

---

## Redis Schema

```
spark:post:{postId}           — post metadata hash
spark:pending:{subredditId}   — sorted set of unreviewed post IDs (score = createdAt)
spark:surfaced:{subredditId}  — sorted set of surfaced post IDs (score = lostSignalScore)
spark:stats:{subId}:{YYYY-MM} — monthly counters (surfaced, retained)
spark:daily:{subId}:{date}    — daily surface cap counter
spark:dashboard:{subId}       — dashboard post ID
```



---

