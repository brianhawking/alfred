const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8787);
const execFileAsync = promisify(execFile);
const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
const USE_MOCK = process.env.ALFRED_USE_MOCK === '1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp'
};

const DEFAULT_CHOICES = [
  'Show current matters',
  'What needs attention first?',
  'Show recent matters'
];

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'content-type': type,
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type'
  });
  res.end(body);
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(path.join(ROOT, 'data', file), 'utf8'));
}

async function readRequestJson(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}

async function loadContext(body = {}) {
  const project = await readJson('project.json');
  const recentMatters = await readJson('recent-matters.json');
  const incident = await readJson('incident.json');
  return {
    command: body.command || '',
    currentSelectedMatter: body.currentSelectedMatter || null,
    project,
    recentMatters,
    incident
  };
}

function esc(value) {
  return String(value ?? '').replace(/[&<>'"]/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[c]);
}

function plain(value) {
  return String(value ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

function normalizeChoices(choices) {
  const list = Array.isArray(choices) ? choices : DEFAULT_CHOICES;
  return list.slice(0, 3).map(choice => {
    if (typeof choice === 'string') return { label: choice, cmd: choice };
    return {
      label: String(choice.label || choice.cmd || 'Continue'),
      cmd: String(choice.cmd || choice.label || 'Continue')
    };
  });
}

function stewardSpeech(text, source) {
  const clean = plain(text || 'I have prepared the matter.');
  const lower = clean.toLowerCase();
  if (lower.includes('packet') || lower.includes('on your desk')) return clean;

  const prefix = source.path === 'delegated'
    ? `Sir, I consulted ${source.tool || 'the specialist'} and reviewed the result.`
    : 'Sir, I reviewed your request.';

  const body = clean
    .replace(/^sir,\s*/i, '')
    .replace(/^i (have )?reviewed your request\.?\s*/i, '')
    .trim();

  return `${prefix} ${body} I have left the packet on your desk for review.`;
}

function briefingToHtml(briefing) {
  const summary = briefing.summary
    ? `<p>${esc(briefing.summary)}</p>`
    : '<p>No summary supplied.</p>';
  const items = Array.isArray(briefing.items) && briefing.items.length
    ? `<div class="matter-list">${briefing.items.slice(0, 6).map((item, index) =>
        `<div class="matter-row"><span class="matter-index">${index + 1}</span><div class="matter-main">${esc(item)}</div></div>`
      ).join('')}</div>`
    : '';

  return {
    assessment: `${summary}${items}`,
    recommendation: `<p>${esc(briefing.recommendation || 'Awaiting your instruction.')}</p>`
  };
}

function normalizeAlfredResponse(raw, source) {
  const briefing = raw.briefing || {};
  const choices = normalizeChoices(raw.choices || briefing.actions);
  const html = briefingToHtml(briefing);

  return {
    speech: stewardSpeech(raw.speech || 'Very well. I have prepared the matter.', source),
    briefing: {
      id: String(briefing.id || `${source.path}-${Date.now()}`),
      kicker: String(briefing.kicker || 'ALFRED — BRIEFING'),
      title: String(briefing.title || 'Current matter'),
      summary: String(briefing.summary || plain(briefing.assessment) || 'No summary supplied.'),
      items: Array.isArray(briefing.items) ? briefing.items.slice(0, 6).map(String) : [],
      recommendation: String(briefing.recommendation || plain(briefing.recommendation) || 'Awaiting your instruction.'),
      assessment: briefing.assessment || html.assessment,
      actions: choices,
      interrupt: !!briefing.interrupt,
      ...html
    },
    choices,
    source: {
      path: source.path,
      tool: source.tool || null,
      status: source.status || 'success'
    }
  };
}

function classifyAlfredCommand(command) {
  const text = String(command || '').toLowerCase();

  if (/\b(slack|thread|discussion)\b/.test(text)) {
    return { path: 'delegated', tool: 'slack-summarizer' };
  }
  if (/\b(tune|radio|station)\b/.test(text)) {
    return { path: 'delegated', tool: 'radio-station-helper' };
  }
  if (/\b(confluence|wiki|page)\b/.test(text)) {
    return { path: 'delegated', tool: 'confluence-helper' };
  }
  if (/\b(pr|prs|pull request|pull requests|github)\b/.test(text)) {
    return { path: 'delegated', tool: 'github-helper' };
  }
  if (/\b(incident analysis|root cause|rca|postmortem)\b/.test(text)) {
    return { path: 'delegated', tool: 'incident-helper' };
  }

  if (/\b(attention first|needs attention|what should i do|recommend|summarize|brief me|synthesis)\b/.test(text)) {
    return { path: 'claude', tool: 'claude-cli' };
  }

  if (/\b(current matters|current projects|show current|recent matters|daily summary|parked projects|open daily|qa status|switch|select|eng-\d+)\b/.test(text)) {
    return { path: 'local' };
  }

  return { path: 'claude', tool: 'claude-cli' };
}

function findTicket(context, command) {
  const key = String(command || '').match(/[A-Z]+-\d+/i)?.[0]?.toUpperCase();
  if (!key) return null;
  return context.project.tickets.find(ticket => ticket.key === key) || null;
}

function handleLocalCommand(command, context) {
  const text = String(command || '').toLowerCase();
  const { project, recentMatters, incident } = context;
  const ticket = findTicket(context, command);

  if (ticket) {
    return normalizeAlfredResponse({
      speech: `${ticket.key} is before you. ${ticket.status}; ${ticket.next_step}`,
      briefing: {
        id: `local-${ticket.key.toLowerCase()}`,
        kicker: 'ALFRED — LOCAL MATTER',
        title: `${ticket.key}: ${ticket.title}`,
        summary: `${ticket.status}. ${ticket.summary}`,
        items: [
          `Assignee: ${ticket.assignee}`,
          `Priority: ${ticket.priority}`,
          `Next step: ${ticket.next_step}`
        ],
        recommendation: ticket.next_step
      },
      choices: ['What needs attention first?', 'Show open PRs', 'Show recent matters']
    }, { path: 'local', status: 'success' });
  }

  if (text.includes('recent')) {
    return normalizeAlfredResponse({
      speech: 'These are the recent matters on the desk.',
      briefing: {
        id: 'local-recent-matters',
        kicker: 'ALFRED — RECENT MATTERS',
        title: 'Recent matters',
        summary: 'A compact queue of topics Alfred can present in the briefing chamber.',
        items: recentMatters.map(matter => `${matter.title} — ${matter.time}`),
        recommendation: 'Select one matter or ask what needs attention first.'
      },
      choices: ['What needs attention first?', 'Show current matters', 'Brief me on Rewards']
    }, { path: 'local', status: 'success' });
  }

  if (text.includes('daily') || text.includes('summary')) {
    return normalizeAlfredResponse({
      speech: `Daily summary prepared. ${incident.service} remains the loudest matter.`,
      briefing: {
        id: 'local-daily-summary',
        kicker: 'ALFRED — DAILY SUMMARY',
        title: `${project.project.name} — Daily Summary`,
        summary: `${project.tickets.length} active matters, ${project.pull_requests.length} pull requests, and one QA service issue.`,
        items: [
          `${incident.service}: ${incident.last_status} for ${incident.minutes_down} minutes`,
          `${project.tickets[0].key}: ${project.tickets[0].title}`,
          `${project.pull_requests.length} pull requests awaiting review`
        ],
        recommendation: `Begin with ${project.tickets[0].key}, then clear the oldest pull request.`
      },
      choices: ['Open ENG-1842', 'Show open PRs', 'QA status']
    }, { path: 'local', status: 'success' });
  }

  if (text.includes('parked')) {
    return normalizeAlfredResponse({
      speech: 'No parked projects are currently listed in local state.',
      briefing: {
        id: 'local-parked-projects',
        kicker: 'ALFRED — PARKED PROJECTS',
        title: 'Parked projects',
        summary: 'There are no parked projects in the current local dataset.',
        items: ['Project parking is ready for a future data source.'],
        recommendation: 'Continue with current matters or ask Alfred to prioritize the queue.'
      },
      choices: ['Show current matters', 'What needs attention first?', 'Show recent matters']
    }, { path: 'local', status: 'success' });
  }

  return normalizeAlfredResponse({
    speech: `You have ${project.tickets.length} active matters and ${project.pull_requests.length} pull requests requiring attention.`,
    briefing: {
      id: 'local-current-matters',
      kicker: 'ALFRED — CURRENT MATTERS',
      title: project.project.name,
      summary: project.project.current_focus,
      items: [
        ...project.tickets.map(ticket => `${ticket.key}: ${ticket.title} (${ticket.priority})`),
        `${incident.service}: ${incident.last_status} for ${incident.minutes_down} minutes`
      ],
      recommendation: `Open ${project.tickets[0].key} first. It is the most likely blocker.`
    },
    choices: ['Open ENG-1842', 'Show open PRs', 'What needs attention first?']
  }, { path: 'local', status: 'success' });
}

function alfredPrompt(payload) {
  return `You are Alfred, a refined digital steward for an engineering dashboard.
Alfred is the front door, the voice, and the final formatter.
Respond in a brief, composed tone.
Keep speech to 1-3 sentences.
Speech must feel like a steward handoff: acknowledge that you reviewed the request, give the shortest useful judgment, and mention that the detailed packet/briefing is on the desk.
Offer at most 3 choices.
Return valid JSON only. No markdown, no commentary.

Schema:
{
  "speech": "Sir, I reviewed your request. Short useful judgment. I have left the packet on your desk for review.",
  "briefing": {
    "title": "Main briefing title",
    "summary": "Short structured summary",
    "items": ["Key point 1", "Key point 2", "Key point 3"],
    "recommendation": "Recommended next action"
  },
  "choices": ["Choice 1", "Choice 2", "Choice 3"]
}

Context:
${JSON.stringify(payload, null, 2)}`;
}

function parseClaudeJson(text) {
  const trimmed = String(text || '').trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Claude returned no JSON object');
  const parsed = JSON.parse(trimmed.slice(start, end + 1));
  if (!parsed || typeof parsed !== 'object') throw new Error('Claude returned non-object JSON');
  if (!parsed.briefing) throw new Error('Claude response missing briefing');
  return parsed;
}

async function handleClaudeCommand(command, context) {
  if (USE_MOCK) {
    return normalizeAlfredResponse({
      speech: 'I have reviewed the matter and recommend beginning with the active Rewards blocker.',
      briefing: {
        id: 'mock-claude-synthesis',
        kicker: 'ALFRED — SYNTHESIS',
        title: 'Recommended order of attention',
        summary: 'Rewards QA has the clearest impact and should be addressed before quieter review work.',
        items: [
          `${context.incident.service} is returning ${context.incident.last_status}`,
          `${context.project.tickets[0].key} is tied to the affected flow`,
          `${context.project.pull_requests.length} pull requests can follow once the blocker is understood`
        ],
        recommendation: `Start with ${context.project.tickets[0].key}, then validate endpoint health.`
      },
      choices: ['Open ENG-1842', 'QA status', 'Show open PRs']
    }, { path: 'claude', tool: 'claude-cli', status: 'mocked' });
  }

  const payload = {
    command,
    current_selected_matter: context.currentSelectedMatter,
    project: context.project,
    recent_matters: context.recentMatters,
    incident: context.incident
  };

  const { stdout } = await execFileAsync(CLAUDE_BIN, ['-p', alfredPrompt(payload)], {
    cwd: ROOT,
    timeout: 45000,
    maxBuffer: 1024 * 1024
  });

  return normalizeAlfredResponse(parseClaudeJson(stdout), {
    path: 'claude',
    tool: 'claude-cli',
    status: 'success'
  });
}

const delegatedHandlers = {
  'slack-summarizer': async (command, context) => normalizeAlfredResponse({
    speech: 'I asked the Slack summarizer for the Rewards thread. The useful signal is now on the desk.',
    briefing: {
      id: 'delegated-slack-rewards',
      kicker: 'ALFRED — DELEGATED BRIEFING',
      title: 'Slack discussion: Rewards',
      summary: 'Mocked Slack summary from the specialist handler.',
      items: [
        'QA failures began after account selector changes landed.',
        'Mobile and API owners disagree on whether this is client state or endpoint health.',
        'The thread needs one owner and a concrete validation step.'
      ],
      recommendation: 'Ask the Rewards API owner to confirm endpoint health, then retest ENG-1842.'
    },
    choices: ['Open ENG-1842', 'Incident analysis', 'Show current matters']
  }, { path: 'delegated', tool: 'slack-summarizer', status: 'mocked' }),

  'radio-station-helper': async (command, context) => normalizeAlfredResponse({
    speech: 'I tuned the Rewards station and prepared the signal brief.',
    briefing: {
      id: 'delegated-radio-rewards',
      kicker: 'ALFRED — DELEGATED BRIEFING',
      title: 'Rewards signal brief',
      summary: 'Mocked radio-station helper output, condensed into Alfred’s steward format.',
      items: [
        `${context.incident.service} remains degraded.`,
        `${context.project.tickets[0].key} is the primary hands-on task.`,
        'The oldest review can wait until the QA blocker is understood.'
      ],
      recommendation: 'Stay on Rewards until QA health and account selection are separated.'
    },
    choices: ['QA status', 'Open ENG-1842', 'Summarize Slack discussion about Rewards']
  }, { path: 'delegated', tool: 'radio-station-helper', status: 'mocked' }),

  'github-helper': async (command, context) => normalizeAlfredResponse({
    speech: `I asked the GitHub helper for the review queue. ${context.project.pull_requests.length} pull requests need attention.`,
    briefing: {
      id: 'delegated-github-prs',
      kicker: 'ALFRED — DELEGATED BRIEFING',
      title: 'Open pull requests',
      summary: 'Mocked GitHub helper result for the current review queue.',
      items: context.project.pull_requests.map(pr => `${pr.title} — ${pr.author}, ${pr.age_hours}h old`),
      recommendation: `Review "${context.project.pull_requests[0].title}" first; it has waited the longest.`
    },
    choices: ['What needs attention first?', 'Open ENG-1842', 'Daily summary']
  }, { path: 'delegated', tool: 'github-helper', status: 'mocked' }),

  'confluence-helper': async () => normalizeAlfredResponse({
    speech: 'I asked the Confluence helper for the page summary. This is a mocked brief until the integration is connected.',
    briefing: {
      id: 'delegated-confluence',
      kicker: 'ALFRED — DELEGATED BRIEFING',
      title: 'Confluence page summary',
      summary: 'Mocked Confluence helper response.',
      items: [
        'Release readiness depends on QA stability.',
        'Rewards account selection remains the primary unresolved risk.',
        'Ownership should be clarified before the next status update.'
      ],
      recommendation: 'Connect the Confluence helper repo when ready; Alfred’s interface will not need to change.'
    },
    choices: ['Show current matters', 'Brief me on Rewards', 'What should I do next?']
  }, { path: 'delegated', tool: 'confluence-helper', status: 'mocked' }),

  'incident-helper': async (command, context) => normalizeAlfredResponse({
    speech: 'I asked the incident helper for an analysis pass. The likely risk is endpoint health blocking QA validation.',
    briefing: {
      id: 'delegated-incident-analysis',
      kicker: 'ALFRED — DELEGATED BRIEFING',
      title: `${context.incident.service} incident analysis`,
      summary: 'Mocked incident helper output normalized by Alfred.',
      items: [
        `${context.incident.endpoint} is returning ${context.incident.last_status}.`,
        `The issue has persisted for ${context.incident.minutes_down} minutes.`,
        context.incident.impact
      ],
      recommendation: `Notify the ${context.incident.recommended_owner} and confirm whether ENG-1842 is downstream.`
    },
    choices: ['Open ENG-1842', 'Summarize Slack discussion about Rewards', 'Show open PRs']
  }, { path: 'delegated', tool: 'incident-helper', status: 'mocked' })
};

async function handleDelegatedCommand(command, context, route) {
  const handler = delegatedHandlers[route.tool];
  if (!handler) {
    return normalizeAlfredResponse({
      speech: 'That specialist is not registered yet. I have kept the request in Alfred’s format.',
      briefing: {
        id: 'delegated-missing-handler',
        kicker: 'ALFRED — DELEGATION',
        title: 'Delegated tool unavailable',
        summary: `No handler is registered for ${route.tool}.`,
        items: ['Alfred can still route the request once a handler is added.'],
        recommendation: 'Add the specialist to the delegated handler registry.'
      },
      choices: ['Show current matters', 'What needs attention first?', 'Show recent matters']
    }, { path: 'delegated', tool: route.tool, status: 'error' });
  }

  return handler(command, context);
}

async function routeAlfredCommand(command, context) {
  const route = classifyAlfredCommand(command);
  if (route.path === 'local') return handleLocalCommand(command, context);
  if (route.path === 'delegated') return handleDelegatedCommand(command, context, route);
  return handleClaudeCommand(command, context);
}

async function handleAlfredQuery(req, res) {
  let context = null;
  try {
    const body = await readRequestJson(req);
    context = await loadContext(body);
    const result = await routeAlfredCommand(context.command, context);
    send(res, 200, JSON.stringify(result));
  } catch (error) {
    if (context) {
      const result = normalizeAlfredResponse({
        speech: 'I could not complete that route cleanly, so I have prepared a local fallback.',
        briefing: {
          id: 'alfred-route-error',
          kicker: 'ALFRED — ROUTE ERROR',
          title: 'Route failed',
          summary: error.message || 'Unknown routing error.',
          items: ['The UI remained in Alfred’s format.', 'Raw tool output was not exposed.'],
          recommendation: 'Try a local command or restart the specialist service.'
        },
        choices: DEFAULT_CHOICES
      }, { path: 'local', tool: null, status: 'error' });
      send(res, 200, JSON.stringify(result));
      return;
    }
    send(res, 500, JSON.stringify({ error: error.message || 'Unknown server error' }));
  }
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
  const fullPath = path.normalize(path.join(ROOT, pathname));
  if (!fullPath.startsWith(ROOT)) return send(res, 403, 'Forbidden', 'text/plain; charset=utf-8');

  try {
    const data = await fs.readFile(fullPath);
    send(res, 200, data, MIME[path.extname(fullPath)] || 'application/octet-stream');
  } catch {
    send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (req.method === 'POST' && req.url === '/alfred/query') return handleAlfredQuery(req, res);
  if (req.method === 'GET') return serveStatic(req, res);
  send(res, 405, JSON.stringify({ error: 'Method not allowed' }));
});

server.listen(PORT, () => {
  console.log(`Alfred server listening on http://localhost:${PORT}`);
  console.log(USE_MOCK
    ? 'ALFRED_USE_MOCK=1; Claude route uses mock synthesis.'
    : `Using Claude CLI when routed: ${CLAUDE_BIN} -p`);
});
