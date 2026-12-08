# OpenAI connection check (AIG04 partial)

`POST /api/v1/admin/ai/providers/openai/check` is limited to an authenticated installation administrator with `system.settings` and the existing CSRF header. No body or query parameters are accepted other than an empty JSON object. It is disabled unless the operator sets `AI_OPENAI_CONNECTION_CHECK_ENABLED=true`. Enabling it permits an administrator to make an explicit metadata request to OpenAI with the already configured server credential.

This performs one lookup of the **configured** model on the fixed OpenAI HTTPS API, with no redirects, a four-second deadline, a 64 KiB body cap and an independent limit of eight checks per minute per server process. It does not send a prompt, use editorial content, generate text, choose a different model, test model capabilities, update routing, persist a health verdict, or count a Copilot generation attempt. The response exposes only a coarse result and never echoes raw upstream details. Normal Copilot settings and other providers are unchanged. There is no automatic or startup probe.

The app-route fixtures intercept all provider calls and use synthetic keys. Real availability, managed credentials, other providers, admin UI, capability conformance and multi-replica rate sharing are not covered by these fixtures.
