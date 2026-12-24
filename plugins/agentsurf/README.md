# agentsurf plugin

Gives your agent a browser: one tool, `web`, that runs a short program such as
`open('example.com'); click('Pricing'); find('per month')` and answers in a few hundred tokens.

Install it in Claude Code: `/plugin install agentsurf --marketplace mh-anwar/agentsurf`

It starts the server with `npx -y agentsurf mcp`, so Node 22.15 or newer has to be installed. The first start downloads the
package; later ones use npm's copy. Chrome is used when a page needs it and is optional. The plugin sends nothing anywhere
except to the sites your agent opens. Sessions (cookies, open pages) are kept in `~/.agentsurf`.

The skill in `skills/agentsurf` is for agents that work through the shell: the same programs with `npx -y agentsurf run`.

Source, full guide and issues: https://github.com/mh-anwar/agentsurf
