# Linux setup

Setup on Linux for the TradingView ↔ Claude MCP connection and the bot.

## 1. Install prerequisites

Debian / Ubuntu:

```bash
sudo apt update
sudo apt install -y git curl
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
```

Verify:

```bash
node --version   # should be v20 or higher
git --version
```

## 2. Clone and install

```bash
git clone https://github.com/jackson-video-resources/claude-tradingview-mcp-trading
cd claude-tradingview-mcp-trading
npm install
```

## 3. TradingView MCP

The TradingView MCP server is configured in your Claude Code config. On Linux
the config file is typically at:

```
~/.config/Claude/claude_desktop_config.json
```

Add (or merge) the TradingView MCP server entry from the previous video's
instructions, then fully quit and reopen Claude Code.

Verify the connection from Claude Code:

```
tv_health_check
```

You want `cdp_connected: true`. If it is false:
- Make sure TradingView is open in a Chromium-based browser.
- Launch the browser with remote debugging, e.g.:
  ```bash
  google-chrome --remote-debugging-port=9222
  ```
- Re-run `tv_health_check`.

## 4. Railway CLI

```bash
npm install -g @railway/cli
railway --version
railway login
```

Then continue from **Step 5** of the onboarding prompt.
