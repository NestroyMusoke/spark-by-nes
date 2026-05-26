# ✦ Spark by Nes

> *Moderators can see every post they remove. Spark shows them what they're losing.*

Spark is a newcomer retention layer for Reddit communities. It monitors every post from new accounts, scores unengaged posts using the **Lost Signal Score**, and surfaces at-risk newcomers to moderators before they leave forever.

---

## The Problem

Every mod tool ever built answers the same question: *how do we remove bad content faster?*

Nobody built a tool for the opposite question.

A brand new user joins your community. They write a genuine question. They hit post. Nobody replies. Six hours later they're gone forever. The moderators never knew they existed.

**Spark fixes that.**

---

## How It Works

1. **Monitors** every post from new community members
2. **Scores** unanswered posts using the Lost Signal Score (0–16):

| Signal | What it measures | Max |
|---|---|---|
| Account Freshness | How new is this person? | 5 |
| Post Substance | Did they make a real effort? | 3 |
| Question Intent | Did they ask for help? | 3 |
| Abandonment Time | How long ignored? | 3 |

3. **Surfaces** high-signal posts in the Newcomer Queue — a mod dashboard ranked by urgency with human-readable reason tags
4. **Drafts** contextual AI welcome messages via [Groq's free API](https://console.groq.com)

---

## Demo

![Spark Dashboard](https://i.imgur.com/placeholder.png)

---

## Installation

```bash
npm install -g devvit
devvit login
git clone https://github.com/YOUR_USERNAME/spark-by-nes
cd spark-by-nes
devvit upload
```

Then go to your subreddit → **⋯ Menu → ✦ Spark — Newcomer Queue**

---

## Configuration

All thresholds live in one place at the top of `src/main.tsx`:

```typescript
const CFG = {
  MAX_ACCOUNT_DAYS: 30,    // only track accounts younger than this
  MAX_KARMA: 100,          // only track accounts with less karma than this
  SURFACE_AFTER_HOURS: 6,  // surface post if no reply after this many hours
  MIN_SIGNAL_SCORE: 4,     // minimum score to surface (0–16 scale)
  DAILY_SURFACE_CAP: 10,   // max newcomers surfaced per day
  TRACK_TTL_DAYS: 7,       // how long to keep tracking a post
  SCHEDULER_HOURS: 4,      // how often the background check runs
};
```

---

## Optional: AI Welcome Messages

Spark can draft contextual welcome messages using Groq's free LLaMA 3 API.

1. Get a free key at [console.groq.com](https://console.groq.com) (30 seconds)
2. Go to your subreddit → Installed Apps → spark-by-nes → **Settings**
3. Paste the key into **Groq API Key** → Save

Without a key, Spark uses a smart fallback template based on the post content.

---

## Dashboard Features

- **Newcomer Queue** — at-risk posts ranked by Lost Signal Score
- **Reason tags** — human-readable explanation for every surfaced post
- **View** — jump to the post in one tap
- **Dismiss** — remove false positives
- **Draft welcome** — AI-generated contextual reply
- **Monthly stats** — surfaced count + engagement rate after mod intervention
- **Run Check Now** — trigger an immediate scan on demand

---

## Tech Stack

- **Devvit** — Reddit Developer Platform
- **TypeScript** — end to end
- **Redis** — post tracking, queue management, stats
- **Groq API** — LLaMA 3 for welcome message generation

---

## Built For

Reddit Mod Tools & Migrated Apps Hackathon 2026 — New Mod Tool category

---

## App Listing

👉 [developers.reddit.com/apps/spark-by-nes](https://developers.reddit.com/apps/spark-by-nes)
