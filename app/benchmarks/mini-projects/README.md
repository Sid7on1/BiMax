# Bimax mini projects

Run `node app/benchmarks/mini-projects/create.mjs` from the Bimax checkout.
It prints a fresh directory with three projects. Pass a new path as the first
argument to create a copy there. Reset a trial by generating another copy.

- **streaming** — Open the folder in Bimax and paste `prompt.txt` while using
  your normal model. Check time to first text, visible cadence, bottom
  following, and the final marker. `node serve.mjs` starts a loopback
  OpenAI-compatible provider for repeatable 8,000+ character replay with
  two deliberate pauses. Use the printed endpoint in a disposable
  configuration with a fixture-only key.
- **repair** — Open its README for the task and the exact test command. The
  initial tests expose the discount bug. The generator leaves a real dirty
  README edit in a separate fixture Git repository so it can be protected.
- **integration** — Open the folder and preview **Catalog Check** in Skills.
  In MCP Servers add a local server named `catalog-fixture` with your Node
  executable as its command and the absolute path to `server.mjs` as its
  argument. Connect and require exactly one `inventory_summary` tool. Ask
  Bimax to check the catalog using the skill, then disable the server and
  confirm the tool is gone. The server returns a fixed three-item count.
