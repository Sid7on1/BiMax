# Bimax for Mac privacy

## What Bimax stores on this Mac

- The app profile stores settings, saved chats, artifacts, and local token usage.
  The engine also writes project state, indexes, and logs to its configured data directories.
- The app encrypts saved provider keys and account sessions through Electron secure storage
  backed by macOS Keychain. Developer overrides can also supply keys through environment
  variables or engine configuration. [Credential storage](app/src/main/provider.credentials.ts)
- Support can export diagnostics to a file you choose. [Diagnostics](app/src/main/diagnostics.ipc.ts)

## What is sent off this Mac

- Supabase handles account sign-in, session refresh, and profile data. Choosing Google or
  GitHub uses that provider for sign-in. Profile photos can load from the account provider.
  [Account flow](app/src/main/account.ts)
- The configured model endpoint receives the request context and the credentials used to
  authenticate it. Context can include prompts, chat history, selected project content,
  attachments, and tool results. Remote embeddings for the code index default off.
  [Model requests](src/core/llm.adapter.ts) ·
  [Engine defaults](src/engine/config.ts)
- Connected MCP servers receive tool arguments. Extension discovery contacts the MCP Registry
  and GitHub. Optional phone pairing can use a local connection or a configured cloud relay.
  Metrics and traces can go to a collector when an OTLP endpoint is configured.
  [Extensions](app/src/main/extension.market.ts) · [Phone connection](app/src/main/responder/mobile.connection.ts) ·
  [Metrics](src/telemetry/metrics.export.ts) · [Traces](src/telemetry/trace.ts)

## Project shell access

The agent's ordinary Local shell can read files accessible to your macOS user, send data
over the network, and write inside the project and allowed temporary paths. The agent's
Isolated shell denies network access and restricts writes to its Git checkout and scratch
directory. Model and account traffic use separate app connections.
[Shell policy](src/sandbox/exec.sandbox.ts)

Project commands in `.bimax/hooks.json` require a separate approval each time,
including in automatic mode. On Mac they run with read-only project access and
no network. Bimax passes the tool name and a minimal search path, withholding
tool arguments, results and inherited credentials. If a registered pre-hook is
declined or cannot run, the tool stays blocked.
[Project hook policy](src/tools/hooks.loader.ts)
