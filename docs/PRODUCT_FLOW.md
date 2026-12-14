# Product flow: save → remember

Foundry has many capabilities: a living wiki, FSRS + Feynman recall, a domain map, open questions, weekly digests,
Ask, MCP. The person using it wants two things:

1. **Keep what I read.** Articles, blogs, notes, AI chats.
2. **Don't forget it.**

The UI is organised around that loop. Every advanced feature is still there, but you reach it from the loop
instead of facing it on day one.

## Information architecture

| Place | Job | Was |
|---|---|---|
| **Today** (home, ⌘1) | Shows the one thing to do now: *review N cards* or *you're done*. Also quick capture, recently saved, what's coming up, this week, and a getting-started checklist. | Radar was home |
| **Review** (⌘2) | Explain a topic from memory, get graded, get rescheduled. Sessions are capped at 10 cards, with *keep going* if more are waiting. | 04 Daily Recall |
| **Library** (⌘3) | *Topics* (what you learned) and *Saved* (what you read), with filters and a link to the map. | 02 Living Wiki + Domains list |
| Explore › Progress | Memory heatmap and MCP activity. | 01 Mastery Radar |
| Explore › Map | How topics connect. | 03 Domain DAG |
| Explore › Questions | Questions you're working on. | 05 Open Questions |
| Explore › Weekly digest | Weekly recap. | Digest (from the Radar) |
| Settings | AI model → reminders & quick save → MCP → library files. | 06 Settings |

One primary action is always visible: **+ Save something** (⌘N), at the top of the sidebar.
**⌘K** searches; **⌘↵** inside ⌘K, or the *Ask* row, sends the query to Ask (⌘J).

## Saving

- **One box takes anything.** It detects a link, an AI chat (two or more `User:`/`Assistant:` style lines), plain
  text, or a dropped or chosen file. If the guess is wrong, one click switches between chat and text.
- **One optional prompt:** *Why are you saving this?* It feeds the topic's notes in your own words.
- Title, preview-only and the raw pipeline log sit behind *More options* and *Show details*. While a save runs,
  progress shows in plain words ("Finding related topics…").
- **The summary after saving teaches the model:** which topics it joined (new or updated), how many review
  questions were created and when the first review is, and whether it added evidence to an open question.
- **Capture without opening the app:** a global shortcut (default ⌘⇧S) opens Save with the clipboard already in
  it. You can also drop a link dragged from the browser anywhere on the window, or use the quick-capture box on Today.

## Nudges

- **Today's next step** changes with your state: cards due → *Start review* (with time and topic names); all
  reviewed → *Done for today, next review tomorrow*.
- **Getting started checklist:** save something, do your first review, add a note in your own words, connect an
  AI model, save from any app. It ticks itself off as you use the app, and you can hide it.
- **Outside the window:** a Dock badge shows the due count, and one quiet notification a day appears when cards
  are waiting (after a time you choose). On macOS a menu-bar item offers *Review N cards* and *Save clipboard*.
  Configure all of this in Settings › Reminders & quick save.
- **Plain language everywhere:** "Fading · review now" instead of DECAYING / FSRS stability. "My notes" instead of
  Δ My Take. "Review questions" instead of drills. The technical detail is still there for anyone who looks
  (Progress, details toggles).

## Sample topics

A new vault starts with 10 sample topics, so the first review can happen in the first minute. When you're ready,
**Clear sample topics** removes them. The button is in Library, on Today (in the checklist) and in
Settings › Your library files. It asks once, inline, before doing anything. What it does:

- It removes untouched sample topics, their sources and raw snapshots, their review cards, and sample questions
  whose evidence is gone.
- It **keeps** any sample topic you've added one of your own saves to or written your own notes on, along with the
  sources it cites.
- It prunes links from your topics to the removed ones, rebuilds the index, and makes **one Git commit**
  (`chore(vault): remove sample topics`), so `git revert` brings everything back.
