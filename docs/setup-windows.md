# Windows setup

Setup on Windows for the TradingView ↔ Claude MCP connection and the bot.

## 1. Install prerequisites

Open **PowerShell** and install the basics with winget:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
```

Close and reopen PowerShell, then verify:

```powershell
node --version   # should be v20 or higher
git --version
```

## 2. Clone and install

```powershell
git clone https://github.com/jackson-video-resources/claude-tradingview-mcp-trading
cd claude-tradingview-mcp-trading
npm install
```

## 3. TradingView MCP

The TradingView MCP server is configured in your Claude Code config. On Windows
the config file is at:

```
%APPDATA%\Claude\claude_desktop_config.json
```

Add (or merge) the TradingView MCP server entry from the previous video's
instructions, then fully quit and reopen Claude Code.

Verify the connection from Claude Code:

```
tv_health_check
```

You want `cdp_connected: true`. If it is false:
- Make sure TradingView is open in a Chromium-based browser.
- Make sure the browser was started with remote debugging enabled (per the
  previous video).
- Restart the browser, then re-run `tv_health_check`.

## 4. Railway CLI

```powershell
npm install -g @railway/cli
railway --version
railway login
```

Then continue from **Step 5** of the onboarding prompt.
