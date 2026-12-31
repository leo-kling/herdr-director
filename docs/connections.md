# Connections: let your agents use your tools

A dev needs to know which columns a table really has, and you do not want to paste a password in the chat. Add a connection: your agents can then use the tool, and the password stays out of the conversation.

Go to **Settings → Connections**. What you add there works in every project.

## What you can connect

| Tool | What you need |
| --- | --- |
| **Postgres** | Host, database, user and password |
| **n8n** | Its address and an API key. An MCP access token too, to start runs. The n8n that Director installs is connected for you. See [Workflows](workflows.md) |
| **Linear** | An API key |
| **MCP server** | Its address and a token, or a command to run on this computer |
| **HTTP API** | Its address, and the header it expects |

MCP is a common way for agents to use an outside tool. Each form except HTTP API has **Where to find these**, a link to the tool's own site. For Postgres and an MCP server, ask whoever runs it for the password or the token.

These connections are for your agents. A step of a workflow that reads Linear or Postgres itself uses a credential you add in n8n: the
[ready-made examples](workflows.md#the-ready-made-examples) say which one.

To let people or other agents write to your project from Discord, Slack or Telegram, see [A2A](a2a.md).

## Your first connection, from start to end

You want your agents to read the database of `acme-shop`.

1. If you can, create a database user that can only read. This is the safest limit, because the database applies it.
2. Go to **Settings → Connections** and press **Add** beside **Postgres**. If you already have a connection, press **Add connection** first.
3. Fill in the host, the database, the user and the password. The port is `5432` unless yours differs.
4. Leave **Allow changes** off. Every query then runs in a read-only transaction.
5. Press **Save and check**. Director connects once and says **Works**, or what is wrong.
6. Ask the lead, the agent you talk to: "Which columns does the orders table have?"

If you turn on **Allow changes**, the agents can modify and delete data. Do it for a test database, not for production.

Only Postgres has this switch. For the other tools, the key decides: choose one that can only read when you can.

## What never happens without you

- **Nothing is connected by itself.** **Already on this computer** lists the MCP servers of Claude Code and Codex. Director does not use one until you press **Copy to Director**. If the command or address changed since you opened the list, open it again before copying.
- **Put a key in its own field.** Director refuses addresses and commands that look like they contain one.
- **A saved secret is never shown again.** You can replace it. Director hides it even when a service repeats it in an error.
- **The lead asks before it changes something outside**, unless you asked for that change. This is an instruction it follows, not a lock. The real limit is what the key or the user is allowed to do.

Secrets are kept in your login Keychain on macOS, and in private files on other systems. They are never in the project.

What a tool answers is sent to the agent that asked, so to its provider. Do not connect data that must not leave your computer.

## Turn off, change or remove

- The switch turns a connection off. It says **Off · nothing can use it**.
- Click a connection to edit it. If you change servers, enter the secrets for the new server.
- **Check** tries it again, **Check all** tries them all. One that is off, or that misses something, has no **Check**: its line says why.
- **Remove** deletes it, with its secret, after you confirm.

## What does not work yet

- An MCP server that asks you to sign in with a browser. Only a token works.
- A server that needs several headers.
- An address in plain `http`, except on this computer or your private network.

Not tried for real: Linear with a real account (we used a stand-in for its server), and Linux.

## If something goes wrong

- **"Needs …"** names what is missing in the form. If a copied MCP server does not need a variable, remove its row and press **Save**.
- **A red line** gives the reason of the failure. A wrong password and a closed network are the most common.
- **"The server stopped before it answered."** An MCP server that has private variables gives no more, so that none of them is saved with the reason. Run its command in a terminal to read it.
- **Postgres refuses the encryption.** Ask who runs it. **Off** is accepted only for this computer or a private network.

Next: [A2A](a2a.md), to answer people on Discord, Slack or Telegram.
