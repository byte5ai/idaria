### Fixed — every redirect hop of guarded outbound requests is checked (#2518, #2519, #2520) (2026-12-07)

Follow-ups of #2502, which made `ctx.http` check every redirect hop. The plugin egress guard
now does the same for a plugin's own global `fetch`: it follows a redirect hop by hop
(`platform/httpRedirect.ts`, at most 10 hops) and checks each hop against the plugin's network
permission before anything is sent to it (`enforce` refuses, `observe` records). A plugin's own
`fetch` therefore stops after 10 hops instead of the standard's 20. The guard reads a plugin's
`fetch` input once (a `Request` is rebuilt with the platform's constructor), so the URL and
redirect mode it checks are the ones sent; the body of a `Request` input stays a stream, so a
307/308 hop with such a body fails, as the Fetch standard says (`fetch(url, init)` with a string
or bytes body still repeats it). A caller's own
`redirect: 'manual' | 'error'` and `Request` inputs keep working; the kernel's own requests are
unchanged. Conductor webhooks (lifecycle dispatcher and `webhook.post`) follow redirects the
same way, each hop checked like the first URL, so body and signature header never reach a
refused hop; an endpoint that redirects from http to https keeps working. The shared hop loop
(`followRedirects`) now also drives `ctx.http`. The OpenAI-compatible transcription and
embedding adapters send with `redirect: 'error'`, so requests go to the declared host only
(ADR 0200): `@idaria/transcription-adapter-openai` and `@idaria/embedding-adapter-openai`
0.1.2. Operators: a webhook endpoint that redirects to a private or loopback address now fails
the delivery. No migration, no new environment variable.
