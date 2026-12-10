# MCP and Agent Skills in Desktop Settings

Settings groups MCP Servers, Skills, Installed and Updates under Extensions.
The existing MCP manager and SkillTool remain the runtime integration.

Discovery uses two columns when Settings has enough room and one column at
the minimum size. Each card shows an icon, name and a short description.
Additional metadata, setup instructions and actions are available on
disclosure. Installed uses the same icon treatment with status visible in
each row. Skills groups repository search and folder import under Add skills.

The Mac main process loads publisher artwork only as cards come into view.
MCP icons come from the Registry listing and must be inline raster images or
share an HTTPS origin with the published website or remote server. GitHub
Skills can supply an `icon.png` or `icon.jpg` beside `SKILL.md` or in
`assets/`. The source file is pinned to the discovered commit. Public GitHub
publisher avatars and local category glyphs cover additional cases. The
renderer receives bounded raster data, and cards remain readable when
artwork is unavailable. Artwork never changes tool approvals.

## MCP Servers

The official MCP v2 client handles local stdio, Streamable HTTP and legacy
SSE. The Bimax connection uses the compatibility handshake by default. Each
project can keep several servers connected. The registry search uses the
official v0.1 API and its pagination cursor. The first page is cached locally
and refreshes hourly while Bimax is running. Installed registry versions are
checked for updates in the selected project and on demand.

Connect on a compatible remote listing saves the definition disabled and
starts tool discovery with HTTPS and socket-level public-address checks.
A server that requires browser authentication exposes
Sign in in Installed. The preview stays separate from the agent's published
tools. Approving the preview activates the tools. A new tool requires another
review. Disconnect saves the server in a disabled state and revokes its tools.
Each Desktop MCP tool call requires explicit confirmation.

Compatible npm servers have an exact package version and a standard stdio
launch. Install saves that definition disabled. Test starts it in a Mac
sandbox after confirmation. The registry package receives a private scratch
directory and network access. Custom local servers are offline by default and
can request project read access with network access at setup. A compatible
kernel sandbox is required. Updating retires the old connection and leaves
the new version disabled. Restore previous version restores the saved
definition in a disabled state.

Import JSON accepts standard keyed or array configurations. Use environment
references such as `${SERVICE_TOKEN}` for imported credential fields. Configure
accepts a header value for a remote server or an environment value for a local
server. For a bearer token enter Authorization as the name and include
`Bearer ` before the token. Saving a blank value clears that entry. Desktop
OAuth tokens and saved credentials use an encrypted vault with its key
protected by macOS Keychain. Existing Terminal authentication storage
continues to serve Terminal. Desktop may require fresh sign-in for older
servers. Settings inventories omit credential values and private endpoints.

## Agent Skills

Bimax discovers native and shared `.agents/skills` folders. It discloses names
and descriptions to the model and loads instructions on activation. A
shared project skill requires local consent for its current instructions.
The engine refreshes active shared skills against the instruction digest, including
rewrites inside the filesystem's timestamp resolution.
Use `/skills use <name> [task]` to explicitly ask for an enabled skill.
The SkillTool offers an approved, offline runner for supported files under
`scripts/`. The runner uses the approved script bytes and can read the skill
folder. Scripts requiring network access or writes to the project need a
different workflow through the existing shell and its approval policy.

The Skills catalog uses public GitHub repository search, the Vercel Agent
Skills repository and public repositories supplied by URL. The GitHub REST
path verifies blobs against their source. When anonymous API reads are
limited, the supported Git transport and GitHub source archive supply a
pinned version for known or directly entered repositories. During that
fallback search covers the available sources. The implementation uses public
GitHub sources in place of a private skills.sh search endpoint. A source
archive is read as data with bounds on its size and paths.

Install, update and restore leave a skill disabled. The pack keeps compatible
scripts, references and assets together with `SKILL.md`. Uninstall removes a
native skill from discovery and retains a local recovery copy. The project and
personal scopes keep their existing precedence. Shared folders stay under the
control of their source application.

## Supported scope

- Public discovery needs no API key. A server may require its own account, API
  key, headers or environment variables. These are configured per server.
- Registry packages with extra launch arguments or required environment
  placeholders use manual configuration. The npm package version is pinned.
  Its dependency resolution follows npm's package metadata.
- GitHub discovery is a source index, independent of skills.sh rankings.
  Public GitHub API limits can reduce the available search results. Large
  archives, symlinks and unsupported file names require a compatible skill pack.
- An OAuth connection to the public Arcvane Labs demo and the local signed
  installation are **Measured**. Production-provider accounts, live refresh,
  clean-Mac qualification and distribution remain **Target**.

## Verification

The test set passed 123 cases across 16 suites, including the native Mac
sandbox, staged and revoked tool approvals, OAuth and refresh, signed
credential records, archive input and restored skill versions. Desktop
and engine type checks passed. Repository lint completed with warnings and
zero errors. The production Settings renderer passed the 17-page journey
at 720 × 480 and 1180 × 800.

The live source check read 30 entries on each of two MCP Registry pages and
revalidated an exact version. GitHub's anonymous API exhausted its rate
limit. The fallback discovered nine skills in Vercel's public repository and
installed a two-file pack into a disposable project in the disabled state.

The signed candidate used Arcvane Labs' public demo over HTTPS with fictional
data. The first consent callback exposed a dropped issuer field. Bimax now
passes the provider's callback issuer to the SDK for RFC 9207 validation.
The corrected bundle completed PKCE sign-in and discovered eight tools. The
project registered them after approval and withdrew them on disconnect. The
19 focused regression tests also covered mismatched issuer rejection before
token exchange and fixture token refresh.

The installed arm64 bundle passed strict signature and package verification.
The swap kept the previous bundle and preserved the encrypted account session
and saved conversation files byte for byte. The bundle scan checked 101
app-owned text assets. Two URL-password matches were existing sample URLs.
Bun's source comments pointing to an external dependency checkout were removed.

The installed app showed 30 MCP Registry entries and pagination. Skills
loaded the public catalogs and previewed all nine files in Vercel's
`react-view-transitions` skill. A third-party pack showed the compatibility
error for unsupported links, paths or file sizes. Installed showed the
disposable project's disabled MCP server and available skill. Updates
completed a refresh and showed no updates for that project. The two-size
renderer test again passed all 17 Settings pages.

The refreshed cards passed the Settings journey at 720 × 480 and 1180 × 800.
The test covered one- and two-column layouts, keyboard disclosure, loaded
artwork and the local fallback. The live first Registry page in the Electron
runtime had 30 entries, eight eligible icon sources and five accepted images.
The signed local update preserved 271 account and conversation files across
the swap. Native Settings showed publisher artwork and fallback icons in MCP
Servers, Skills discovery, Installed and the Updates empty state.

[MCP Registry API](https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/api/official-registry-api.md) ·
[SDK migration](https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2) ·
[Agent Skills specification](https://agentskills.io/specification) ·
[Vercel Skills tooling](https://github.com/vercel-labs/skills) ·
[GitHub repository contents](https://docs.github.com/en/rest/repos/contents) ·
[Hosted MCP demo](https://arcvanelabs.com/demos/agent-bridge) ·
[RFC 9207](https://www.rfc-editor.org/rfc/rfc9207.html).
