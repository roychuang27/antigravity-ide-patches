'use strict';

const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const vscode = require('vscode');
const { getOverlayInjectionSnippet } = require('./overlay.js');

const CONVERSATION_PANEL_TYPE = 'antigravity.conversationTab';
const SAVED_TABS_KEY = 'antigravity.nativeTabs.savedTabs';

let isDeactivating = false;
let activePersistTimer = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function truncateTitle(title, maxLen = 40) {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'Antigravity Chat';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function formatRelativeTime(isoString) {
  if (!isoString) return '';
  const ts = Date.parse(isoString);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function httpJsonPost(urlStr, bodyObj, headers = {}, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlStr);
    } catch (err) {
      reject(err);
      return;
    }

    const payload = JSON.stringify(bodyObj ?? {});
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      {
        method: 'POST',
        agent: false,
        rejectUnauthorized: false,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(raw ? JSON.parse(raw) : {});
            } catch (parseErr) {
              reject(new Error(`Invalid JSON from ${url.pathname}: ${parseErr.message}`));
            }
          } else {
            reject(new Error(`HTTP ${res.statusCode} from ${url.pathname}: ${raw.slice(0, 200)}`));
          }
        });
      }
    );

    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timed out: ${url.pathname}`));
    });
    req.end(payload);
  });
}

function makeRpcHeaders(csrfToken) {
  const headers = { 'Connect-Protocol-Version': '1' };
  if (csrfToken) {
    headers['x-codeium-csrf-token'] = csrfToken;
    headers['x-antigravity-csrf-token'] = csrfToken;
  }
  return headers;
}

async function getTrajectoryStates(baseUrl, csrfToken) {
  const map = new Map();
  try {
    const res = await httpJsonPost(
      `${baseUrl}/exa.language_server_pb.LanguageServerService/GetAllCascadeTrajectories`,
      {},
      makeRpcHeaders(csrfToken),
      5000
    );
    const summaries = res?.trajectorySummaries || {};
    for (const [id, info] of Object.entries(summaries)) {
      const statusStr = String(info?.status || '');
      const waitingSteps = Array.isArray(info?.waitingSteps) ? info.waitingSteps : [];
      const needsPermission =
        waitingSteps.length > 0 || statusStr.toUpperCase().includes('WAITING');
      const isRunning =
        !needsPermission && statusStr.toUpperCase().includes('RUNNING');
      map.set(id, {
        needsPermission,
        isRunning,
        status: statusStr,
        summary: info?.summary || '',
        updateTime: info?.lastModifiedTime || info?.createdTime || '',
      });
    }
  } catch {
    // Optional endpoint.
  }
  return map;
}

async function listConversations(baseUrl, csrfToken, includeArchived = false) {
  const headers = makeRpcHeaders(csrfToken);
  const trajMap = await getTrajectoryStates(baseUrl, csrfToken);

  try {
    const res = await httpJsonPost(
      `${baseUrl}/product.v1.ConversationService/ListConversations`,
      { pageSize: 80, includeArchived: Boolean(includeArchived) },
      headers
    );
    if (Array.isArray(res.conversations)) {
      return res.conversations.map((c) => {
        const traj = trajMap.get(c.id);
        const runState = c.state?.runState || '';
        const needsPermission = Boolean(traj?.needsPermission);
        const isRunning =
          !needsPermission &&
          (runState === 'RUN_STATE_RUNNING' || Boolean(traj?.isRunning));
        const wsUri = c.metadata?.workspaceUri || c.annotations?.workspaceUri || '';
        let workspace = '';
        if (wsUri) {
          try {
            const p = decodeURIComponent(new URL(wsUri).pathname).replace(/\/+$/, '');
            workspace = p.split('/').pop() || '';
          } catch {
            workspace = String(wsUri).split('/').pop() || '';
          }
        }
        return {
          id: c.id,
          title: c.annotations?.title || c.state?.summary || traj?.summary || `Conversation ${String(c.id).slice(0, 8)}`,
          runState,
          needsPermission,
          isRunning,
          pinned: Boolean(c.annotations?.pinned),
          archived: Boolean(c.annotations?.archived),
          workspace,
          updateTime: c.state?.updateTime || c.metadata?.createTime || traj?.updateTime || '',
        };
      });
    }
  } catch {
    // Fall back to trajectory summaries below.
  }

  const list = Array.from(trajMap.entries()).map(([id, info]) => ({
    id,
    title: info.summary || `Conversation ${id.slice(0, 8)}`,
    runState: info.isRunning ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE',
    needsPermission: info.needsPermission,
    isRunning: info.isRunning,
    pinned: false,
    archived: false,
    workspace: '',
    updateTime: info.updateTime,
  }));
  list.sort((a, b) => (Date.parse(b.updateTime) || 0) - (Date.parse(a.updateTime) || 0));
  return list;
}

async function getConversation(baseUrl, csrfToken, conversationId) {
  try {
    const res = await httpJsonPost(
      `${baseUrl}/product.v1.ConversationService/GetConversation`,
      { conversationId },
      makeRpcHeaders(csrfToken),
      5000
    );
    return res?.conversation || res || null;
  } catch {
    return null;
  }
}

async function getConversationTitle(baseUrl, csrfToken, conversationId) {
  const conv = await getConversation(baseUrl, csrfToken, conversationId);
  return conv?.annotations?.title || conv?.state?.summary || '';
}

async function updateConversationAnnotations(baseUrl, csrfToken, conversationId, annotations) {
  return httpJsonPost(
    `${baseUrl}/product.v1.ConversationService/UpdateConversation`,
    { conversationId, annotations },
    makeRpcHeaders(csrfToken),
    8000
  );
}

async function deleteConversationRemote(baseUrl, csrfToken, conversationId) {
  return httpJsonPost(
    `${baseUrl}/product.v1.ConversationService/DeleteConversation`,
    { conversationId },
    makeRpcHeaders(csrfToken),
    8000
  );
}

async function createConversation(baseUrl, csrfToken) {
  try {
    const res = await httpJsonPost(
      `${baseUrl}/product.v1.ConversationService/CreateConversation`,
      {},
      makeRpcHeaders(csrfToken),
      8000
    );
    const conv = res?.conversation || res;
    if (conv && conv.id) {
      return {
        id: conv.id,
        title: conv.annotations?.title || conv.state?.summary || 'New Conversation',
      };
    }
  } catch {
    // Fall back to empty route.
  }
  return null;
}

/**
 * Lightweight loopback proxy used only to inject OpenCode/agy-cli keyboard flow,
 * optional hideTopBar CSS, and seasonal frost removal into HTML responses while
 * keeping Google's native bridge.js and WebSocket streams 100% intact.
 */
class AgyLocalProxy {
  constructor(output) {
    this.output = output;
    this.server = null;
    this.proxyPort = 0;
    this.targetUrl = null;
    this._startPromise = null;
  }

  async ensureStarted(baseUrl) {
    this.targetUrl = new URL(baseUrl);
    if (this.server && this.proxyPort) {
      return `http://127.0.0.1:${this.proxyPort}`;
    }
    if (this._startPromise) {
      await this._startPromise;
      return `http://127.0.0.1:${this.proxyPort}`;
    }

    this._startPromise = new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.handleHttp(req, res));
      server.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head));
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        this.server = server;
        this.proxyPort = typeof addr === 'object' && addr ? addr.port : 0;
        this.output.appendLine(`[proxy] listening on http://127.0.0.1:${this.proxyPort} -> ${this.targetUrl.origin}`);
        resolve();
      });
    });

    try {
      await this._startPromise;
    } finally {
      this._startPromise = null;
    }

    return `http://127.0.0.1:${this.proxyPort}`;
  }

  shouldInjectHtml(req) {
    if (req.method !== 'GET') return false;
    const pathOnly = (req.url || '/').split('?')[0];
    return pathOnly === '/' || pathOnly.startsWith('/c/') || pathOnly.startsWith('/plugins');
  }

  getBodyStyleSnippet() {
    const cfg = vscode.workspace.getConfiguration('antigravity');
    const parts = [];

    if (cfg.get('disableSeasonalTheme', true)) {
      parts.push('<style>[data-testid="holiday-frost-overlay"]{display:none!important;}</style>');
    }

    // Keep markdown tables aligned inside the conversation column so narrow splits
    // never push column 1 off-screen via negative translateX / 100cqw bleed math.
    parts.push(`<style id="agy-fix-md-table">
      .md-table-bleed .md-table-host[data-width-mode] {
        width: 100% !important;
        min-width: 0 !important;
        max-width: 100% !important;
        margin-left: 0 !important;
        margin-inline-start: 0 !important;
        transform: none !important;
      }
      .md-table-bleed .md-table-host[data-width-mode] .md-table-scroll {
        width: 100% !important;
        max-width: 100% !important;
        overflow-x: auto !important;
      }
    </style>`);

    if (cfg.get('hideTopBar', true)) {
      parts.push(`<style id="agy-hide-topbar">
        :root {
          --titlebar-row-height: 0px !important;
          --pane-titlebar-height: 0px !important;
          --sash-line-top: 0px !important;
          --onyx-frame: var(--background) !important;
          --shell: var(--background) !important;
          --body-background: var(--background) !important;
        }
        div:has(> .\\@container\\/titlebar),
        .\\@container\\/titlebar,
        div.absolute.left-0.top-0:has([data-testid="sidebar-toggle"]),
        div.absolute.left-0.top-0:has([data-testid="sidebar-search-button"]),
        div.absolute.right-0:has([data-testid="toggle-aux-sidebar"]) {
          height: 0px !important;
          min-height: 0px !important;
          max-height: 0px !important;
          padding-top: 0px !important;
          padding-bottom: 0px !important;
          margin-top: 0px !important;
          margin-bottom: 0px !important;
          border-width: 0px !important;
          overflow: hidden !important;
          opacity: 0 !important;
          pointer-events: none !important;
        }
        /* Completely hide inner left sidebar (all its controls now live in VS Code tab header / overlay) */
        aside:has([data-testid="sidebar-toggle"]),
        aside:has([data-testid="sidebar-search-button"]),
        aside:has(a[href="/plugins"]),
        div:has(> aside [data-testid="sidebar-search-button"]) > aside,
        div[class*="border-r"]:has([data-testid="sidebar-search-button"]),
        div[class*="w-["]:has([data-testid="sidebar-search-button"]) {
          display: none !important;
          width: 0px !important;
          min-width: 0px !important;
          max-width: 0px !important;
          overflow: hidden !important;
        }
        /* Strip outer rounded dark shell frame around conversation so it sits flat edge-to-edge */
        html, body, #root, #app {
          background-color: var(--background) !important;
          padding: 0 !important;
          margin: 0 !important;
          border: 0 !important;
        }
        [data-testid="autoscroll-viewport"] {
          border-radius: 0 !important;
        }
      </style>`);
    }

    return parts.join('');
  }

  getHeadScriptSnippet() {
    const cfg = vscode.workspace.getConfiguration('antigravity');
    const isAgyScheme = cfg.get('keybindingScheme', 'vscode') === 'agy';
    const parts = [];

    if (cfg.get('disableSeasonalTheme', true)) {
      parts.push(
        '<script>try{localStorage.setItem("jetski.seasonalTouches.enabled","false");}catch(e){}</script>'
      );
    }

    const cliFlowEnabled = cfg.get('enableCliKeyboardFlow', true);
    parts.push(`<script>(function(){
      var AGY_SCHEME_IS_AGY=${isAgyScheme ? 'true' : 'false'};
      function postCmd(cmd){
        try{window.parent.postMessage({type:"agy-native-tab-cmd",command:cmd},"*");}catch(err){}
      }
      function postOpenConv(convId){
        try{window.parent.postMessage({type:"agy-native-open-conversation",conversationId:convId},"*");}catch(err){}
      }
      function postBindConv(convId){
        try{window.parent.postMessage({type:"agy-native-bind-conversation",conversationId:convId},"*");}catch(err){}
      }
      // Enforce strict 1:1 tab <-> session binding:
      // - Untitled tab navigating to /c/<id> binds itself to <id> immediately.
      // - Bound tab attempting to navigate to /c/<otherId> stays on its session and jumps/reopens <otherId> in its own tab.
      (function(){
        function extractConvId(urlLike){
          try{
            var u=new URL(String(urlLike||""),window.location.href);
            var m=u.pathname.match(/^\\/c\\/([^/?#]+)/);
            return m?decodeURIComponent(m[1]):"";
          }catch(e){return "";}
        }
        var initialConvId=extractConvId(window.location.href);
        function wrapHistoryMethod(methodName){
          var orig=window.history[methodName];
          if(typeof orig!=="function")return;
          window.history[methodName]=function(state,title,url){
            var nextId=extractConvId(url);
            var nextPath="";
            try{nextPath=new URL(String(url||""),window.location.href).pathname;}catch(e){}
            if(initialConvId&&nextId&&nextId!==initialConvId){
              try{
                document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",keyCode:27,bubbles:true,cancelable:true}));
              }catch(e){}
              postOpenConv(nextId);
              return;
            }
            if(initialConvId&&nextPath==="/"){
              postCmd("antigravity.startNewConversation");
              return;
            }
            if(!initialConvId&&nextId){
              initialConvId=nextId;
              postBindConv(nextId);
            }
            return orig.apply(this,arguments);
          };
        }
        wrapHistoryMethod("pushState");
        wrapHistoryMethod("replaceState");
      })();
      function clickFirst(selectors){
        for(var i=0;i<selectors.length;i++){
          var btn=document.querySelector(selectors[i]);
          if(btn){btn.click();return true;}
        }
        return false;
      }
      function getComposer(){
        return document.querySelector('[data-testid="agent-input-box"] [contenteditable="true"]')
          ||document.querySelector('[contenteditable="true"][role="textbox"]');
      }
      function focusComposer(){
        var comp=getComposer();
        if(!comp)return false;
        try{comp.focus({preventScroll:true});}catch(err){}
        return true;
      }

      window.addEventListener("keydown",function(e){
        if(e.__agySynthetic||e.isComposing)return;
        var mod=(e.ctrlKey||e.metaKey)&&!e.altKey;
        var key=(e.key||"").toLowerCase();
        if((mod&&e.shiftKey&&key==="p")||e.key==="F1"){
          e.preventDefault();e.stopImmediatePropagation();
          postCmd("workbench.action.showCommands");return;
        }
        if(mod&&!e.shiftKey&&key==="p"){
          e.preventDefault();e.stopImmediatePropagation();
          postCmd("workbench.action.quickOpen");return;
        }
        if((mod&&e.shiftKey&&key==="a")||(AGY_SCHEME_IS_AGY&&mod&&!e.shiftKey&&key==="k")){
          e.preventDefault();e.stopImmediatePropagation();
          postCmd("antigravity.searchConversations");return;
        }
        if((AGY_SCHEME_IS_AGY&&mod&&e.shiftKey&&key==="o")||(!AGY_SCHEME_IS_AGY&&mod&&e.shiftKey&&key==="l")){
          e.preventDefault();e.stopImmediatePropagation();
          postCmd("antigravity.startNewConversation");return;
        }
        if((AGY_SCHEME_IS_AGY&&mod&&!e.shiftKey&&key==="i")||(!AGY_SCHEME_IS_AGY&&mod&&!e.shiftKey&&key==="l")){
          e.preventDefault();e.stopImmediatePropagation();
          postCmd("antigravity.toggleChatFocus");return;
        }
        if((AGY_SCHEME_IS_AGY&&mod&&!e.shiftKey&&key==="[")||(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&e.key==="ArrowUp")){
          e.preventDefault();e.stopImmediatePropagation();
          postCmd("antigravity.dynamic.conversation.selectPrevious");return;
        }
        if((AGY_SCHEME_IS_AGY&&mod&&!e.shiftKey&&key==="]")||(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&e.key==="ArrowDown")){
          e.preventDefault();e.stopImmediatePropagation();
          postCmd("antigravity.dynamic.conversation.selectNext");return;
        }
        if(((e.ctrlKey||e.metaKey)&&e.altKey&&!e.shiftKey&&key==="z")||(mod&&e.shiftKey&&key==="m")){
          e.preventDefault();e.stopImmediatePropagation();
          postCmd("antigravity.toggleMaximizeTab");return;
        }
        if(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&/^[1-9]$/.test(key)){
          e.preventDefault();e.stopImmediatePropagation();
          postCmd("workbench.action.openEditorAtIndex"+key);return;
        }
        if(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&key==="e"){
          e.preventDefault();e.stopImmediatePropagation();
          postCmd("antigravity.focusCodeEditor");return;
        }
        if(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&key==="c"){
          e.preventDefault();e.stopImmediatePropagation();
          focusComposer();return;
        }
        if(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&key==="m"){
          if(clickFirst(['button[aria-label^="Select model"]'])){
            e.preventDefault();e.stopImmediatePropagation();return;
          }
        }
      },true);

      function flattenOuterFrame(){
        var minH=Math.max(240,window.innerHeight*0.6);
        var nodes=document.querySelectorAll('#root div, #root main, #root section');
        for(var i=0;i<nodes.length;i++){
          var el=nodes[i];
          if(el.clientHeight<minH||el.clientWidth<180)continue;
          var cs=getComputedStyle(el);
          if(cs.borderRadius&&cs.borderRadius!=="0px"){
            el.style.setProperty("border-radius","0px","important");
          }
          if(cs.boxShadow&&cs.boxShadow!=="none"){
            el.style.setProperty("box-shadow","none","important");
          }
          var cls=typeof el.className==="string"?el.className:"";
          if(/(rounded|onyx-frame|bg-shell|border)/.test(cls)){
            el.style.setProperty("border-top-width","0px","important");
            el.style.setProperty("border-right-width","0px","important");
            el.style.setProperty("border-bottom-width","0px","important");
            el.style.setProperty("background-color","var(--background)","important");
          }
          if(el.clientHeight>=window.innerHeight-90){
            if(cs.paddingTop!=="0px"||cs.paddingBottom!=="0px"||cs.paddingRight!=="0px"||(el.clientWidth>=window.innerWidth-40&&cs.paddingLeft!=="0px")){
              el.style.setProperty("padding-top","0px","important");
              el.style.setProperty("padding-bottom","0px","important");
              el.style.setProperty("padding-right","0px","important");
              if(el.clientWidth>=window.innerWidth-40){
                el.style.setProperty("padding-left","0px","important");
              }
            }
            if(cs.marginTop!=="0px"||cs.marginBottom!=="0px"||cs.marginLeft!=="0px"||cs.marginRight!=="0px"){
              el.style.setProperty("margin","0px","important");
            }
            // Collapse empty/hidden ~36px dark titlebar strip at the very top of the Aux Pane
            var first=el.firstElementChild;
            if(first&&first.clientHeight>0&&first.clientHeight<=52&&first.getBoundingClientRect().top<=6){
              var txt=(first.textContent||"").trim();
              if(!txt&&!first.querySelector("input,textarea,[contenteditable]")){
                first.style.setProperty("display","none","important");
                first.style.setProperty("height","0px","important");
              }
            }
          }
        }
      }
      function initFlattenObserver(){
        flattenOuterFrame();
        setTimeout(flattenOuterFrame,300);
        setTimeout(flattenOuterFrame,1200);
        if(document.body){
          new MutationObserver(flattenOuterFrame).observe(document.body,{childList:true,subtree:true});
        }
      }
      if(document.readyState==="loading"){
        document.addEventListener("DOMContentLoaded",initFlattenObserver);
      }else{
        initFlattenObserver();
      }

      window.addEventListener("message",function(ev){
        if(!ev.data)return;
        if(ev.data.type==="agy-native-theme-sync"){
          var v=ev.data.vars||{};
          var isDark=ev.data.isDark!==false;
          var bg=v["--vscode-editor-background"]||(isDark?"#1e1e1e":"#ffffff");
          var fg=v["--vscode-foreground"]||v["--vscode-editor-foreground"]||(isDark?"#cccccc":"#333333");
          var st=document.getElementById("agy-native-flat-theme");
          if(!st){st=document.createElement("style");st.id="agy-native-flat-theme";(document.head||document.documentElement).appendChild(st);}
          st.textContent=":root,html,body{--background:"+bg+" !important;--body-background:"+bg+" !important;--content:"+bg+" !important;--shell:"+bg+" !important;--onyx-frame:"+bg+" !important;--sidebar:"+bg+" !important;--foreground:"+fg+" !important;}html,body{background-color:"+bg+" !important;color:"+fg+" !important;}";
          flattenOuterFrame();
          return;
        }
        if(ev.data.type!=="agy-native-tab-action")return;
        var action=ev.data.action;
        if(action==="focusComposer"){focusComposer();return;}
        if(action==="toggleModelSelector"){clickFirst(['button[aria-label^="Select model"]']);return;}
        if(action==="togglePermissionsMode"){clickFirst(['button[aria-label^="Agent permissions preset selector"]','[data-testid="internal-modes-trigger"]','button[aria-label="Select Agent"]']);return;}
        if(action==="interruptAgent"){clickFirst(['button[data-tooltip-id="input-send-button-cancel-tooltip"]']);return;}
        if(action==="forkConversation"){
          clickFirst(['button[aria-label*="Fork"]','[data-testid*="fork"]']);
          return;
        }
        var sel=null;
        if(action==="toggleAuxPane")sel='[data-testid="toggle-aux-sidebar"]';
        else if(action==="toggleBottomTerminal")sel='[data-testid="toggle-bottom-terminal-panel"]';
        else if(action==="toggleInnerSidebar")sel='[data-testid="sidebar-toggle"]';
        else if(action==="openSearch")sel='[data-testid="sidebar-search-button"]';
        if(sel){var btn=document.querySelector(sel);if(btn)btn.click();}
      });

      ${cliFlowEnabled ? `(function(){
        var LEADER_HUD_ID="agy-cli-leader-hud";
        var leaderArmed=false;
        var leaderTimer=null;
        function getPromptCard(){
          var wrap=document.querySelector('[data-testid="interaction-takeover-card"]');
          if(!wrap)return null;
          return wrap.querySelector('.no-focus-agent-input')||wrap;
        }
        function getScrollViewport(){
          return document.querySelector('[data-testid="autoscroll-viewport"]');
        }
        function isTextInputEl(el){
          if(!el||!(el instanceof Element))return false;
          var tag=el.tagName;
          if(tag==="TEXTAREA")return true;
          if(tag==="INPUT"){
            var t=(el.getAttribute("type")||"text").toLowerCase();
            return t!=="button"&&t!=="checkbox"&&t!=="radio"&&t!=="submit"&&t!=="reset";
          }
          if(el.isContentEditable)return true;
          return false;
        }
        function hasNonEmptyText(el){
          if(!el)return false;
          if(el.tagName==="INPUT"||el.tagName==="TEXTAREA")return (el.value||"").trim().length>0;
          if(el.isContentEditable)return (el.textContent||"").trim().length>0;
          return false;
        }
        function hasOpenOverlay(){
          return Boolean(document.querySelector('[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"]'));
        }
        function focusPromptCardIfIdle(){
          var card=getPromptCard();
          if(!card)return false;
          var ae=document.activeElement;
          if(ae&&card.contains(ae))return true;
          if(ae&&isTextInputEl(ae)&&hasNonEmptyText(ae))return false;
          try{card.focus({preventScroll:true});}catch(err){}
          return true;
        }
        function dispatchKeyToCard(card,origEvent){
          try{card.focus({preventScroll:true});}catch(err){}
          var cloned=new KeyboardEvent("keydown",{
            key:origEvent.key,code:origEvent.code,keyCode:origEvent.keyCode,which:origEvent.which,
            shiftKey:origEvent.shiftKey,ctrlKey:origEvent.ctrlKey,metaKey:origEvent.metaKey,altKey:origEvent.altKey,
            bubbles:true,cancelable:true
          });
          cloned.__agySynthetic=true;
          card.dispatchEvent(cloned);
        }
        function showLeaderHud(show){
          var el=document.getElementById(LEADER_HUD_ID);
          if(!show){if(el)el.remove();return;}
          if(!el){
            el=document.createElement("div");
            el.id=LEADER_HUD_ID;
            el.style.cssText="position:fixed;right:12px;bottom:12px;z-index:2147483647;padding:6px 10px;border-radius:8px;font-size:11px;font-family:var(--editor-font-family,monospace);background:var(--card,#1e1e1e);color:var(--foreground,#e0e0e0);border:1px solid var(--border,rgba(255,255,255,0.18));box-shadow:0 4px 16px rgba(0,0,0,0.35);pointer-events:none;white-space:nowrap;";
            (document.body||document.documentElement).appendChild(el);
          }
          el.textContent="Ctrl+X  n:New  l:Search  p:Plugins  m:Model  a:Mode  b:Aux  t:Term  z:Max  e:Editor  x:Stop  r:Reload";
        }
        function disarmLeader(){
          leaderArmed=false;
          if(leaderTimer){clearTimeout(leaderTimer);leaderTimer=null;}
          showLeaderHud(false);
        }
        function armLeader(){
          leaderArmed=true;
          if(leaderTimer)clearTimeout(leaderTimer);
          showLeaderHud(true);
          leaderTimer=setTimeout(disarmLeader,1800);
        }
        function handleLeaderKey(k){
          disarmLeader();
          if(k==="n"){postCmd("antigravity.startNewConversation");return true;}
          if(k==="l"||k==="k"){postCmd("antigravity.searchConversations");return true;}
          if(k==="p"){postCmd("antigravity.openPlugins");return true;}
          if(k==="r"){postCmd("antigravity.reloadActiveTab");return true;}
          if(k==="z"){postCmd("antigravity.toggleMaximizeTab");return true;}
          if(k==="e"){postCmd("antigravity.focusCodeEditor");return true;}
          if(k==="t"){postCmd("antigravity.newTerminalTab");return true;}
          if(k==="m"){return clickFirst(['button[aria-label^="Select model"]']);}
          if(k==="a"){return clickFirst(['button[aria-label^="Agent permissions preset selector"]','[data-testid="internal-modes-trigger"]','button[aria-label="Select Agent"]']);}
          if(k==="b"){return clickFirst(['[data-testid="toggle-aux-sidebar"]']);}
          if(k==="x"){return clickFirst(['button[data-tooltip-id="input-send-button-cancel-tooltip"]']);}
          return false;
        }
        window.addEventListener("keydown",function(e){
          if(e.__agySynthetic||e.isComposing)return;
          var key=e.key||"";
          var low=key.toLowerCase();
          var noMod=!e.ctrlKey&&!e.metaKey&&!e.altKey;
          var ctrlOnly=(e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey;

          if(leaderArmed){
            if(low==="control"||low==="meta"||low==="shift"||low==="alt")return;
            e.preventDefault();e.stopImmediatePropagation();
            if(key==="Escape"){disarmLeader();return;}
            handleLeaderKey(low);
            return;
          }
          if(ctrlOnly&&low==="x"){
            var selText=(window.getSelection&&window.getSelection().toString())||"";
            var targetInput=isTextInputEl(e.target);
            if(!selText&&(!targetInput||!hasNonEmptyText(e.target))){
              e.preventDefault();e.stopImmediatePropagation();
              armLeader();return;
            }
          }

          var card=getPromptCard();
          if(card){
            var inWriteIn=e.target instanceof Element&&Boolean(e.target.closest('[data-testid="ask-question-writein"]'));
            if(!inWriteIn){
              var isPromptNavKey=
                (noMod&&!e.shiftKey&&(/^[1-9]$/.test(key)||key==="ArrowUp"||key==="ArrowDown"||key==="ArrowLeft"||key==="ArrowRight"||key==="Enter"||key==="Escape"));
              if(isPromptNavKey){
                var typingElsewhere=isTextInputEl(e.target)&&!card.contains(e.target)&&hasNonEmptyText(e.target);
                if(!typingElsewhere){
                  var onSkipBtn=e.target instanceof Element&&Boolean(e.target.closest('[data-testid="interaction-skip-button"]'));
                  var needsRedirect=!card.contains(e.target)||(onSkipBtn&&key!=="Enter"&&key!=="Escape");
                  if(needsRedirect){
                    e.preventDefault();e.stopImmediatePropagation();
                    dispatchKeyToCard(card,e);return;
                  }
                }
              }
            }
          }

          if(key==="Tab"&&e.shiftKey&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!hasOpenOverlay()&&!card){
            if(clickFirst(['button[aria-label^="Agent permissions preset selector"]','[data-testid="internal-modes-trigger"]','button[aria-label="Select Agent"]'])){
              e.preventDefault();e.stopImmediatePropagation();return;
            }
          }

          if(ctrlOnly&&(key==="/"||e.code==="Slash")){
            if(clickFirst(['button[aria-label^="Select model"]'])){
              e.preventDefault();e.stopImmediatePropagation();return;
            }
          }

          if(key==="Escape"&&noMod&&!e.shiftKey&&!card&&!hasOpenOverlay()){
            var cancelBtn=document.querySelector('button[data-tooltip-id="input-send-button-cancel-tooltip"]');
            if(cancelBtn){
              e.preventDefault();e.stopImmediatePropagation();
              cancelBtn.click();return;
            }
            if(isTextInputEl(e.target)&&!hasNonEmptyText(e.target)){
              e.preventDefault();
              try{e.target.blur();}catch(err){}
              return;
            }
          }

          if(noMod&&!e.shiftKey&&!hasOpenOverlay()){
            var vp=getScrollViewport();
            if(vp){
              if(key==="PageUp"||key==="PageDown"){
                e.preventDefault();e.stopImmediatePropagation();
                var step=Math.max(vp.clientHeight*0.85,120);
                vp.scrollBy({top:key==="PageUp"?-step:step,behavior:e.repeat?"auto":"smooth"});
                return;
              }
              if((key==="Home"||key==="End")&&(!isTextInputEl(e.target)||!hasNonEmptyText(e.target))){
                e.preventDefault();e.stopImmediatePropagation();
                vp.scrollTo({top:key==="Home"?0:vp.scrollHeight,behavior:e.repeat?"auto":"smooth"});
                return;
              }
            }
          }

          if(noMod&&!e.shiftKey&&!card&&!hasOpenOverlay()&&!isTextInputEl(e.target)){
            if(low==="j"||low==="k"){
              var vp2=getScrollViewport();
              if(vp2){e.preventDefault();vp2.scrollBy({top:low==="j"?120:-120,behavior:"auto"});return;}
            }
            if(low==="i"){
              if(focusComposer()){e.preventDefault();return;}
            }
          }
        },true);

        window.addEventListener("focus",function(){setTimeout(focusPromptCardIfIdle,30);});
        document.addEventListener("visibilitychange",function(){if(!document.hidden)setTimeout(focusPromptCardIfIdle,30);});
        var lastPromptPresent=false;
        function checkPromptMount(){
          var present=Boolean(getPromptCard());
          if(present&&!lastPromptPresent){
            setTimeout(focusPromptCardIfIdle,30);
            setTimeout(focusPromptCardIfIdle,150);
          }
          lastPromptPresent=present;
        }
        document.addEventListener("DOMContentLoaded",function(){
          checkPromptMount();
          if(document.body){
            new MutationObserver(checkPromptMount).observe(document.body,{childList:true,subtree:true});
          }
        });
      })();` : ''}
      try{window.parent.postMessage({type:"agy-native-theme-request"},"*");}catch(e){}
      document.addEventListener("DOMContentLoaded",function(){
        try{window.parent.postMessage({type:"agy-native-theme-request"},"*");}catch(e){}
      });
    })();</script>`);

    return parts.join('');
  }

  handleHttp(req, res) {
    if (!this.targetUrl) {
      res.writeHead(502);
      res.end('Antigravity server not configured');
      return;
    }

    const inject = this.shouldInjectHtml(req);
    const headers = { ...req.headers };
    headers.host = this.targetUrl.host;
    if (headers.origin) headers.origin = this.targetUrl.origin;
    if (headers.referer) {
      try {
        const ref = new URL(headers.referer);
        headers.referer = `${this.targetUrl.origin}${ref.pathname}${ref.search}`;
      } catch {
        delete headers.referer;
      }
    }
    if (inject) delete headers['accept-encoding'];

    const lib = this.targetUrl.protocol === 'https:' ? https : http;
    const proxyReq = lib.request(
      {
        hostname: this.targetUrl.hostname,
        port: this.targetUrl.port,
        path: req.url,
        method: req.method,
        headers,
        agent: false,
        rejectUnauthorized: false,
      },
      (proxyRes) => {
        const contentType = String(proxyRes.headers['content-type'] || '');
        if (inject && contentType.includes('text/html')) {
          const chunks = [];
          proxyRes.on('data', (c) => chunks.push(c));
          proxyRes.on('end', () => {
            let html = Buffer.concat(chunks).toString('utf8');
            const headScript = this.getHeadScriptSnippet();
            const bodyStyle = this.getBodyStyleSnippet();
            if (headScript) {
              if (html.includes('<head>')) {
                html = html.replace('<head>', () => `<head>${headScript}`);
              } else {
                html = `${headScript}${html}`;
              }
            }
            if (bodyStyle) {
              if (html.includes('</body>')) {
                html = html.replace('</body>', () => `${bodyStyle}</body>`);
              } else {
                html = `${html}${bodyStyle}`;
              }
            }
            const outHeaders = { ...proxyRes.headers };
            delete outHeaders['content-length'];
            delete outHeaders['content-encoding'];
            delete outHeaders['transfer-encoding'];
            delete outHeaders['content-security-policy'];
            delete outHeaders['content-security-policy-report-only'];
            outHeaders['content-length'] = Buffer.byteLength(html, 'utf8');
            res.writeHead(proxyRes.statusCode || 200, outHeaders);
            res.end(html);
          });
          return;
        }

        res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
        proxyRes.pipe(res);
      }
    );

    proxyReq.on('error', (err) => {
      if (!res.headersSent) res.writeHead(502);
      res.end(`Proxy error: ${err.message}`);
    });
    req.pipe(proxyReq);
  }

  handleUpgrade(req, socket, head) {
    if (!this.targetUrl) {
      socket.destroy();
      return;
    }

    const targetPort = Number(this.targetUrl.port) || (this.targetUrl.protocol === 'https:' ? 443 : 80);
    const onConnect = () => {
      const headerLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        let val = req.rawHeaders[i + 1];
        const lower = key.toLowerCase();
        if (lower === 'host') val = this.targetUrl.host;
        else if (lower === 'origin') val = this.targetUrl.origin;
        headerLines.push(`${key}: ${val}`);
      }
      upstream.write(`${headerLines.join('\r\n')}\r\n\r\n`);
      if (head && head.length > 0) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    };
    const upstream =
      this.targetUrl.protocol === 'https:'
        ? tls.connect({ host: this.targetUrl.hostname, port: targetPort, rejectUnauthorized: false }, onConnect)
        : net.connect(targetPort, this.targetUrl.hostname, onConnect);

    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  }

  dispose() {
    this._startPromise = null;
    if (this.server) {
      this.server.close();
      this.server = null;
      this.proxyPort = 0;
    }
  }
}

