A **context packet** is the structured bundle of information Alfred gets for one request.

Instead of giving Alfred “everything you know,” your backend gives it:

* the user’s command
* the current UI/session state
* only the relevant domain data
* instructions for how to answer

That packet is what lets Alfred sound smart without being overloaded.

# Why this matters

If you send Alfred:

* your whole project list
* all tickets
* all PRs
* all summaries
* all incident data
* all Slack summaries

every time, then Alfred becomes:

* slower
* more expensive
* more confused
* more likely to answer vaguely

A context packet fixes that by saying:

> “For this exact question, here is the specific slice of the world you should look at.”

# The four parts of a good context packet

## 1. Request

What the user asked.

Example:

```json
{
  "command": "What needs attention first?"
}
```

## 2. Session/UI state

What Alfred is currently looking at.

Example:

```json
{
  "selectedMatterId": "rewards-qa",
  "recentMatterIds": ["rewards-qa", "open-prs", "daily-summary"],
  "uiMode": "briefing",
  "userIntent": "triage"
}
```

This helps Alfred not answer in a vacuum.

## 3. Relevant domain data

The actual facts Alfred should reason over.

Example:

```json
{
  "projects": [
    {
      "id": "rewards",
      "name": "Rewards",
      "urgency": "high",
      "summary": "Selector divergence between legacy and QA flows.",
      "todos": [
        "Verify QA rendering path",
        "Review PR comments"
      ]
    }
  ],
  "incidents": [
    {
      "id": "rewards-qa",
      "title": "Rewards QA degraded",
      "severity": "high",
      "summary": "503s on /rewards-mobile/v2/accounts for 23 minutes."
    }
  ]
}
```

## 4. Response contract

How Alfred should respond.

Example:

```json
{
  "outputFormat": {
    "speechMaxSentences": 3,
    "maxChoices": 3,
    "briefingRequired": true
  }
}
```

This keeps Alfred usable in your UI.

# The full packet shape

A nice general schema could look like this:

```json
{
  "request": {
    "command": "What needs attention first?",
    "timestamp": "2026-04-27T09:15:00"
  },
  "session": {
    "selectedMatterId": "rewards-qa",
    "recentMatterIds": ["rewards-qa", "open-prs", "daily-summary"],
    "uiMode": "briefing"
  },
  "context": {
    "projects": [],
    "incidents": [],
    "prs": [],
    "documents": [],
    "parkedThreads": []
  },
  "responseRules": {
    "voice": "Alfred",
    "speechMaxSentences": 3,
    "maxChoices": 3,
    "briefingRequired": true,
    "tone": "brief, calm, steward-like, recommendation-first"
  }
}
```

That’s the generic version.

# Why “exact” schema matters

Because different commands need different context.

You do **not** want one universal giant blob.
You want your backend to build a packet per command type.

# Example command packets

## 1. “What needs attention first?”

This is a triage question.

Alfred probably needs:

* active matters
* incidents
* high-urgency projects
* maybe stalled PRs

Packet:

```json
{
  "request": {
    "command": "What needs attention first?",
    "intent": "triage"
  },
  "session": {
    "selectedMatterId": null,
    "uiMode": "overview"
  },
  "context": {
    "activeMatters": [
      {
        "id": "rewards-qa",
        "title": "Rewards QA degraded",
        "type": "incident",
        "urgency": "high",
        "summary": "503s on /rewards-mobile/v2/accounts for 23 minutes."
      },
      {
        "id": "pr-552",
        "title": "QA alert routing awaiting review",
        "type": "pr",
        "urgency": "medium",
        "summary": "PR approved by one reviewer, awaiting merge decision."
      }
    ]
  },
  "responseRules": {
    "speechMaxSentences": 2,
    "maxChoices": 3,
    "tone": "recommendation-first"
  }
}
```

## 2. “Show open PRs”

This is navigation, not heavy reasoning.

Alfred probably needs only PR data.

```json
{
  "request": {
    "command": "Show open PRs",
    "intent": "navigation"
  },
  "session": {
    "uiMode": "briefing"
  },
  "context": {
    "prs": [
      {
        "id": "pr-552",
        "title": "QA alert routing",
        "repo": "mobile-rewards",
        "status": "awaiting review",
        "updatedAt": "2026-04-27T08:10:00"
      },
      {
        "id": "pr-548",
        "title": "Selector fallback fix",
        "repo": "mobile-rewards",
        "status": "changes requested",
        "updatedAt": "2026-04-26T15:22:00"
      }
    ]
  },
  "responseRules": {
    "speechMaxSentences": 2,
    "maxChoices": 3
  }
}
```

