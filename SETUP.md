# SOFT AI ROOM — version 1.2

## Added in v1.2
- Export all local rooms and chat history to a JSON backup.
- Import a previous backup; imported rooms are merged with current rooms.
- Copy individual AI responses with one click.
- Provider requests have a 60-second timeout.

## Added in v1.1
- Team role assignment per selected model.
- Optional shared team instructions.
- Sequential handoff: each model receives the prior participants' output.
- Last selected model is instructed to combine the work into a practical final answer.
- Role choices: analyst, planner, designer, developer, researcher, critic, writer, general assistant.

## Current capabilities
- Responsive light/dark UI.
- Rooms and history saved in the current browser (localStorage only).
- JSON backup export/import so browser data can be moved or restored.
- Solo, independent comparison, and sequential AI Team.
- Server-side multi-provider proxy for OpenAI-compatible chat-completions APIs.
- Model catalogue configured by the site owner with AI_PROVIDERS_JSON.
- Health endpoint: GET /api/health.

## Provider configuration
Set the server environment variable AI_PROVIDERS_JSON to a JSON array, for example:

```json
[
  {
    "id": "provider-one",
    "name": "Provider One",
    "baseUrl": "https://api.provider.example/v1",
    "apiKey": "SECRET_KEY",
    "models": [
      { "id": "model-a", "name": "Model A", "model": "provider/model-a" }
    ]
  }
]
```

This example is illustrative only. Never commit real API keys to GitHub or send them in chat.

## Important limitations
- The catalogue is currently configured by the platform owner. End-user BYOK (personal API keys) is not yet implemented.
- No registration, user database, cross-device sync, subscription billing, or per-user usage quotas yet.
- Do not charge users until subscription entitlements, payment verification, cancellation, refunds, and usage limits are implemented and tested.
- For commercial use, add authentication, encrypted per-user secret storage, access controls, abuse protection, audit logs, rate limits, privacy policy, terms, and GDPR-compatible data handling.
- Code/site creation currently means generating instructions and code in chat; there is no isolated code runner, file workspace, or live website preview yet.

## Run
Requires Node.js 20+. Set AI_PROVIDERS_JSON in the hosting provider's secret environment settings, run npm start, and open the Node server URL. GitHub Pages serves static files only and cannot run server.js.
