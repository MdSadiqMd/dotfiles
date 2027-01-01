// Stands in for T3: one window of its own holding <webview> tabs, each with a debugger already attached.
const { app, BrowserWindow, protocol } = require("electron");
const readline = require("node:readline");

if (process.env.TEST_PROFILE) app.setPath("userData", process.env.TEST_PROFILE);
protocol.registerSchemesAsPrivileged([{ scheme: "t3code", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const tabs = [];

app.whenReady().then(async () => {
  protocol.handle("t3code", () => new Response("<!doctype html><title>T3</title><body>", { headers: { "Content-Type": "text/html" } }));
  const window = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: { webviewTag: true, backgroundThrottling: false } });
  window.webContents.on("did-attach-webview", (_event, tab) => {
    tab.debugger.attach("1.3");
    tab.debugger.sendCommand("Network.enable");
    tab.debugger.sendCommand("Page.enable");
    // Like T3, answers page dialogs itself.
    tab.debugger.on("message", (_message, method) => {
      if (method === "Page.javascriptDialogOpening") tab.debugger.sendCommand("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
    });
    tab.setWindowOpenHandler(() => ({ action: "allow", overrideBrowserWindowOptions: { show: false } }));
    tab.session.on("will-download", (_download, item) => item.setSavePath(require("node:path").join(app.getPath("userData"), item.getFilename())));
    tabs.push(tab);
  });
  await window.loadURL("t3code://app/");

  async function openTab({ url }) {
    const index = tabs.length;
    await window.webContents.executeJavaScript(`{ const tab = document.createElement("webview"); tab.src = ${JSON.stringify(url)};
        tab.setAttribute("allowpopups", ""); tab.style = "display:flex;width:900px;height:600px"; document.body.append(tab); }`);
    while (tabs.length === index) await new Promise((resolve) => setTimeout(resolve, 10));
    return index;
  }

  let lastOpen = Promise.resolve();
  const actions = {
    // One at a time, so a tab's index always matches its place in the window.
    open: (options) => (lastOpen = lastOpen.then(() => openTab(options))),
    navigate: ({ tab, url }) => { tabs[tab].loadURL(url).catch(() => {}); },
    run: ({ tab, script }) => tabs[tab].executeJavaScript(script, true),
    close: ({ tab }) => window.webContents.executeJavaScript(`document.querySelectorAll("webview")[${tab}].replaceWith(document.createElement("i"))`),
    openT3Window: async () => { await new BrowserWindow({ show: false }).loadURL("t3code://app/second-window"); },
  };
  readline.createInterface({ input: process.stdin }).on("line", async (line) => {
    const { id, action, ...options } = JSON.parse(line);
    const reply = await Promise.resolve().then(() => actions[action](options)).then((result) => ({ id, result }), (error) => ({ id, error: String(error) }));
    process.stdout.write(`@${JSON.stringify(reply)}\n`);
  });
  process.stdout.write("@{\"id\":0}\n");
});