## 3. “Tune me into Rewards”

This is re-entry.

Alfred probably needs:

* parked thread/project summary
* latest crumb
* latest todos
* maybe what changed since last park

```json
{
  "request": {
    "command": "Tune me into Rewards",
    "intent": "reentry"
  },
  "session": {
    "selectedMatterId": "rewards",
    "uiMode": "reentry"
  },
  "context": {
    "parkedThread": {
      "id": "rewards",
      "name": "Rewards",
      "lastParkedAt": "2026-04-26T17:30:00",
      "shortSummary": "You were investigating selector divergence between legacy and QA flows.",
      "fullSummary": "The QA path is still using a different rendering path than legacy. You suspected the issue was upstream of the selector component.",
      "todos": [
        "Verify QA rendering path",
        "Check open PR comments",
        "Compare state source in legacy flow"
      ],
      "latestCrumb": "Need to confirm whether QA path is bypassing shared account state."
    }
  },
  "responseRules": {
    "speechMaxSentences": 3,
    "maxChoices": 3,
    "tone": "reentry-oriented"
  }
}
```

## 4. “Summarize Slack discussion about Rewards”

This is delegated-tool territory.

Alfred doesn’t need raw Slack messages unless he’s the summarizer. More likely Alfred gets a summarized packet from a Slack helper.

```json
{
  "request": {
    "command": "Summarize Slack discussion about Rewards",
    "intent": "delegated-slack-summary"
  },
  "session": {
    "uiMode": "briefing"
  },
  "context": {
    "slackSummary": {
      "topic": "Rewards",
      "timeWindow": "today",
      "summary": "Discussion focused on QA degradation, rollout readiness, and whether the selector issue is upstream.",
      "keyPoints": [
        "Michelle approved the alert-routing PR",
        "API failures still unresolved",
        "QA validation remains blocked"
      ],
      "recommendedNextStep": "Review the QA issue first."
    }
  },
  "responseRules": {
    "speechMaxSentences": 2,
    "maxChoices": 3
  }
}
```

# The backend’s real job

Your backend should:

1. classify the command
2. decide what context Alfred needs
3. build the packet
4. send it to Claude
5. render the result

So the backend is not just a dumb pass-through.
It’s a **context packet builder**.

# A practical way to think about it

## Command type → packet builder

For example:

* `buildTriagePacket(command, appState)`
* `buildPRPacket(command, appState)`
* `buildReentryPacket(command, appState)`
* `buildSlackPacket(command, appState)`

Each one loads only the necessary data.

That’s much cleaner than one huge function.

# Alfred’s output should also be structured

You want Alfred to respond with something like:

```json
{
  "speech": "The Rewards QA matter appears most urgent.",
  "briefing": {
    "title": "Rewards QA degraded",
    "summary": "503s have persisted for 23 minutes and QA validation remains blocked.",
    "items": [
      "API failure unresolved",
      "QA validation blocked",
      "Alert-routing PR approved"
    ],
    "recommendation": "Review the Rewards issue before other open matters."
  },
  "choices": [
    "Open Rewards issue",
    "Show open PRs",
    "Daily summary"
  ],
  "source": {
    "path": "claude",
    "tool": null,
    "status": "success"
  }
}
```

That’s the other half of the contract.

# The simplest starter version

You do not need a perfect schema on day one.

You could start with just:

```json
{
  "request": {
    "command": "Tune me into Rewards"
  },
  "session": {
    "selectedMatterId": "rewards"
  },
  "context": {
    "parkedThread": {
      "name": "Rewards",
      "summary": "Selector divergence between legacy and QA flows.",
      "todos": ["Verify QA rendering path", "Review PR comments"]
    }
  },
  "responseRules": {
    "speechMaxSentences": 3,
    "maxChoices": 3
  }
}
```

That alone is enough to prove the concept.

# The key principle

A context packet should be:

* **small**
* **relevant**
* **structured**
* **specific to the command**

Not:

* everything Alfred has ever seen

# My recommendation

If you want Alfred to feel smart and fast, define:

* 4 command categories
* 4 packet builders
* 1 unified Alfred output schema

That’s the clean architecture.

If you want, I can next write the exact packet schemas for these 4 command families:

* triage
* navigation
* re-entry
* delegated summary