// Load original Antigravity bundle.
const origExt = require('./extension.orig.js');

async function activate(context) {
  isDeactivating = false;
  const output = vscode.window.createOutputChannel('Antigravity Native Tabs');
  const proxy = new AgyLocalProxy(output);
  context.subscriptions.push(output, proxy);

  let origExports = null;
  let capturedChatProvider = null;
  let capturedRenderer = null;
  let capturedApiImpl = null;
  let capturedDelegate = null;

  let resolveRendererReady = null;
  const rendererReadyPromise = new Promise((resolve) => {
    resolveRendererReady = resolve;
  });

  const conversationWebviews = new WeakSet();
  const proxiedWebviews = new WeakSet();
  const pendingWebviewStates = new WeakMap();
  const readyShellWebviews = new WeakSet();
  const pendingTabActions = new WeakMap();

  /** @type {Map<string, { panel: vscode.WebviewPanel, conversationId: string, title: string, status: string, titleTimer?: NodeJS.Timeout, overlayReady: boolean, pendingOverlayOpen: boolean }>} */
  const openTabs = new Map();
  const deserializingPromises = new Set();
  let untitledCounter = 0;
  let activePanelEntry = null;
  let lastActivePanelEntry = null;
  let lastCodeEditorColumn = vscode.window.activeTextEditor?.viewColumn || null;
  let restoredAnyTab = false;
  let restoringSavedTabs = false;
  let startupRestoreCompleted = false;

  const getServerInfo = async (timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const cfgUrl = vscode.workspace.getConfiguration('antigravity').get('serverUrl', '').trim();
      const cachedUrl = capturedRenderer?.cachedServerInfo?.effectiveUrl;
      const port = origExports?.port || origExports?.client?.port;
      const csrfToken = origExports?.csrfToken || origExports?.client?.csrfToken || '';
      if (cfgUrl) return { baseUrl: cfgUrl.replace(/\/+$/, ''), csrfToken };
      if (port) return { baseUrl: `http://127.0.0.1:${port}`, csrfToken };
      if (cachedUrl) return { baseUrl: String(cachedUrl).replace(/\/+$/, ''), csrfToken };
      await sleep(200);
    }
    throw new Error('Antigravity language server port is not ready yet.');
  };

  const tabIcons = {
    idle: vscode.Uri.joinPath(context.extensionUri, 'img', 'tabs', 'chat-idle.svg'),
    running: vscode.Uri.joinPath(context.extensionUri, 'img', 'tabs', 'chat-running.svg'),
    permission: vscode.Uri.joinPath(context.extensionUri, 'img', 'tabs', 'chat-permission.svg'),
    done: vscode.Uri.joinPath(context.extensionUri, 'img', 'tabs', 'chat-done.svg'),
  };

  const applyTabAppearance = (entry) => {
    const baseTitle = truncateTitle(entry.title || 'Antigravity Chat');
    let prefix = '';
    if (entry.status === 'permission') prefix = '⚠ ';
    else if (entry.status === 'running') prefix = '✦ ';
    else if (entry.status === 'done') prefix = '✓ ';
    entry.panel.title = `${prefix}${baseTitle}`;
    entry.panel.iconPath = tabIcons[entry.status] || tabIcons.idle;
  };

  let pickStatusItem = null;
  let newStatusItem = null;

  const isConversationTab = (tab) =>
    tab?.input instanceof vscode.TabInputWebview &&
    typeof tab.input.viewType === 'string' &&
    tab.input.viewType.endsWith(CONVERSATION_PANEL_TYPE);

  const stripStatusPrefix = (label) => String(label || '').replace(/^[⚠✦✓]\s+/, '');

  const flushPersistOpenTabs = () => {
    if (isDeactivating || restoringSavedTabs || !startupRestoreCompleted) return;
    const entries = Array.from(openTabs.values()).filter((e) => Boolean(e.conversationId));
    const prevSaved = context.workspaceState.get(SAVED_TABS_KEY, []);
    const prevList = Array.isArray(prevSaved) ? prevSaved : [];
    const ordered = [];
    const seen = new Set();

    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        if (isConversationTab(tab)) {
          const match = entries.find(
            (e) =>
              !seen.has(e.conversationId) &&
              e.panel.viewColumn === group.viewColumn &&
              e.panel.title === tab.label
          );
          if (match) {
            seen.add(match.conversationId);
            ordered.push({
              conversationId: match.conversationId,
              title: match.title || 'Antigravity Chat',
              viewColumn: match.panel.viewColumn || vscode.ViewColumn.One,
              active: Boolean(match.panel.active),
            });
            continue;
          }
          // Preserve sleeping (not-yet-deserialized background) conversation tabs from prevSaved.
          const cleanLabel = truncateTitle(stripStatusPrefix(tab.label));
          const sleepingMatch =
            prevList.find(
              (s) =>
                s?.conversationId &&
                !seen.has(s.conversationId) &&
                !openTabs.has(s.conversationId) &&
                truncateTitle(s.title || '') === cleanLabel &&
                (s.viewColumn || vscode.ViewColumn.One) === group.viewColumn
            ) ||
            prevList.find(
              (s) =>
                s?.conversationId &&
                !seen.has(s.conversationId) &&
                !openTabs.has(s.conversationId) &&
                truncateTitle(s.title || '') === cleanLabel
            ) ||
            prevList.find(
              (s) =>
                s?.conversationId &&
                !seen.has(s.conversationId) &&
                !openTabs.has(s.conversationId) &&
                (s.viewColumn || vscode.ViewColumn.One) === group.viewColumn
            );
          if (sleepingMatch) {
            seen.add(sleepingMatch.conversationId);
            ordered.push({
              conversationId: sleepingMatch.conversationId,
              title: sleepingMatch.title || stripStatusPrefix(tab.label) || 'Antigravity Chat',
              viewColumn: group.viewColumn || vscode.ViewColumn.One,
              active: Boolean(tab.isActive),
            });
          }
        }
      }
    }

    for (const e of entries) {
      if (!seen.has(e.conversationId)) {
        seen.add(e.conversationId);
        ordered.push({
          conversationId: e.conversationId,
          title: e.title || 'Antigravity Chat',
          viewColumn: e.panel.viewColumn || vscode.ViewColumn.One,
          active: Boolean(e.panel.active),
        });
      }
    }

    context.workspaceState.update(SAVED_TABS_KEY, ordered);
  };

  const persistOpenTabs = ({ immediate = false } = {}) => {
    if (isDeactivating || restoringSavedTabs || !startupRestoreCompleted) return;
    if (activePersistTimer) {
      clearTimeout(activePersistTimer);
      activePersistTimer = null;
    }
    if (immediate) {
      flushPersistOpenTabs();
      return;
    }
    // Debounce removals/disposals so VS Code's shutdown panel-teardown cannot wipe saved tabs before deactivate().
    activePersistTimer = setTimeout(() => {
      activePersistTimer = null;
      flushPersistOpenTabs();
    }, 350);
  };

  const ensureProxyReady = async (explicitBaseUrl = '') => {
    const cfg = vscode.workspace.getConfiguration('antigravity');
    const needsProxy =
      cfg.get('enableCliKeyboardFlow', true) ||
      cfg.get('hideTopBar', true) ||
      cfg.get('disableSeasonalTheme', true);
    if (!needsProxy) return;
    try {
      const baseUrl = explicitBaseUrl || (await getServerInfo(15000)).baseUrl;
      await proxy.ensureStarted(baseUrl);
    } catch (err) {
      output.appendLine(`[proxy] pre-start skipped: ${err.message}`);
    }
  };

  const safePostAction = (panel, action) => {
    if (readyShellWebviews.has(panel.webview)) {
      panel.webview.postMessage({ type: 'agy-native-tab-action', action });
    } else {
      const q = pendingTabActions.get(panel.webview) || [];
      q.push(action);
      pendingTabActions.set(panel.webview, q);
    }
  };

  const renderNativeTab = async (panel, conversationId, title) => {
    if (!capturedRenderer) {
      await Promise.race([rendererReadyPromise, sleep(15000)]);
    }
    if (!capturedRenderer) {
      throw new Error('Antigravity WebviewRenderer not ready yet.');
    }
    conversationWebviews.add(panel.webview);
    proxiedWebviews.add(panel.webview);
    readyShellWebviews.delete(panel.webview);
    pendingWebviewStates.set(panel.webview, {
      conversationId: conversationId || '',
      title: title || panel.title || 'Antigravity Chat',
    });
    const entry = Array.from(openTabs.values()).find((e) => e.panel === panel);
    if (entry) entry.overlayReady = false;

    await ensureProxyReady();
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [context.extensionUri],
    };
    const targetRoute = conversationId ? `c/${encodeURIComponent(conversationId)}` : '';
    await capturedRenderer.renderJetskiIframe(panel, {
      targetRoute,
      type: 'main',
      location: 'sideBar',
      extraParams: '&defaultSidebarCollapsed=true',
    });
  };

  let closeAuxTimer = null;
  const enforceSidePanelClosedOnce = () => {
    if (closeAuxTimer) return;
    closeAuxTimer = setTimeout(() => {
      closeAuxTimer = null;
      vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar').then(undefined, () => {});
    }, 120);
  };

  let pluginsPanel = null;
  const renderPluginsPanel = async (panel) => {
    if (!capturedRenderer) {
      await Promise.race([rendererReadyPromise, sleep(15000)]);
    }
    if (!capturedRenderer) {
      throw new Error('Antigravity renderer is not ready yet.');
    }
    proxiedWebviews.add(panel.webview);
    await ensureProxyReady();
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [context.extensionUri],
    };
    await capturedRenderer.renderJetskiIframe(panel, {
      targetRoute: 'plugins',
      type: 'settings',
      location: 'sideBar',
      extraParams: '&defaultSidebarCollapsed=true',
    });
  };

  const wirePluginsPanel = (panel) => {
    pluginsPanel = panel;
    panel.iconPath = new vscode.ThemeIcon('plug');
    panel.webview.onDidReceiveMessage((msg) => {
      if (
        msg &&
        typeof msg === 'object' &&
        msg.type === 'agy-native-tab-cmd' &&
        typeof msg.command === 'string' &&
        ALLOWED_IFRAME_COMMANDS.has(msg.command)
      ) {
        vscode.commands.executeCommand(msg.command);
      }
    });
    panel.onDidDispose(() => {
      if (pluginsPanel === panel) pluginsPanel = null;
    });
  };

  const openPluginsTabCmd = async () => {
    if (pluginsPanel) {
      pluginsPanel.reveal(pluginsPanel.viewColumn || vscode.ViewColumn.Active, false);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'antigravity.pluginsTab',
      'Antigravity Plugins',
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri],
      }
    );
    wirePluginsPanel(panel);
    try {
      await renderPluginsPanel(panel);
    } catch (err) {
      output.appendLine(`[openPluginsTab] failed: ${err.message}`);
      vscode.window.showErrorMessage(`Failed to open Antigravity Plugins: ${err.message}`);
    }
  };

  const toggleTopBarCmd = async () => {
    const cfg = vscode.workspace.getConfiguration('antigravity');
    const hidden = cfg.get('hideTopBar', true);
    await cfg.update('hideTopBar', !hidden, vscode.ConfigurationTarget.Global);
    if (activePanelEntry) {
      await reloadActiveTabCmd();
    }
  };

  const ALLOWED_IFRAME_COMMANDS = new Set([
    'workbench.action.showCommands',
    'workbench.action.quickOpen',
    'workbench.action.openEditorAtIndex1',
    'workbench.action.openEditorAtIndex2',
    'workbench.action.openEditorAtIndex3',
    'workbench.action.openEditorAtIndex4',
    'workbench.action.openEditorAtIndex5',
    'workbench.action.openEditorAtIndex6',
    'workbench.action.openEditorAtIndex7',
    'workbench.action.openEditorAtIndex8',
    'workbench.action.openEditorAtIndex9',
    'antigravity.searchConversations',
    'antigravity.startNewConversation',
    'antigravity.toggleChatFocus',
    'antigravity.dynamic.conversation.selectPrevious',
    'antigravity.dynamic.conversation.selectNext',
    'antigravity.toggleMaximizeTab',
    'antigravity.focusCodeEditor',
    'antigravity.reloadActiveTab',
    'antigravity.newTerminalTab',
    'antigravity.toggleTerminalTab',
    'antigravity.openPlugins',
  ]);

  const buildOverlayItems = async ({ query = '', includeArchived = false } = {}) => {
    const { baseUrl, csrfToken } = await getServerInfo(6000);
    const allConvs = await listConversations(baseUrl, csrfToken, includeArchived);
    const byId = new Map(allConvs.map((c) => [c.id, c]));

    const decorateBase = (c) => {
      const entry = openTabs.get(c.id);
      const status = c.needsPermission
        ? 'permission'
        : c.isRunning
          ? 'running'
          : entry?.status || 'idle';
      return {
        id: c.id,
        title: c.title,
        workspace: c.workspace || '',
        updateTime: c.updateTime || '',
        relTime: formatRelativeTime(c.updateTime),
        pinned: Boolean(c.pinned),
        archived: Boolean(c.archived),
        isOpen: Boolean(entry),
        status,
        snippet: '',
      };
    };

    const q = String(query || '').trim();
    if (!q) {
      return allConvs.map(decorateBase);
    }

    try {
      if (capturedApiImpl && typeof capturedApiImpl.searchConversations === 'function') {
        const resp = await Promise.race([
          capturedApiImpl.searchConversations(q, 50),
          sleep(2000).then(() => {
            throw new Error('RPC search timed out');
          }),
        ]);
        const arr = Array.isArray(resp) ? resp : resp?.results || resp?.conversations || [];
        if (Array.isArray(arr) && arr.length > 0) {
          return arr
            .map((r) => {
              const id = r.cascadeId || r.conversationId || r.id || '';
              const base = byId.get(id);
              const entry = openTabs.get(id);
              const title = r.title || r.summary || r.conversationTitle || base?.title || `Conversation ${String(id).slice(0, 8)}`;
              const snippet = String(
                r.snippet || r.matchedText || r.matchSnippet || r.preview || r.body || r.content || r.text || ''
              )
                .replace(/\s+/g, ' ')
                .trim();
              const ws = r.workspaceName || r.workspace || r.projectName || base?.workspace || '';
              const ts = r.lastModifiedTime || r.updateTime || r.updatedAt || base?.updateTime || '';
              const iso = typeof ts === 'number' ? new Date(ts).toISOString() : String(ts || '');
              return {
                id,
                title,
                workspace: ws,
                updateTime: iso,
                relTime: formatRelativeTime(iso),
                pinned: Boolean(base?.pinned),
                archived: Boolean(base?.archived),
                isOpen: Boolean(entry),
                status: base?.needsPermission ? 'permission' : base?.isRunning ? 'running' : entry?.status || 'idle',
                snippet,
              };
            })
            .filter((it) => Boolean(it.id));
        }
      }
    } catch (err) {
      output.appendLine(`[overlaySearch] RPC search failed: ${err.message}`);
    }

    const low = q.toLowerCase();
    return allConvs
      .filter((c) => c.title.toLowerCase().includes(low) || c.id.toLowerCase().includes(low))
      .map(decorateBase);
  };

  const openOrRevealConversation = async (targetId, knownTitle = '') => {
    if (!targetId) return ensureConversationTab({ preferBeside: false });
    const existing = openTabs.get(targetId);
    if (existing) {
      existing.panel.reveal(existing.panel.viewColumn || vscode.ViewColumn.Active, false);
      return existing;
    }
    const freshTitle =
      knownTitle ||
      (await getServerInfo(3000)
        .then(({ baseUrl, csrfToken }) => getConversationTitle(baseUrl, csrfToken, targetId))
        .catch(() => ''));

    // If this conversation already sits as a sleeping (un-deserialized) tab in tabGroups, replace it cleanly.
    let targetViewColumn = vscode.ViewColumn.Active;
    const prevSaved = context.workspaceState.get(SAVED_TABS_KEY, []);
    const savedMatch = Array.isArray(prevSaved) ? prevSaved.find((s) => s?.conversationId === targetId) : null;
    const matchTitle = truncateTitle(savedMatch?.title || freshTitle || '');
    if (matchTitle && matchTitle !== 'New Conversation' && matchTitle !== 'Antigravity Chat') {
      const liveValues = Array.from(openTabs.values());
      for (const group of vscode.window.tabGroups.all) {
        const sleepingTab = group.tabs.find(
          (tab) =>
            isConversationTab(tab) &&
            truncateTitle(stripStatusPrefix(tab.label)) === matchTitle &&
            !liveValues.some((e) => e.panel.viewColumn === group.viewColumn && e.panel.title === tab.label)
        );
        if (sleepingTab) {
          targetViewColumn = group.viewColumn || vscode.ViewColumn.Active;
          try {
            await vscode.window.tabGroups.close(sleepingTab, true);
          } catch {}
          break;
        }
      }
    }

    return openConversationInTab(targetId, freshTitle || 'Antigravity Chat', { viewColumn: targetViewColumn });
  };

  const startTitleSync = (entry) => {
    if (!entry.conversationId) return;
    if (entry.titleTimer) {
      clearInterval(entry.titleTimer);
      entry.titleTimer = undefined;
    }
    const targetId = entry.conversationId;
    let checks = 0;
    entry.titleTimer = setInterval(async () => {
      checks += 1;
      if (checks > 20 || entry.conversationId !== targetId) {
        clearInterval(entry.titleTimer);
        entry.titleTimer = undefined;
        return;
      }
      try {
        const { baseUrl, csrfToken } = await getServerInfo(3000);
        const freshTitle = await getConversationTitle(baseUrl, csrfToken, targetId);
        if (freshTitle && freshTitle !== 'New Conversation' && freshTitle !== entry.title) {
          entry.title = freshTitle;
          applyTabAppearance(entry);
          pendingWebviewStates.set(entry.panel.webview, {
            conversationId: entry.conversationId,
            title: entry.title,
          });
          if (readyShellWebviews.has(entry.panel.webview)) {
            entry.panel.webview.postMessage({
              type: 'agy-native-set-state',
              state: { conversationId: entry.conversationId, title: entry.title },
            });
          }
          persistOpenTabs({ immediate: true });
        }
      } catch {
        // Ignore transient polling errors.
      }
    }, 6000);
  };

  const wirePanel = (panel, initialKey, conversationId, title) => {
    let key = initialKey;
    const entry = {
      panel,
      conversationId: conversationId || '',
      title: title || panel.title || '',
      status: 'idle',
      titleTimer: undefined,
      overlayReady: false,
      pendingOverlayOpen: false,
    };
    conversationWebviews.add(panel.webview);
    proxiedWebviews.add(panel.webview);
    openTabs.set(key, entry);
    applyTabAppearance(entry);
    if (panel.active) {
      activePanelEntry = entry;
      lastActivePanelEntry = entry;
      if (capturedChatProvider) capturedChatProvider.view = panel;
      if (capturedApiImpl && typeof capturedApiImpl.setChatFocused === 'function') {
        capturedApiImpl.setChatFocused(true);
      }
    }
    persistOpenTabs({ immediate: Boolean(entry.conversationId) });

    const refreshOverlayOnPanel = async (query = '', includeArchived = false) => {
      try {
        const items = await buildOverlayItems({ query, includeArchived });
        if (readyShellWebviews.has(panel.webview)) {
          panel.webview.postMessage({ type: 'agy-overlay-data', query, items });
        }
      } catch (err) {
        output.appendLine(`[overlay] refresh failed: ${err.message}`);
      }
    };

    panel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'agy-overlay-ready') {
        entry.overlayReady = true;
        readyShellWebviews.add(panel.webview);
        if (entry.pendingOverlayOpen) {
          entry.pendingOverlayOpen = false;
          panel.webview.postMessage({ type: 'agy-overlay-open', items: [] });
          await refreshOverlayOnPanel('', false);
        }
        return;
      }
      if (
        msg.type === 'agy-native-tab-cmd' &&
        typeof msg.command === 'string' &&
        ALLOWED_IFRAME_COMMANDS.has(msg.command)
      ) {
        vscode.commands.executeCommand(msg.command);
      } else if (msg.type === 'agy-native-drop-uris' && Array.isArray(msg.uris) && msg.uris.length > 0) {
        const items = msg.uris
          .filter((u) => typeof u === 'string' && u.trim())
          .map((u) => ({ type: 'file', uri: u.trim() }));
        if (items.length > 0) {
          vscode.commands.executeCommand('antigravity.addContext', items).then(undefined, () => {});
        }
      } else if (
        msg.type === 'agy-native-bind-conversation' &&
        typeof msg.conversationId === 'string' &&
        msg.conversationId
      ) {
        const newId = msg.conversationId;
        if (entry.conversationId === newId) return;
        const duplicate = openTabs.get(newId);
        if (duplicate && duplicate !== entry) {
          duplicate.panel.reveal(duplicate.panel.viewColumn || vscode.ViewColumn.Active, false);
          panel.dispose();
          return;
        }
        if (openTabs.get(key) === entry) openTabs.delete(key);
        key = newId;
        entry.conversationId = newId;
        openTabs.set(key, entry);
        pendingWebviewStates.set(panel.webview, {
          conversationId: newId,
          title: entry.title || 'Antigravity Chat',
        });
        if (readyShellWebviews.has(panel.webview)) {
          panel.webview.postMessage({
            type: 'agy-native-set-state',
            state: { conversationId: newId, title: entry.title || 'Antigravity Chat' },
          });
        }
        startTitleSync(entry);
        persistOpenTabs({ immediate: true });
        try {
          const { baseUrl, csrfToken } = await getServerInfo(3000);
          const freshTitle = await getConversationTitle(baseUrl, csrfToken, newId);
          if (freshTitle && freshTitle !== 'New Conversation') {
            entry.title = freshTitle;
            applyTabAppearance(entry);
            pendingWebviewStates.set(panel.webview, { conversationId: newId, title: freshTitle });
            if (readyShellWebviews.has(panel.webview)) {
              panel.webview.postMessage({
                type: 'agy-native-set-state',
                state: { conversationId: newId, title: freshTitle },
              });
            }
            persistOpenTabs({ immediate: true });
          }
        } catch {}
      } else if (
        msg.type === 'agy-native-open-conversation' &&
        typeof msg.conversationId === 'string' &&
        msg.conversationId
      ) {
        await openOrRevealConversation(msg.conversationId);
      } else if (msg.type === 'agy-overlay-search' || msg.type === 'agy-overlay-refresh') {
        await refreshOverlayOnPanel(msg.query || '', Boolean(msg.includeArchived));
      } else if (msg.type === 'agy-overlay-open-conv' && typeof msg.conversationId === 'string') {
        await openOrRevealConversation(msg.conversationId, msg.title || 'Antigravity Chat');
      } else if (msg.type === 'agy-overlay-new-conv') {
        await newConversationTabCmd();
      } else if (msg.type === 'agy-overlay-open-plugins') {
        await openPluginsTabCmd();
      } else if (msg.type === 'agy-overlay-open-settings') {
        await vscode.commands.executeCommand('antigravity.openSettings');
      } else if (msg.type === 'agy-overlay-rename' && msg.conversationId && msg.title) {
        try {
          const { baseUrl, csrfToken } = await getServerInfo();
          await updateConversationAnnotations(baseUrl, csrfToken, msg.conversationId, { title: msg.title });
          const targetEntry = openTabs.get(msg.conversationId);
          if (targetEntry) {
            targetEntry.title = msg.title;
            applyTabAppearance(targetEntry);
            pendingWebviewStates.set(targetEntry.panel.webview, {
              conversationId: targetEntry.conversationId,
              title: msg.title,
            });
            if (readyShellWebviews.has(targetEntry.panel.webview)) {
              targetEntry.panel.webview.postMessage({
                type: 'agy-native-set-state',
                state: { conversationId: targetEntry.conversationId, title: msg.title },
              });
            }
            persistOpenTabs({ immediate: true });
          }
          await refreshOverlayOnPanel(msg.query || '', Boolean(msg.includeArchived));
        } catch (err) {
          vscode.window.showErrorMessage(`Failed to rename conversation: ${err.message}`);
        }
      } else if (msg.type === 'agy-overlay-pin' && msg.conversationId) {
        try {
          const { baseUrl, csrfToken } = await getServerInfo();
          await updateConversationAnnotations(baseUrl, csrfToken, msg.conversationId, { pinned: Boolean(msg.pinned) });
          await refreshOverlayOnPanel(msg.query || '', Boolean(msg.includeArchived));
        } catch (err) {
          vscode.window.showErrorMessage(`Failed to pin conversation: ${err.message}`);
        }
      } else if (msg.type === 'agy-overlay-archive' && msg.conversationId) {
        try {
          const { baseUrl, csrfToken } = await getServerInfo();
          await updateConversationAnnotations(baseUrl, csrfToken, msg.conversationId, { archived: Boolean(msg.archived) });
          if (msg.archived) {
            const targetEntry = openTabs.get(msg.conversationId);
            if (targetEntry && targetEntry !== entry) targetEntry.panel.dispose();
          }
          await refreshOverlayOnPanel(msg.query || '', Boolean(msg.includeArchived));
        } catch (err) {
          vscode.window.showErrorMessage(`Failed to archive conversation: ${err.message}`);
        }
      } else if (msg.type === 'agy-overlay-delete' && msg.conversationId) {
        try {
          const confirm = await vscode.window.showWarningMessage(
            `Permanently delete conversation "${msg.title || msg.conversationId}"? This cannot be undone.`,
            { modal: true },
            'Delete'
          );
          if (confirm !== 'Delete') return;
          const { baseUrl, csrfToken } = await getServerInfo();
          await deleteConversationRemote(baseUrl, csrfToken, msg.conversationId);
          const targetEntry = openTabs.get(msg.conversationId);
          if (targetEntry) targetEntry.panel.dispose();
          if (openTabs.has(key)) {
            await refreshOverlayOnPanel(msg.query || '', Boolean(msg.includeArchived));
          }
        } catch (err) {
          vscode.window.showErrorMessage(`Failed to delete conversation: ${err.message}`);
        }
      } else if (msg.type === 'agy-overlay-mark-all-read') {
        for (const tabEntry of openTabs.values()) {
          if (tabEntry.status === 'done') {
            tabEntry.status = 'idle';
            applyTabAppearance(tabEntry);
          }
        }
        await refreshOverlayOnPanel(msg.query || '', Boolean(msg.includeArchived));
      }
    });

    panel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) {
        activePanelEntry = entry;
        lastActivePanelEntry = entry;
        if (capturedChatProvider) capturedChatProvider.view = panel;
        if (capturedApiImpl && typeof capturedApiImpl.setChatFocused === 'function') {
          capturedApiImpl.setChatFocused(true);
        }
        if (entry.status === 'done') {
          entry.status = 'idle';
          applyTabAppearance(entry);
        }
      } else if (activePanelEntry === entry) {
        activePanelEntry = null;
        if (capturedApiImpl && typeof capturedApiImpl.setChatFocused === 'function') {
          capturedApiImpl.setChatFocused(false);
        }
      }
      persistOpenTabs();
    });

    if (conversationId) {
      startTitleSync(entry);
    }

    panel.onDidDispose(() => {
      if (entry.titleTimer) clearInterval(entry.titleTimer);
      if (openTabs.get(key) === entry) openTabs.delete(key);
      if (activePanelEntry === entry) {
        activePanelEntry = null;
        if (capturedApiImpl && typeof capturedApiImpl.setChatFocused === 'function') {
          capturedApiImpl.setChatFocused(false);
        }
      }
      if (lastActivePanelEntry === entry) {
        const remaining = Array.from(openTabs.values());
        lastActivePanelEntry = remaining.length > 0 ? remaining[remaining.length - 1] : null;
      }
      if (capturedApiImpl && Array.isArray(capturedApiImpl.views)) {
        const idx = capturedApiImpl.views.findIndex((v) => v.webview === panel.webview);
        if (idx > -1) {
          try {
            capturedApiImpl.views.splice(idx, 1)[0].dispose();
          } catch {}
        }
      }
      persistOpenTabs();
    });

    return entry;
  };

  const openConversationInTab = async (
    conversationId,
    title,
    { viewColumn = vscode.ViewColumn.Active, preserveFocus = false } = {}
  ) => {
    const key = conversationId || `__new_${++untitledCounter}`;
    const existing = openTabs.get(key);
    if (existing) {
      existing.panel.reveal(viewColumn, preserveFocus);
      if (title) {
        existing.title = title;
        applyTabAppearance(existing);
      }
      return existing;
    }

    const panel = vscode.window.createWebviewPanel(
      CONVERSATION_PANEL_TYPE,
      truncateTitle(title || 'New Conversation'),
      { viewColumn, preserveFocus },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri],
      }
    );

    const entry = wirePanel(panel, key, conversationId, title || 'New Conversation');
    try {
      await renderNativeTab(panel, conversationId, title || 'New Conversation');
    } catch (err) {
      output.appendLine(`[openConversationInTab] render failed: ${err.message}`);
      vscode.window.showErrorMessage(`Failed to open Antigravity conversation tab: ${err.message}`);
    }
    return entry;
  };

  const ensureConversationTab = async ({ preferBeside = false } = {}) => {
    const values = Array.from(openTabs.values());
    if (activePanelEntry && values.includes(activePanelEntry)) {
      activePanelEntry.panel.reveal(activePanelEntry.panel.viewColumn || vscode.ViewColumn.Active, false);
      return activePanelEntry;
    }
    if (lastActivePanelEntry && values.includes(lastActivePanelEntry)) {
      lastActivePanelEntry.panel.reveal(lastActivePanelEntry.panel.viewColumn || vscode.ViewColumn.Active, false);
      return lastActivePanelEntry;
    }
    if (values.length > 0) {
      values[0].panel.reveal(values[0].panel.viewColumn || vscode.ViewColumn.Active, false);
      return values[0];
    }

    const viewColumn =
      preferBeside && vscode.window.activeTextEditor ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;

    try {
      const { baseUrl, csrfToken } = await getServerInfo(10000);
      const conversations = await listConversations(baseUrl, csrfToken);
      if (conversations.length > 0) {
        return await openConversationInTab(conversations[0].id, conversations[0].title, { viewColumn });
      }
      const created = await createConversation(baseUrl, csrfToken);
      if (created) {
        return await openConversationInTab(created.id, created.title, { viewColumn });
      }
    } catch {
      // Fall through.
    }
    return await openConversationInTab('', 'New Conversation', { viewColumn });
  };

  const focusCodeEditorCmd = async () => {
    const groups = vscode.window.tabGroups.all;
    const activeChatCol = activePanelEntry?.panel.viewColumn;
    const isCodeGroup = (g) => g.tabs.some((t) => !isConversationTab(t));
    const targetGroup =
      groups.find((g) => g.viewColumn === lastCodeEditorColumn && g.viewColumn !== activeChatCol && isCodeGroup(g)) ||
      groups.find((g) => g.viewColumn !== activeChatCol && isCodeGroup(g));

    if (targetGroup) {
      const idx = groups.indexOf(targetGroup);
      const cmds = [
        'workbench.action.focusFirstEditorGroup',
        'workbench.action.focusSecondEditorGroup',
        'workbench.action.focusThirdEditorGroup',
        'workbench.action.focusFourthEditorGroup',
        'workbench.action.focusFifthEditorGroup',
        'workbench.action.focusSixthEditorGroup',
        'workbench.action.focusSeventhEditorGroup',
        'workbench.action.focusEighthEditorGroup',
      ];
      if (idx >= 0 && idx < cmds.length) {
        await vscode.commands.executeCommand(cmds[idx]);
        return;
      }
    }

    const visibleCode = vscode.window.visibleTextEditors[0];
    if (visibleCode) {
      await vscode.window.showTextDocument(visibleCode.document, {
        viewColumn: visibleCode.viewColumn,
        preserveFocus: false,
      });
      return;
    }

    await vscode.commands.executeCommand('workbench.action.focusPreviousGroup');
  };

  const newConversationTabCmd = async () => {
    try {
      const { baseUrl, csrfToken } = await getServerInfo();
      const created = await createConversation(baseUrl, csrfToken);
      if (created) {
        await openConversationInTab(created.id, created.title);
      } else {
        await openConversationInTab('', 'New Conversation');
      }
    } catch (err) {
      vscode.window.showErrorMessage(`Could not create Antigravity conversation tab: ${err.message}`);
    }
  };

  const openConversationPickerCmd = async () => {
    const entry = await ensureConversationTab({ preferBeside: false });
    if (!entry) return;
    if (!entry.overlayReady || !readyShellWebviews.has(entry.panel.webview)) {
      entry.pendingOverlayOpen = true;
      return;
    }
    entry.panel.webview.postMessage({ type: 'agy-overlay-open', items: [] });
    try {
      const items = await buildOverlayItems({ query: '', includeArchived: false });
      if (readyShellWebviews.has(entry.panel.webview)) {
        entry.panel.webview.postMessage({ type: 'agy-overlay-data', query: '', items });
      }
    } catch (err) {
      output.appendLine(`[openOverlay] initial load failed: ${err.message}`);
    }
  };

  const cycleConversationTab = (delta) => {
    const list = Array.from(openTabs.values());
    if (list.length === 0) {
      vscode.window.showInformationMessage('No Antigravity conversation tabs are open.');
      return;
    }
    const idx = activePanelEntry ? list.indexOf(activePanelEntry) : -1;
    const nextIdx = idx === -1 ? 0 : (idx + delta + list.length) % list.length;
    list[nextIdx].panel.reveal(list[nextIdx].panel.viewColumn || vscode.ViewColumn.Active);
  };

  const reloadActiveTabCmd = async () => {
    if (!activePanelEntry) {
      vscode.window.showInformationMessage('Focus an Antigravity conversation tab to reload it.');
      return;
    }
    try {
      await renderNativeTab(activePanelEntry.panel, activePanelEntry.conversationId, activePanelEntry.title);
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to reload conversation tab: ${err.message}`);
    }
  };

  const sendActionToActiveTab = (action) => {
    if (!activePanelEntry) {
      vscode.window.showInformationMessage('Focus an Antigravity conversation tab first.');
      return;
    }
    safePostAction(activePanelEntry.panel, action);
  };

  const toggleMaximizeTabCmd = async () => {
    if (!activePanelEntry || !activePanelEntry.panel.active) {
      await ensureConversationTab({ preferBeside: false });
    }
    await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
  };

  const newTerminalTabCmd = async () => {
    vscode.commands.executeCommand('workbench.action.closePanel').then(undefined, () => {});
    const term = vscode.window.createTerminal({
      location: { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
    });
    term.show(false);
  };

  const isTerminalEditorTab = (tab) =>
    Boolean(
      tab &&
        (tab.input instanceof vscode.TabInputTerminal ||
          tab.input?.constructor?.name === 'TabInputTerminal')
    );

  const toggleTerminalTabCmd = async () => {
    vscode.commands.executeCommand('workbench.action.closePanel').then(undefined, () => {});
    const activeTab = vscode.window.tabGroups.activeTabGroup?.activeTab;
    if (isTerminalEditorTab(activeTab)) {
      await focusCodeEditorCmd();
      return;
    }

    // Look for an existing terminal editor tab across all editor groups.
    for (const group of vscode.window.tabGroups.all) {
      const termTab = group.tabs.find((t) => isTerminalEditorTab(t));
      if (termTab) {
        // Prefer terminals explicitly created in an editor tab (never match a bottom-panel terminal of the same name).
        const matchingEditorTerm = vscode.window.terminals.find((t) => {
          const loc = t.creationOptions?.location;
          return (
            t.name === termTab.label &&
            typeof loc === 'object' &&
            loc !== null &&
            'viewColumn' in loc &&
            (loc.viewColumn === group.viewColumn || loc.viewColumn === vscode.ViewColumn.Active)
          );
        });
        if (matchingEditorTerm) {
          matchingEditorTerm.show(false);
          return;
        }
        const idx = vscode.window.tabGroups.all.indexOf(group);
        const cmds = [
          'workbench.action.focusFirstEditorGroup',
          'workbench.action.focusSecondEditorGroup',
          'workbench.action.focusThirdEditorGroup',
          'workbench.action.focusFourthEditorGroup',
          'workbench.action.focusFifthEditorGroup',
          'workbench.action.focusSixthEditorGroup',
          'workbench.action.focusSeventhEditorGroup',
          'workbench.action.focusEighthEditorGroup',
        ];
        if (idx >= 0 && idx < cmds.length) {
          await vscode.commands.executeCommand(cmds[idx]);
          return;
        }
      }
    }

    await newTerminalTabCmd();
  };

  let registerWebviewChain = Promise.resolve();
  let reconnectingAllTabs = false;

  const reconnectAllTabs = async () => {
    if (reconnectingAllTabs) return;
    reconnectingAllTabs = true;
    try {
      if (capturedRenderer && typeof capturedRenderer.refresh === 'function') {
        capturedRenderer.refresh();
      }
      await ensureProxyReady();
      for (const entry of Array.from(openTabs.values())) {
        try {
          await renderNativeTab(entry.panel, entry.conversationId, entry.title);
        } catch (err) {
          output.appendLine(`[reconnectAllTabs] failed for ${entry.conversationId || 'untitled'}: ${err.message}`);
        }
      }
      if (pluginsPanel) {
        try {
          await renderPluginsPanel(pluginsPanel);
        } catch (err) {
          output.appendLine(`[reconnectAllTabs] plugins reload failed: ${err.message}`);
        }
      }
    } finally {
      reconnectingAllTabs = false;
    }
  };

  // --- Patch ExtensionApiImpl & WebviewRenderer Delegate once captured ---
  const patchCapturedInternals = (chatProvider) => {
    capturedChatProvider = chatProvider;
    capturedRenderer = chatProvider?.renderer || null;
    capturedApiImpl = capturedRenderer?.apiImpl || null;
    capturedDelegate = capturedRenderer?.delegate || null;

    if (capturedRenderer && resolveRendererReady) {
      resolveRendererReady();
      resolveRendererReady = null;
    }

    output.appendLine(
      `[patch] captured chatProvider=${Boolean(capturedChatProvider)} renderer=${Boolean(capturedRenderer)} apiImpl=${Boolean(capturedApiImpl)} delegate=${Boolean(capturedDelegate)}`
    );

    // Mock ChatViewProvider sidebar methods & route backend recovery refreshes across ALL open tabs.
    if (capturedChatProvider && !capturedChatProvider.__agyPanelMocked) {
      capturedChatProvider.__agyPanelMocked = true;
      capturedChatProvider.resolveWebviewView = async () => {
        enforceSidePanelClosedOnce();
        await ensureConversationTab({ preferBeside: false });
      };
      capturedChatProvider.toggle = async () => {
        await ensureConversationTab({ preferBeside: false });
      };
      capturedChatProvider.isVisible = () =>
        Array.from(openTabs.values()).some((e) => Boolean(e.panel.visible));
      capturedChatProvider.refresh = () => {
        reconnectAllTabs().catch((err) => output.appendLine(`[refresh] failed: ${err.message}`));
      };
      capturedChatProvider.rerender = () => {
        reconnectAllTabs().catch((err) => output.appendLine(`[rerender] failed: ${err.message}`));
      };
    }

    if (capturedDelegate && typeof capturedDelegate.renderWebviewHtml === 'function' && !capturedDelegate.__agyTabPatched) {
      capturedDelegate.__agyTabPatched = true;
      const origRenderWebviewHtml = capturedDelegate.renderWebviewHtml.bind(capturedDelegate);

      // Proxy is pre-started in renderNativeTab() / renderPluginsPanel() before renderJetskiIframe(), so
      // mintBootstrapToken runs untouched against the real server and we only proxy/enhance our own tabs
      // (leaving Settings & Artifact custom editors 100% native and untouched).
      capturedDelegate.renderWebviewHtml = function patchedRenderWebviewHtml(webview, serverUrl, iframeUrl, opts) {
        const isConv = conversationWebviews.has(webview);
        const isProxied = isConv || proxiedWebviews.has(webview);
        const cfg = vscode.workspace.getConfiguration('antigravity');
        const needsProxy =
          cfg.get('enableCliKeyboardFlow', true) ||
          cfg.get('hideTopBar', true) ||
          cfg.get('disableSeasonalTheme', true);

        let finalServerUrl = serverUrl;
        let finalIframeUrl = iframeUrl;
        if (isProxied && needsProxy && serverUrl && proxy.server && proxy.proxyPort) {
          try {
            const origOrigin = new URL(serverUrl).origin;
            const proxyOrigin = `http://127.0.0.1:${proxy.proxyPort}`;
            // Keep proxy targetUrl aligned with the live server origin in case backend restarted on a new port.
            proxy.targetUrl = new URL(origOrigin);
            finalServerUrl = proxyOrigin;
            finalIframeUrl = String(iframeUrl).replace(origOrigin, proxyOrigin);
          } catch {}
        }

        const res = origRenderWebviewHtml(webview, finalServerUrl, finalIframeUrl, opts);
        if (!isProxied || typeof webview.html !== 'string') {
          return res;
        }

        const initialState = isConv ? pendingWebviewStates.get(webview) || null : null;
        const initialStateJson = initialState ? JSON.stringify(initialState).replace(/</g, '\\u003c') : 'null';

        const apiHook = `<script>(function(){
          var origAcquire = window.acquireVsCodeApi;
          if(typeof origAcquire === 'function'){
            window.acquireVsCodeApi = function(){
              if(!window.__agyVscodeApi){ window.__agyVscodeApi = origAcquire(); }
              return window.__agyVscodeApi;
            };
            try{
              var api = window.acquireVsCodeApi();
              var initState = ${initialStateJson};
              if(initState && api && typeof api.setState === 'function'){ api.setState(initState); }
            }catch(e){}
          }
        })();</script>`;

        const bridgeShim = `<script>(function(){
          var frameEl = null;
          function findFrame(){ return frameEl || (frameEl = document.querySelector('iframe')); }
          function pushThemeToFrame(){
            var f = findFrame();
            if(!f || !f.contentWindow) return;
            var style = getComputedStyle(document.documentElement);
            var vars = {};
            for(var i = 0; i < style.length; i++){
              var name = style[i];
              if(name.indexOf('--vscode-') === 0){
                var val = style.getPropertyValue(name).trim();
                if(val) vars[name] = val;
              }
            }
            var isDark = document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');
            try{ f.contentWindow.postMessage({type:'agy-native-theme-sync', isDark:isDark, vars:vars}, '*'); }catch(e){}
          }
          window.addEventListener('message', function(ev){
            if(!ev.data || typeof ev.data !== 'object') return;
            var t = ev.data.type;
            if(t === 'agy-native-theme-request'){
              ev.stopImmediatePropagation();
              pushThemeToFrame();
            } else if(t === 'agy-native-tab-cmd' || t === 'agy-native-open-conversation' || t === 'agy-native-bind-conversation'){
              ev.stopImmediatePropagation();
              try{ window.__agyVscodeApi && window.__agyVscodeApi.postMessage(ev.data); }catch(e){}
            } else if(t === 'agy-native-tab-action'){
              ev.stopImmediatePropagation();
              try{ var f = findFrame(); if(f && f.contentWindow) f.contentWindow.postMessage(ev.data, '*'); }catch(e){}
            } else if(t === 'agy-native-set-state'){
              ev.stopImmediatePropagation();
              try{ window.__agyVscodeApi && window.__agyVscodeApi.setState(ev.data.state); }catch(e){}
            }
          });
          ${isConv ? `
          document.addEventListener('dragover', function(ev){
            if(!ev.dataTransfer) return;
            var types = Array.from(ev.dataTransfer.types || []);
            if(types.indexOf('text/uri-list') !== -1 || types.indexOf('codeeditors') !== -1 || types.indexOf('Files') !== -1){
              ev.preventDefault();
              ev.dataTransfer.dropEffect = 'copy';
            }
          }, true);
          document.addEventListener('drop', function(ev){
            if(!ev.dataTransfer) return;
            var uris = [];
            try{
              var uriList = ev.dataTransfer.getData('text/uri-list');
              if(uriList){
                uriList.split(/\\r?\\n/).forEach(function(line){
                  var s = line.trim();
                  if(s && s[0] !== '#') uris.push(s);
                });
              }
            }catch(e){}
            if(uris.length === 0){
              try{
                var editorsRaw = ev.dataTransfer.getData('codeeditors');
                if(editorsRaw){
                  var arr = JSON.parse(editorsRaw);
                  if(Array.isArray(arr)){
                    arr.forEach(function(it){
                      if(it && typeof it.resource === 'string') uris.push(it.resource);
                    });
                  }
                }
              }catch(e){}
            }
            if(uris.length === 0 && ev.dataTransfer.files && ev.dataTransfer.files.length > 0){
              for(var i = 0; i < ev.dataTransfer.files.length; i++){
                var p = ev.dataTransfer.files[i].path;
                if(p) uris.push('file://' + encodeURI(p));
              }
            }
            if(uris.length > 0){
              ev.preventDefault();
              ev.stopPropagation();
              try{ window.__agyVscodeApi && window.__agyVscodeApi.postMessage({type:'agy-native-drop-uris', uris:uris}); }catch(e){}
            }
          }, true);` : ''}
          var mo = new MutationObserver(pushThemeToFrame);
          mo.observe(document.documentElement, {attributes:true, attributeFilter:['style','class']});
          mo.observe(document.body, {attributes:true, attributeFilter:['class']});
          setTimeout(pushThemeToFrame, 400);
          setTimeout(pushThemeToFrame, 1200);
        })();</script>`;

        const overlayHtml = isConv ? getOverlayInjectionSnippet() : '';
        let out = webview.html;
        if (out.includes('<head>')) out = out.replace('<head>', () => `<head>${apiHook}`);
        // Inject overlay + bridgeShim BEFORE bridge.js so stopImmediatePropagation() suppresses bridge.js "Unknown message" errors.
        const bridgeScriptMatch = out.match(/<script\s+src="[^"]*bridge\.js[^"]*"><\/script>/);
        if (bridgeScriptMatch) {
          out = out.replace(bridgeScriptMatch[0], () => `${overlayHtml}${bridgeShim}${bridgeScriptMatch[0]}`);
        } else if (out.includes('</body>')) {
          out = out.replace('</body>', () => `${overlayHtml}${bridgeShim}</body>`);
        }
        webview.html = out;

        if (isConv) {
          readyShellWebviews.add(webview);
          const queued = pendingTabActions.get(webview);
          if (queued && queued.length > 0) {
            pendingTabActions.delete(webview);
            for (const act of queued) {
              webview.postMessage({ type: 'agy-native-tab-action', action: act });
            }
          }
        }
        return res;
      };
    }

    if (capturedApiImpl && !capturedApiImpl.__agyTabPatched) {
      capturedApiImpl.__agyTabPatched = true;
      const origRegisterWebview = capturedApiImpl.registerWebview.bind(capturedApiImpl);
      const origGetMainInstance = capturedApiImpl.getMainInstance.bind(capturedApiImpl);
      const origFocusChatView = capturedApiImpl.focusChatView.bind(capturedApiImpl);
      const origSetChatFocused =
        typeof capturedApiImpl.setChatFocused === 'function'
          ? capturedApiImpl.setChatFocused.bind(capturedApiImpl)
          : null;

      // Serialize registerWebview via a Promise mutex so concurrent multi-tab restorations never corrupt this.views.
      capturedApiImpl.registerWebview = function patchedRegisterWebview(viewOrPanel, type) {
        if (type !== 'main') {
          return origRegisterWebview(viewOrPanel, type);
        }
        const task = registerWebviewChain.then(async () => {
          const otherMains = [];
          for (let i = this.views.length - 1; i >= 0; i--) {
            const v = this.views[i];
            if (v.type === 'main' && v.webview !== viewOrPanel.webview) {
              otherMains.unshift(this.views.splice(i, 1)[0]);
            }
          }
          try {
            return await origRegisterWebview(viewOrPanel, type);
          } finally {
            for (const other of otherMains) {
              if (!this.views.includes(other)) {
                this.views.push(other);
              }
            }
          }
        });
        registerWebviewChain = task.catch(() => {});
        return task;
      };

      // Prevent stale blur events from inactive chat tabs overwriting chatFocused=false when switching between chat tabs.
      if (origSetChatFocused) {
        capturedApiImpl.setChatFocused = function patchedSetChatFocused(focused) {
          if (!focused && activePanelEntry && activePanelEntry.panel.active) {
            return;
          }
          return origSetChatFocused(focused);
        };
      }

      // Multi-tab safe handleDidChangeUrl: NEVER disposeAllDiffZones() merely because a 2nd tab opened or restored.
      if (typeof capturedApiImpl.handleDidChangeUrl === 'function') {
        capturedApiImpl.handleDidChangeUrl = async function patchedHandleDidChangeUrl(instance, payload) {
          if (!instance || instance.type !== 'main' || !payload?.path) return;
          const isActiveInstance =
            !activePanelEntry || activePanelEntry.panel.webview === instance.webview;
          if (!isActiveInstance) return;
          const m = String(payload.path).match(/^\/c\/([^/?#]+)$/);
          if (m) {
            const nextId = m[1];
            const prevId = context.workspaceState.get('lastConversationId');
            context.workspaceState.update('lastConversationId', nextId);
            if (prevId !== nextId && this.onDidChangeConversationEmitter) {
              this.onDidChangeConversationEmitter.fire(nextId);
            }
          }
        };
      }

      // Multi-tab accurate desktop notification visibility check (instead of comparing against single stale lastConversationId).
      if (typeof capturedApiImpl.showBrowserNotification === 'function') {
        capturedApiImpl.showBrowserNotification = async function patchedShowBrowserNotification(req) {
          const notifId = req?.payload?.id;
          if (notifId) {
            if (this.sentNotificationIds?.has(notifId)) return {};
            if (this.sentNotificationIds) {
              this.sentNotificationIds.add(notifId);
              if (this.sentNotificationIds.size > 50) {
                const oldest = this.sentNotificationIds.values().next().value;
                if (oldest !== undefined) this.sentNotificationIds.delete(oldest);
              }
            }
          }
          const cascadeId = req?.payload?.cascadeId;
          const entry = cascadeId ? openTabs.get(cascadeId) : null;
          const isConvVisible = Boolean(entry && entry.panel.visible && entry.panel.active);
          if (vscode.window.state.focused && isConvVisible) {
            return {};
          }
          if (this.browserNotificationDelegate?.showBrowserNotification) {
            await this.browserNotificationDelegate.showBrowserNotification(req, {
              isConversationVisible: isConvVisible,
            });
          }
          return {};
        };
      }

      // Route native commands (addFileToChat, insertSnippet, toggleModelSelector, etc.) to the focused tab.
      capturedApiImpl.getMainInstance = function patchedGetMainInstance() {
        const preferred = activePanelEntry || lastActivePanelEntry;
        if (preferred) {
          const match = this.views.find((v) => v.type === 'main' && v.webview === preferred.panel.webview);
          if (match) return match;
        }
        return origGetMainInstance();
      };

      // Never try to focus the removed sidebar view; open/reveal a tab instead.
      capturedApiImpl.ensureMainInstance = async function patchedEnsureMainInstance() {
        const existing = this.getMainInstance();
        if (existing) {
          await existing.ready;
          return existing;
        }
        const entry = await ensureConversationTab({ preferBeside: true });
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
          const found = entry
            ? this.views.find((v) => v.type === 'main' && v.webview === entry.panel.webview)
            : this.getMainInstance();
          if (found) {
            await found.ready;
            return found;
          }
          await sleep(100);
        }
        throw new Error('Timed out waiting for Antigravity conversation tab to initialize.');
      };

      capturedApiImpl.focusChatView = async function patchedFocusChatView(instance) {
        const matchEntry = Array.from(openTabs.values()).find((e) => e.panel.webview === instance?.webview);
        if (matchEntry) {
          matchEntry.panel.reveal(matchEntry.panel.viewColumn || vscode.ViewColumn.Active, false);
        }
        return origFocusChatView(instance);
      };

      capturedApiImpl.closeChatView = async function patchedCloseChatView() {
        if (typeof this.setChatFocused === 'function') this.setChatFocused(false);
        await focusCodeEditorCmd();
      };

      const origOpenConversation =
        typeof capturedApiImpl.openConversation === 'function'
          ? capturedApiImpl.openConversation.bind(capturedApiImpl)
          : null;
      capturedApiImpl.openConversation = async function patchedOpenConversation(cascadeId, navPath) {
        if (cascadeId) {
          await openOrRevealConversation(cascadeId);
          return;
        }
        if (origOpenConversation) return origOpenConversation(cascadeId, navPath);
      };

      // Sync chatFocused immediately if a restored chat tab is already active on startup.
      if (activePanelEntry && activePanelEntry.panel.active && typeof capturedApiImpl.setChatFocused === 'function') {
        capturedApiImpl.setChatFocused(true);
      }
    }
  };

  // --- Hook vscode.window.registerWebviewViewProvider & vscode.commands.registerCommand BEFORE origExt.activate ---
  const origRegisterWebviewViewProvider = vscode.window.registerWebviewViewProvider;
  const origRegisterCommand = vscode.commands.registerCommand;

  const interceptedOriginals = new Map();
  const OVERRIDDEN_COMMANDS = new Set([
    'antigravity.startNewConversation',
    'antigravity.openConversation',
    'antigravity.searchConversations',
    'antigravity.panel.focus',
    'antigravity.toggleChatFocus',
    'antigravity.toggleAgent.maximize',
    'antigravity.toggleAgent.close',
    'antigravity.moveBetweenEditorAndSidebar',
    'antigravity.reconnect',
    'antigravity.resetConversation',
    'antigravity.dynamic.conversation.selectPrevious',
    'antigravity.dynamic.conversation.selectNext',
  ]);

  const focusTabAndComposer = async () => {
    const entry = await ensureConversationTab({ preferBeside: false });
    if (entry) {
      safePostAction(entry.panel, 'focusComposer');
    }
  };

  // Register WebviewPanelSerializers BEFORE awaiting origExt.activate() so VS Code never stalls waiting on v.start().
  const claimedRecoveryIds = new Set();
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(CONVERSATION_PANEL_TYPE, {
      async deserializeWebviewPanel(webviewPanel, state) {
        restoredAnyTab = true;
        const job = (async () => {
          let conversationId = typeof state?.conversationId === 'string' ? state.conversationId.trim() : '';
          let title = (typeof state?.title === 'string' && state.title) || webviewPanel.title || 'Antigravity Chat';

          // Recover legacy empty-state serialized tabs from SAVED_TABS_KEY instead of spawning blank duplicates.
          if (!conversationId) {
            const savedTabs = context.workspaceState.get(SAVED_TABS_KEY, []);
            if (Array.isArray(savedTabs) && savedTabs.length > 0) {
              const cleanPanelTitle = String(title).replace(/^[⚠✦✓]\s+/, '');
              const candidate =
                savedTabs.find(
                  (s) =>
                    s?.conversationId &&
                    !openTabs.has(s.conversationId) &&
                    !claimedRecoveryIds.has(s.conversationId) &&
                    truncateTitle(s.title || '') === truncateTitle(cleanPanelTitle)
                ) ||
                savedTabs.find(
                  (s) =>
                    s?.conversationId &&
                    !openTabs.has(s.conversationId) &&
                    !claimedRecoveryIds.has(s.conversationId) &&
                    (s.viewColumn || vscode.ViewColumn.One) === (webviewPanel.viewColumn || vscode.ViewColumn.One)
                ) ||
                savedTabs.find(
                  (s) =>
                    s?.conversationId &&
                    !openTabs.has(s.conversationId) &&
                    !claimedRecoveryIds.has(s.conversationId)
                );
              if (candidate) {
                conversationId = candidate.conversationId;
                title = candidate.title || title;
                claimedRecoveryIds.add(conversationId);
              }
            }
          }

          if (conversationId) {
            const existing = openTabs.get(conversationId);
            if (existing) {
              existing.panel.reveal(existing.panel.viewColumn || vscode.ViewColumn.Active, true);
              webviewPanel.dispose();
              return;
            }
          }

          const key = conversationId || `__restored_${++untitledCounter}`;
          wirePanel(webviewPanel, key, conversationId, title);
          try {
            await renderNativeTab(webviewPanel, conversationId, title);
          } catch (err) {
            output.appendLine(`[deserializeWebviewPanel] render failed: ${err.message}`);
          }
        })();
        deserializingPromises.add(job);
        try {
          await job;
        } finally {
          deserializingPromises.delete(job);
        }
      },
    }),
    vscode.window.registerWebviewPanelSerializer('antigravity.pluginsTab', {
      async deserializeWebviewPanel(webviewPanel) {
        wirePluginsPanel(webviewPanel);
        try {
          await renderPluginsPanel(webviewPanel);
        } catch (err) {
          output.appendLine(`[deserializePluginsTab] render failed: ${err.message}`);
        }
      },
    })
  );

  vscode.window.registerWebviewViewProvider = function hookedRegisterWebviewViewProvider(viewId, provider, options) {
    if (viewId === 'antigravity.panel') {
      patchCapturedInternals(provider);
      // Do not register a visual sidebar provider; return a no-op disposable while keeping provider mocked.
      return { dispose() {} };
    }
    return origRegisterWebviewViewProvider.call(this, viewId, provider, options);
  };

  vscode.commands.registerCommand = function hookedRegisterCommand(command, callback, thisArg) {
    if (OVERRIDDEN_COMMANDS.has(command)) {
      interceptedOriginals.set(command, thisArg ? callback.bind(thisArg) : callback);
      const wrapped = async (...args) => {
        if (command === 'antigravity.startNewConversation') return newConversationTabCmd();
        if (command === 'antigravity.openConversation') {
          const targetId = typeof args[0] === 'string' ? args[0] : args[0]?.cascadeId || args[0]?.conversationId || '';
          return openOrRevealConversation(targetId);
        }
        if (command === 'antigravity.searchConversations') return openConversationPickerCmd();
        if (command === 'antigravity.panel.focus') return focusTabAndComposer();
        if (command === 'antigravity.toggleChatFocus') {
          const mode = args[0];
          if (mode === 'close' || (activePanelEntry && activePanelEntry.panel.active)) {
            return focusCodeEditorCmd();
          }
          return focusTabAndComposer();
        }
        if (command === 'antigravity.toggleAgent.maximize') return toggleMaximizeTabCmd();
        if (command === 'antigravity.toggleAgent.close') return focusCodeEditorCmd();
        if (command === 'antigravity.moveBetweenEditorAndSidebar') return focusTabAndComposer();
        if (command === 'antigravity.reconnect') return reconnectAllTabs();
        if (command === 'antigravity.resetConversation') {
          await context.workspaceState.update('lastConversationId', undefined);
          return reconnectAllTabs();
        }
        if (command === 'antigravity.dynamic.conversation.selectPrevious') return cycleConversationTab(-1);
        if (command === 'antigravity.dynamic.conversation.selectNext') return cycleConversationTab(1);
      };
      return origRegisterCommand.call(this, command, wrapped);
    }
    return origRegisterCommand.call(this, command, callback, thisArg);
  };

  try {
    origExports = await origExt.activate(context);
  } finally {
    vscode.window.registerWebviewViewProvider = origRegisterWebviewViewProvider;
    vscode.commands.registerCommand = origRegisterCommand;
  }

  // Register antigravity.panel.focus & antigravity.openChatView as drop-in aliases.
  if (!interceptedOriginals.has('antigravity.panel.focus')) {
    try {
      context.subscriptions.push(
        vscode.commands.registerCommand('antigravity.panel.focus', focusTabAndComposer)
      );
    } catch {}
  }
  try {
    context.subscriptions.push(
      vscode.commands.registerCommand('antigravity.focusChatTab', focusTabAndComposer),
      vscode.commands.registerCommand('antigravity.openChatView', focusTabAndComposer)
    );
  } catch {}

  // Additional tab & conversation management commands.
  const resolveTargetConversation = async (arg) => {
    if (arg && typeof arg === 'object' && typeof arg.conversationId === 'string') {
      return { id: arg.conversationId, title: arg.conversationTitle || '' };
    }
    if (typeof arg === 'string' && arg) {
      const entry = openTabs.get(arg);
      return { id: arg, title: entry?.title || '' };
    }
    if (activePanelEntry && activePanelEntry.conversationId) {
      return { id: activePanelEntry.conversationId, title: activePanelEntry.title || '' };
    }
    const { baseUrl, csrfToken } = await getServerInfo();
    const conversations = await listConversations(baseUrl, csrfToken);
    if (conversations.length === 0) {
      vscode.window.showInformationMessage('No Antigravity conversations found.');
      return null;
    }
    const picked = await vscode.window.showQuickPick(
      conversations.map((c) => ({
        label: c.title,
        description: formatRelativeTime(c.updateTime),
        detail: c.id,
        id: c.id,
        title: c.title,
      })),
      { placeHolder: 'Select an Antigravity conversation…', matchOnDetail: true }
    );
    return picked ? { id: picked.id, title: picked.title } : null;
  };

  const openChatMenuCmd = async () => {
    const cfg = vscode.workspace.getConfiguration('antigravity');
    const topBarHidden = cfg.get('hideTopBar', true);
    const items = [
      { label: '$(layout-sidebar-right) Toggle Aux Pane', description: 'Artifacts, Files Changed, Subagents', action: () => sendActionToActiveTab('toggleAuxPane') },
      { label: '$(terminal) New Terminal Tab', description: 'Open a JupyterLab-style shell terminal tab', action: () => newTerminalTabCmd() },
      { label: '$(layout-sidebar-left) Toggle Inner Sidebar', description: 'Show/hide Antigravity inner conversation sidebar', action: () => sendActionToActiveTab('toggleInnerSidebar') },
      { label: '$(refresh) Reload Conversation Tab', description: 'Reload active conversation tab', action: () => reloadActiveTabCmd() },
      { label: '$(gear) Antigravity Settings', description: 'Open Antigravity settings', action: () => vscode.commands.executeCommand('antigravity.openSettings') },
      {
        label: topBarHidden ? '$(eye) Show Inner Upper Bar' : '$(eye-closed) Hide Inner Upper Bar',
        description: 'Toggles antigravity.hideTopBar (reloads active tab)',
        action: async () => {
          await cfg.update('hideTopBar', !topBarHidden, vscode.ConfigurationTarget.Global);
          await reloadActiveTabCmd();
        },
      },
    ];
    const picked = await vscode.window.showQuickPick(items, {
      title: 'Antigravity Conversation Actions',
      placeHolder: 'Choose an action for the active conversation tab…',
    });
    if (picked) await picked.action();
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravity.openSpecificConversationTab', (id, title) =>
      openConversationInTab(id, title)
    ),
    vscode.commands.registerCommand('antigravity.refreshConversations', () => {}),
    vscode.commands.registerCommand('antigravity.reloadActiveTab', reloadActiveTabCmd),
    vscode.commands.registerCommand('antigravity.toggleAuxPane', () => sendActionToActiveTab('toggleAuxPane')),
    vscode.commands.registerCommand('antigravity.toggleBottomTerminal', () => sendActionToActiveTab('toggleBottomTerminal')),
    vscode.commands.registerCommand('antigravity.toggleInnerSidebar', () => sendActionToActiveTab('toggleInnerSidebar')),
    vscode.commands.registerCommand('antigravity.openChatMenu', openChatMenuCmd),
    vscode.commands.registerCommand('antigravity.focusCodeEditor', focusCodeEditorCmd),
    vscode.commands.registerCommand('antigravity.toggleMaximizeTab', toggleMaximizeTabCmd),
    vscode.commands.registerCommand('antigravity.newTerminalTab', newTerminalTabCmd),
    vscode.commands.registerCommand('antigravity.toggleTerminalTab', toggleTerminalTabCmd),
    vscode.commands.registerCommand('antigravity.openPlugins', openPluginsTabCmd),
    vscode.commands.registerCommand('antigravity.toggleTopBar', toggleTopBarCmd),
    vscode.commands.registerCommand('antigravity.markConversationUnread', () => {
      if (!activePanelEntry) {
        vscode.window.showInformationMessage('Focus an Antigravity conversation tab first.');
        return;
      }
      activePanelEntry.status = activePanelEntry.status === 'done' ? 'idle' : 'done';
      applyTabAppearance(activePanelEntry);
    }),
    vscode.commands.registerCommand('antigravity.forkConversation', () =>
      sendActionToActiveTab('forkConversation')
    ),
    vscode.commands.registerCommand('antigravity.closeAllConversationTabs', () => {
      for (const entry of Array.from(openTabs.values())) entry.panel.dispose();
    }),
    vscode.commands.registerCommand('antigravity.renameConversation', async (arg) => {
      try {
        const target = await resolveTargetConversation(arg);
        if (!target) return;
        const nextTitle = await vscode.window.showInputBox({
          prompt: 'Enter a new title for this Antigravity conversation',
          value: target.title || '',
          validateInput: (v) => (v.trim() ? null : 'Title cannot be empty'),
        });
        if (!nextTitle) return;
        const trimmed = nextTitle.trim();
        const { baseUrl, csrfToken } = await getServerInfo();
        await updateConversationAnnotations(baseUrl, csrfToken, target.id, { title: trimmed });
        const entry = openTabs.get(target.id);
        if (entry) {
          entry.title = trimmed;
          applyTabAppearance(entry);
          pendingWebviewStates.set(entry.panel.webview, { conversationId: target.id, title: trimmed });
          if (readyShellWebviews.has(entry.panel.webview)) {
            entry.panel.webview.postMessage({
              type: 'agy-native-set-state',
              state: { conversationId: target.id, title: trimmed },
            });
          }
          persistOpenTabs({ immediate: true });
        }
      } catch (err) {
        vscode.window.showErrorMessage(`Failed to rename conversation: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand('antigravity.togglePinConversation', async (arg) => {
      try {
        const target = await resolveTargetConversation(arg);
        if (!target) return;
        const { baseUrl, csrfToken } = await getServerInfo();
        const conv = await getConversation(baseUrl, csrfToken, target.id);
        const current = Boolean(conv?.annotations?.pinned);
        await updateConversationAnnotations(baseUrl, csrfToken, target.id, { pinned: !current });
      } catch (err) {
        vscode.window.showErrorMessage(`Failed to pin conversation: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand('antigravity.toggleStarConversation', async (arg) => {
      try {
        const target = await resolveTargetConversation(arg);
        if (!target) return;
        const { baseUrl, csrfToken } = await getServerInfo();
        const conv = await getConversation(baseUrl, csrfToken, target.id);
        const current = Boolean(conv?.annotations?.starred);
        await updateConversationAnnotations(baseUrl, csrfToken, target.id, { starred: !current });
      } catch (err) {
        vscode.window.showErrorMessage(`Failed to star conversation: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand('antigravity.archiveConversation', async (arg) => {
      try {
        const target = await resolveTargetConversation(arg);
        if (!target) return;
        const { baseUrl, csrfToken } = await getServerInfo();
        await updateConversationAnnotations(baseUrl, csrfToken, target.id, { archived: true });
        const entry = openTabs.get(target.id);
        if (entry) entry.panel.dispose();
      } catch (err) {
        vscode.window.showErrorMessage(`Failed to archive conversation: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand('antigravity.deleteConversation', async (arg) => {
      try {
        const target = await resolveTargetConversation(arg);
        if (!target) return;
        const confirm = await vscode.window.showWarningMessage(
          `Permanently delete conversation "${target.title || target.id}"? This cannot be undone.`,
          { modal: true },
          'Delete'
        );
        if (confirm !== 'Delete') return;
        const { baseUrl, csrfToken } = await getServerInfo();
        await deleteConversationRemote(baseUrl, csrfToken, target.id);
        const entry = openTabs.get(target.id);
        if (entry) entry.panel.dispose();
      } catch (err) {
        vscode.window.showErrorMessage(`Failed to delete conversation: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand('antigravity.copyConversationId', async (arg) => {
      const target = await resolveTargetConversation(arg);
      if (!target) return;
      await vscode.env.clipboard.writeText(target.id);
      vscode.window.setStatusBarMessage(`Copied conversation ID: ${target.id}`, 3000);
    })
  );

  // Bottom Status Bar global launchers (Chats overlay + New Chat tab).
  const rebuildStatusBarItems = () => {
    for (const item of [pickStatusItem, newStatusItem]) {
      if (item) item.dispose();
    }
    pickStatusItem = newStatusItem = null;

    const cfg = vscode.workspace.getConfiguration('antigravity');
    if (!cfg.get('showStatusBarButtons', true)) return;

    const alignment =
      cfg.get('statusBarAlignment', 'right') === 'left'
        ? vscode.StatusBarAlignment.Left
        : vscode.StatusBarAlignment.Right;

    pickStatusItem = vscode.window.createStatusBarItem('antigravity.pickConversation', alignment, 105);
    pickStatusItem.name = 'Antigravity Conversations';
    pickStatusItem.text = '$(search) Chats';
    pickStatusItem.tooltip = 'Open Antigravity Conversations Overlay (Ctrl+K / Ctrl+Shift+A)';
    pickStatusItem.command = 'antigravity.searchConversations';
    pickStatusItem.show();

    newStatusItem = vscode.window.createStatusBarItem('antigravity.newConversationTab', alignment, 104);
    newStatusItem.name = 'New Antigravity Conversation';
    newStatusItem.text = '$(add) Chat';
    newStatusItem.tooltip = 'Start a new Antigravity conversation in a new editor tab (Ctrl+Shift+O)';
    newStatusItem.command = 'antigravity.startNewConversation';
    newStatusItem.show();
  };

  rebuildStatusBarItems();

  // Live status polling (updates tab icons/prefixes ⚠ / ✦ / ✓; notifications handled natively by Antigravity).
  let pollTimer = null;
  const lastStateById = new Map();

  const isConversationTabVisible = (conversationId) => {
    const entry = openTabs.get(conversationId);
    return Boolean(entry && entry.panel.visible && entry.panel.active);
  };

  const schedulePoll = (hasActive) => {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(pollConversations, hasActive ? 2500 : 10000);
  };

  const pollConversations = async () => {
    let hasActive = false;
    try {
      const { baseUrl, csrfToken } = await getServerInfo(4000);
      const conversations = await listConversations(baseUrl, csrfToken);
      for (const c of conversations) {
        const prev = lastStateById.get(c.id) || 'idle';
        const curr = c.needsPermission ? 'permission' : c.isRunning ? 'running' : 'idle';
        if (curr === 'running' || curr === 'permission') hasActive = true;

        const entry = openTabs.get(c.id);
        if (entry) {
          let nextTabStatus = entry.status;
          if (curr === 'permission') nextTabStatus = 'permission';
          else if (curr === 'running') nextTabStatus = 'running';
          else if (prev === 'running' || prev === 'permission' || entry.status === 'running' || entry.status === 'permission') {
            nextTabStatus = isConversationTabVisible(c.id) && vscode.window.state.focused ? 'idle' : 'done';
          }
          if (c.title && c.title !== entry.title) {
            entry.title = c.title;
            pendingWebviewStates.set(entry.panel.webview, { conversationId: c.id, title: c.title });
          }
          if (nextTabStatus !== entry.status) entry.status = nextTabStatus;
          applyTabAppearance(entry);
        }

        lastStateById.set(c.id, curr);
      }
    } catch {
      // Ignore transient polling failures.
    } finally {
      schedulePoll(hasActive);
    }
  };

  schedulePoll(false);

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor?.viewColumn) lastCodeEditorColumn = editor.viewColumn;
    }),
    vscode.window.tabGroups.onDidChangeTabs(() => {
      persistOpenTabs();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('antigravity')) {
        rebuildStatusBarItems();
      }
    }),
    {
      dispose() {
        isDeactivating = true;
        if (activePersistTimer) {
          clearTimeout(activePersistTimer);
          activePersistTimer = null;
        }
        if (pollTimer) clearTimeout(pollTimer);
        if (closeAuxTimer) clearTimeout(closeAuxTimer);
        for (const entry of openTabs.values()) {
          if (entry.titleTimer) clearInterval(entry.titleTimer);
        }
        openTabs.clear();
        for (const item of [pickStatusItem, newStatusItem]) {
          if (item) item.dispose();
        }
      },
    }
  );

  // Restore previously open chat tabs on startup without racing WebviewPanelSerializer;
  // never auto-launch a new session unless antigravity.openOnStartup is explicitly enabled.
  setTimeout(async () => {
    try {
      if (deserializingPromises.size > 0) {
        await Promise.allSettled(Array.from(deserializingPromises));
      }
      // Give VS Code one extra beat if conversation tabs exist in tabGroups waiting to deserialize.
      const hasPendingSerializedTabs = vscode.window.tabGroups.all.some((g) =>
        g.tabs.some((t) => isConversationTab(t))
      );
      if (hasPendingSerializedTabs && openTabs.size === 0) {
        await sleep(1000);
        if (deserializingPromises.size > 0) {
          await Promise.allSettled(Array.from(deserializingPromises));
        }
      }

      const savedTabs = context.workspaceState.get(SAVED_TABS_KEY, []);
      if (Array.isArray(savedTabs) && savedTabs.length > 0) {
        // Identify background conversation tabs already restored by VS Code's WebviewPanelSerializer
        // (VS Code deserializes background webview tabs lazily on click, so don't spawn duplicates for them).
        const matchedLivePanels = new Set();
        const sleepingTabs = [];
        for (const group of vscode.window.tabGroups.all) {
          for (const tab of group.tabs) {
            if (!isConversationTab(tab)) continue;
            const live = Array.from(openTabs.values()).find(
              (e) =>
                !matchedLivePanels.has(e) &&
                e.panel.viewColumn === group.viewColumn &&
                e.panel.title === tab.label
            );
            if (live) {
              matchedLivePanels.add(live);
            } else {
              sleepingTabs.push({
                cleanTitle: truncateTitle(stripStatusPrefix(tab.label)),
                viewColumn: group.viewColumn || vscode.ViewColumn.One,
                claimed: false,
              });
            }
          }
        }

        restoringSavedTabs = true;
        try {
          for (const item of savedTabs) {
            if (!item || !item.conversationId || openTabs.has(item.conversationId)) continue;
            const itemTitle = truncateTitle(item.title || '');
            const itemCol = item.viewColumn || vscode.ViewColumn.One;
            const sleeping =
              sleepingTabs.find((t) => !t.claimed && t.cleanTitle === itemTitle && t.viewColumn === itemCol) ||
              sleepingTabs.find((t) => !t.claimed && t.cleanTitle === itemTitle) ||
              sleepingTabs.find((t) => !t.claimed && t.viewColumn === itemCol);
            if (sleeping) {
              sleeping.claimed = true;
              continue;
            }
            await openConversationInTab(item.conversationId, item.title || 'Antigravity Chat', {
              viewColumn: itemCol,
              preserveFocus: !item.active,
            });
          }
        } finally {
          restoringSavedTabs = false;
        }
        return;
      }

      const cfg = vscode.workspace.getConfiguration('antigravity');
      if (!cfg.get('openOnStartup', false) || restoredAnyTab || openTabs.size > 0) {
        return;
      }

      const { baseUrl, csrfToken } = await getServerInfo(20000);
      const conversations = await listConversations(baseUrl, csrfToken);
      if (restoredAnyTab || openTabs.size > 0) return;
      if (conversations.length > 0) {
        await openConversationInTab(conversations[0].id, conversations[0].title);
      } else {
        await newConversationTabCmd();
      }
    } catch {
      // Stay silent if server isn't ready.
    } finally {
      startupRestoreCompleted = true;
      persistOpenTabs({ immediate: true });
    }
  }, 1500);

  return origExports;
}

function deactivate() {
  isDeactivating = true;
  if (activePersistTimer) {
    clearTimeout(activePersistTimer);
    activePersistTimer = null;
  }
  if (typeof origExt.deactivate === 'function') {
    return origExt.deactivate();
  }
}

module.exports = {
  ...origExt,
  activate,
  deactivate,
};
