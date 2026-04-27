# Alfred local backend

Run the UI through the local server:

```sh
npm start
```

Then open:

```text
http://localhost:8787
```

The backend calls Claude Code with:

```sh
claude -p "<Alfred JSON prompt>"
```

## Command routing

Alfred now routes every command through three paths:

- `local` for fast JSON-backed commands like current matters, recent matters, daily summary, and ticket selection.
- `claude` for synthesis, prioritization, summarization, and recommendation.
- `delegated` for specialist tools that should stay outside the Alfred repo.

Delegated handlers are mocked for now:

- `slack-summarizer`
- `radio-station-helper`
- `github-helper`
- `confluence-helper`
- `incident-helper`

Every path is normalized into Alfred's common response shape before the UI renders it:

```json
{
  "speech": "Short Alfred spoken response.",
  "briefing": {
    "title": "Main briefing title",
    "summary": "Short structured summary",
    "items": ["Key point"],
    "recommendation": "Recommended next action"
  },
  "choices": ["Choice 1", "Choice 2", "Choice 3"],
  "source": {
    "path": "local | claude | delegated",
    "tool": "optional specialist tool name",
    "status": "success | error | mocked"
  }
}
```

For offline UI testing without calling Claude:

```sh
ALFRED_USE_MOCK=1 npm start
```

Optional:

```sh
CLAUDE_BIN=/opt/homebrew/bin/claude npm start
PORT=8790 npm start
```
