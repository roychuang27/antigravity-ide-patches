#!/usr/bin/env nu

# Patches /opt/antigravity-ide/resources/app/ to bring Antigravity's native agent
# experience into first-class multi-tab WebviewPanel instances, remove all legacy
# right-side-panel workbench triggers while preserving VS Code's Secondary Side Bar
# for other plugins, bake in OpenCode/agy-cli keyboard flow, and make integrated
# shell terminals work as JupyterLab-style editor tabs.
#
# Usage:
#   pkexec nu /home/roychuang/Vibe/antigravity-ide-patch/patch.nu apply
#   pkexec nu /home/roychuang/Vibe/antigravity-ide-patch/patch.nu restore

const APP_DIR = "/opt/antigravity-ide/resources/app"
const AGY_DIR = "/opt/antigravity-ide/resources/app/extensions/agy"
const PKG_TARGET = "/opt/antigravity-ide/resources/app/extensions/agy/package.json"
const PKG_BACKUP = "/opt/antigravity-ide/resources/app/extensions/agy/package.json.orig"
const EXT_TARGET = "/opt/antigravity-ide/resources/app/extensions/agy/dist/extension.js"
const EXT_BACKUP = "/opt/antigravity-ide/resources/app/extensions/agy/dist/extension.orig.js"
const OVERLAY_TARGET = "/opt/antigravity-ide/resources/app/extensions/agy/dist/overlay.js"
const TABS_ICON_DIR = "/opt/antigravity-ide/resources/app/extensions/agy/img/tabs"
const WB_TARGET = "/opt/antigravity-ide/resources/app/out/vs/workbench/workbench.desktop.main.js"
const WB_BACKUP = "/opt/antigravity-ide/resources/app/out/vs/workbench/workbench.desktop.main.js.orig"
const PRODUCT_TARGET = "/opt/antigravity-ide/resources/app/product.json"
const PRODUCT_BACKUP = "/opt/antigravity-ide/resources/app/product.json.orig"

def apply-workbench-patches [] {
    let patches = [
        {
            name: "remove_legacy_agent_view_container"
            find: 'var WDh="antigravity.panel",GDh=Ct.as(Ya.ViewContainersRegistry),ZDh=GDh.registerViewContainer({id:Vpe,title:{value:"Agent",original:"Agent"},icon:ne.robot,order:0,ctorDescriptor:new ir(N1,[Vpe,{mergeViewWithContainerWhenSingleView:!0}]),hideIfEmpty:!1},2),XDh=Ct.as(Ya.ViewsRegistry);XDh.registerViews([{id:WDh,name:{value:"Agent",original:"Agent"},order:0,canToggleVisibility:!0,canMoveView:!0,ctorDescriptor:new ir(Rqt)}],ZDh),ti(mCt,Bor,1);'
            replace: 'ti(mCt,Bor,1);'
        }
        {
            name: "remove_forced_startup_aux_bar"
            find: 'this.stateModel.setRuntimeValue(dr.AUXILIARYBAR_HIDDEN,!1),this.state.initialization.views.containerToRestore.auxiliaryBar=Vpe,this.updateWindowBorder(!0)'
            replace: 'if(this.isVisible("workbench.parts.auxiliarybar")){const s=this.storageService.get("workbench.auxiliarybar.activepanelid",1,this.viewDescriptorService.getDefaultViewContainer(2)?.id);s&&s!==Vpe?this.state.initialization.views.containerToRestore.auxiliaryBar=s:this.stateModel.setRuntimeValue(dr.AUXILIARYBAR_HIDDEN,!0)}this.updateWindowBorder(!0)'
        }
        {
            name: "neutralize_open_agent"
            find: 'de(class extends xe{constructor(){super({id:"antigravity.openAgent",title:m(4958,null),icon:ne.layoutSidebarRightOff,toggled:{condition:bj,icon:ne.layoutSidebarRight},keybinding:{primary:2592,weight:200},menu:{id:X.LayoutControlMenu,order:5}})}async run(e){await e.get(Cb).togglePanel()}})'
            replace: 'de(class extends xe{constructor(){super({id:"antigravity.openAgent",title:m(4958,null),f1:!1})}async run(e){await e.get(Gt).executeCommand("antigravity.toggleChatFocus")}})'
        }
        {
            name: "remove_duplicate_focus_and_context_actions"
            find: 'de(class extends xe{constructor(){super({id:"antigravity.toggleChatFocus",title:K(4999,"Open Chat with Agent"),f1:!0,keybinding:{primary:2090,weight:300,when:Ai.focus.toNegated()}})}async run(e){await e.get(Q4e).triggerFocus({selectionSource:"auto"})}}),de(class extends xe{constructor(){super({id:"antigravity.startNewConversation",title:"New Conversation",keybinding:{primary:3114,weight:300}})}async run(e){await e.get(Q4e).triggerFocus({selectionSource:"auto",startNewConversation:!0,shouldCloseWhenFocused:!1})}}),de(class extends xe{constructor(){super({id:"antigravity.sendTerminalToSidePanel",title:"Send Terminal to Chat",keybinding:{primary:2090,weight:300,when:Ai.focus}})}async run(e){await e.get(Q4e).triggerFocus({selectionSource:"terminal",shouldCloseWhenFocused:!1})}}),de(class extends xe{constructor(){super({id:"antigravity.addContext",title:"Add Context to Agent",f1:!1})}async run(e,...i){const n=e.get(Q4e),r=i[0],s=Array.isArray(r)?r:i;n.addContext(s)}}),'
            replace: 'de(class extends xe{constructor(){super({id:"antigravity.sendTerminalToSidePanel",title:"Send Terminal to Chat",f1:!1})}async run(e){await e.get(Gt).executeCommand("antigravity.insertTerminalSnippet")}}),'
        }
        {
            name: "remove_duplicate_explain_and_redirect_send_prompt"
            find: 'var MDh=class extends xe{constructor(){super({id:"antigravity.explainAndFixProblem",title:K(4956,"{0}: Explain and Fix Problem",xc.name),f1:!1})}async run(t,e,i){t.get(bse).explainAndFixProblem(e,i)}};de(MDh);var PDh=class extends xe{constructor(){super({id:"antigravity.sendPromptToAgentPanel",title:K(4957,"{0}: Send Prompt to Agent Panel",xc.name),f1:!1})}async run(t,e){t.get(bse).sendMessageToChatPanel?.(e)}};de(PDh);'
            replace: 'var PDh=class extends xe{constructor(){super({id:"antigravity.sendPromptToAgentPanel",title:K(4957,"{0}: Send Prompt to Agent Panel",xc.name),f1:!1})}async run(t,e){const i=t.get(Gt);e&&await i.executeCommand("antigravity.addContext",e),await i.executeCommand("antigravity.triggerSend")}};de(PDh);'
        }
        {
            name: "redirect_cascade_service_panel_methods"
            find: 'closePanel(){this.viewsService.closeViewContainer(Vpe),this._onDidChangeCascadePanelVisible.fire(!1)}isFocused(){const e=Ui.document.activeElement;if(!e)return!1;const i=Ui.document.getElementById(BAu),n=Ui.document.getElementById(UAu);return(i?.contains(e)??!1)||(n?.contains(e)??!1)}openPanel(e){const{isVisible:i}=this.getFocusState();if(i){e!==void 0&&this._setPanelWidth(e);return}this.viewsService.openViewContainer(Vpe),this._onDidChangeCascadePanelVisible.fire(!0),e!==void 0&&this._setPanelWidth(e)}_setPanelWidth(e){const i=this._layoutService.getContainer(Ui,"workbench.parts.auxiliarybar");if(i){const n=Jd(i).width,r=e-n;this._layoutService.resizePart("workbench.parts.auxiliarybar",r,0)}}getFocusState(){return{isVisible:this.viewsService.isViewContainerVisible(Vpe),isFocused:this.isFocused()}}togglePanel(){const{isVisible:e}=this.getFocusState();e?this.closePanel():this.openPanel()}'
            replace: 'closePanel(){this._onDidChangeCascadePanelVisible.fire(!1)}isFocused(){return!1}openPanel(){this._commandService.executeCommand("antigravity.focusChatTab"),this._onDidChangeCascadePanelVisible.fire(!0)}_setPanelWidth(){}getFocusState(){return{isVisible:!1,isFocused:!1}}togglePanel(){this._commandService.executeCommand("antigravity.toggleChatFocus")}'
        }
        {
            name: "redirect_extensibility_send_to_agent_panel"
            find: 'async $sendToAgentPanel(e){const i=[];if(e.message&&i.push(yn(BA,{chunk:{case:"text",value:e.message}})),e.files)for(const s of e.files){const o=ie.revive(s.uri),a=yn(GZi,{content:"",identifier:{case:"fileLineRange",value:{absoluteUri:o.toString(),startLine:s.startLine??0,endLine:s.endLine??0}}});i.push(yn(BA,{chunk:{case:"item",value:yn(_tt,{scopeItem:{case:"textBlock",value:a}})}}))}if(i.length===0)return;this._cascadeService.getFocusState().isVisible||this._cascadeService.openPanel();const r=e.autoSend===!1?"populateInput":"sendMessage";this._sidePanelFocusService.sendActionToActivePanel(r,i.map(s=>Xte(BA,s)))}'
            replace: 'async $sendToAgentPanel(e){const i=[];if(e.message&&i.push(e.message),e.files)for(const s of e.files){const o=ie.revive(s.uri);i.push(s.startLine!==void 0||s.endLine!==void 0?{type:"file",uri:o.toString(),range:{startLineNumber:(s.startLine??0)+1,endLineNumber:(s.endLine??s.startLine??0)+1}}:{type:"file",uri:o.toString()})}if(i.length===0)return;const r=this._cascadeService._commandService;await r.executeCommand("antigravity.addContext",i),e.autoSend!==!1&&await r.executeCommand("antigravity.triggerSend")}'
        }
        {
            name: "tag_editor_group_view"
            find: 'this.element.classList.add(...is(["editor-group-container",this.model.isLocked?"locked":void 0])),this.registerContainerListeners()'
            replace: 'this.element.classList.add(...is(["editor-group-container",this.model.isLocked?"locked":void 0])),this.element.__agyGroup=this,this.registerContainerListeners()'
        }
        {
            name: "tag_terminal_split_pane"
            find: 'this.element=document.createElement("div"),this.element.className="terminal-split-pane",this.instance.attachToElement(this.element)'
            replace: 'this.element=document.createElement("div"),this.element.className="terminal-split-pane",this.element.__agyTermInst=this.instance,this.instance.attachToElement(this.element)'
        }
        {
            name: "focus_follows_mouse"
            find: 'this.registerLayoutListeners(),this.initLayoutState(t.get($o),t.get(ci))'
            replace: 'this.registerLayoutListeners(),(()=>{if(globalThis.__agyFFMInstalled||!this.configurationService)return;globalThis.__agyFFMInstalled=!0;const cfg=this.configurationService;let lx=-1,ly=-1,tm=null,lt=null;const isVis=el=>{if(!el||el.offsetParent===null)return!1;const cs=getComputedStyle(el);if(cs.display==="none"||cs.visibility==="hidden"||cs.opacity==="0")return!1;const r=el.getBoundingClientRect();return r.width>0&&r.height>0};const blk=d=>{if(!d.hasFocus())return!0;const sels=[".quick-input-widget",".context-view .monaco-menu",".monaco-dialog-modal-block",".notifications-center.visible",".suggest-widget.visible",".rename-box.visible",".defineKeybindingWidget"];for(const s of sels){if(isVis(d.querySelector(s)))return!0}const ae=d.activeElement;return!!(ae&&ae.closest&&ae.closest(".quick-input-widget,.monaco-dialog-box,.find-widget,.rename-box,.suggest-widget,.part.sidebar .monaco-inputbox"))};const onM=e=>{if(cfg.getValue("antigravity.focusFollowsMouse")===!1||e.buttons!==0)return;if(e.type==="mousemove"&&e.clientX===lx&&e.clientY===ly)return;lx=e.clientX;ly=e.clientY;const el=e.target;if(!(el instanceof Element))return;if(el.closest(".monaco-sash,.tabs-and-actions-container,.monaco-menu,.quick-input-widget,.monaco-hover,.part.sidebar,.part.auxiliarybar,.part.activitybar,.part.statusbar,.part.titlebar"))return;const d=el.ownerDocument;const tp=el.closest(".terminal-split-pane");let ge=el.closest(".editor-group-container");if(!ge&&!tp&&(el.tagName==="IFRAME"||el.closest(".webview"))){for(const g of d.querySelectorAll(".editor-group-container")){const r=g.getBoundingClientRect();if(e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom){ge=g;break}}}const tgt=tp||ge;if(!tgt){lt=null;return}if(tp){if(tp.__agyTermInst&&tp.contains(d.activeElement))return}else if(ge){if(ge.classList.contains("active")&&(ge.contains(d.activeElement)||d.activeElement?.tagName==="IFRAME"))return}if(tgt===lt&&tm)return;lt=tgt;clearTimeout(tm);const ms=Math.max(0,Number(cfg.getValue("antigravity.focusFollowsMouseDelayMs")??50));tm=setTimeout(()=>{tm=null;if(blk(d))return;if(tp&&tp.__agyTermInst){if(ge&&ge.__agyGroup&&!ge.classList.contains("active"))ge.__agyGroup.focus();tp.__agyTermInst.focus()}else if(ge&&ge.__agyGroup){if(!ge.classList.contains("active")||!ge.contains(d.activeElement))ge.__agyGroup.focus()}},ms)};document.addEventListener("mousemove",onM,{passive:!0,capture:!0});document.addEventListener("mouseover",onM,{passive:!0,capture:!0})})(),this.initLayoutState(t.get($o),t.get(ci))'
        }
    ]

    mut wb = (open --raw $WB_BACKUP)
    for p in $patches {
        let count = (($wb | split row $p.find | length) - 1)
        if $count != 1 {
            error make {
                msg: $"Workbench patch anchor '($p.name)' expected 1 match in ($WB_BACKUP), found ($count). Aborting without modifying workbench.desktop.main.js."
            }
        }
        $wb = ($wb | str replace -n $p.find $p.replace)
        print $"  [workbench] applied ($p.name)"
    }

    $wb | save -f --raw $WB_TARGET

    # Recompute unpadded SHA-256 base64 checksum and update product.json cleanly from backup
    let new_sum = (open --raw $WB_TARGET | hash sha256 --binary | encode base64 | str trim -r -c "=")
    mut prod = (open --raw $PRODUCT_BACKUP | from json)
    let new_checksums = ($prod.checksums | upsert "vs/workbench/workbench.desktop.main.js" $new_sum)
    $prod = ($prod | upsert checksums $new_checksums)
    $prod | to json -i 2 | save -f $PRODUCT_TARGET
    print $"Updated ($WB_TARGET) and product.json checksum -> ($new_sum)"
}

def "main apply" [] {
    let patch_dir = ($env.CURRENT_FILE | path dirname)
    let wrapper_src = ($patch_dir | path join "wrapper.js")
    let overlay_src = ($patch_dir | path join "overlay.js")
    let icons_src = ($patch_dir | path join "icons")

    if not ($PKG_TARGET | path exists) or not ($EXT_TARGET | path exists) {
        error make { msg: $"Antigravity IDE extension not found under ($AGY_DIR)" }
    }
    if not ($WB_TARGET | path exists) or not ($PRODUCT_TARGET | path exists) {
        error make { msg: $"Antigravity IDE workbench or product.json not found under ($APP_DIR)" }
    }
    if not ($wrapper_src | path exists) or not ($overlay_src | path exists) {
        error make { msg: $"wrapper.js or overlay.js not found in ($patch_dir)" }
    }

    for pair in [
        [$PKG_TARGET, $PKG_BACKUP]
        [$EXT_TARGET, $EXT_BACKUP]
        [$WB_TARGET, $WB_BACKUP]
        [$PRODUCT_TARGET, $PRODUCT_BACKUP]
    ] {
        if not ($pair.1 | path exists) {
            cp $pair.0 $pair.1
            print $"Backed up ($pair.1)"
        }
    }

    # 1. Install wrapper entrypoint, overlay module & tab status icons
    cp -f $wrapper_src $EXT_TARGET
    cp -f $overlay_src $OVERLAY_TARGET
    mkdir $TABS_ICON_DIR
    if ($icons_src | path exists) {
        for f in (ls $icons_src | get name) {
            cp -f $f $TABS_ICON_DIR
        }
    }

    # 2. Patch extensions/agy/package.json cleanly from untouched backup
    mut pkg = (open --raw $PKG_BACKUP | from json)

    # 2a. Activation events (webview serializers + core commands so cold-start shortcuts never race onStartupFinished)
    mut act = ($pkg.activationEvents | default [])
    for ev in [
        "onWebviewPanel:antigravity.conversationTab"
        "onWebviewPanel:antigravity.pluginsTab"
        "onCommand:antigravity.toggleChatFocus"
        "onCommand:antigravity.startNewConversation"
        "onCommand:antigravity.searchConversations"
        "onCommand:antigravity.openConversation"
        "onCommand:antigravity.panel.focus"
        "onCommand:antigravity.focusChatTab"
        "onCommand:antigravity.openChatView"
        "onCommand:antigravity.addContext"
        "onCommand:antigravity.explainAndFixProblem"
        "onCommand:antigravity.insertSnippet"
        "onCommand:antigravity.addFileToChat"
        "onCommand:antigravity.insertTerminalSnippet"
        "onCommand:antigravity.insertTerminalOutput"
        "onCommand:antigravity.toggleTerminalTab"
        "onCommand:antigravity.newTerminalTab"
        "onCommand:antigravity.openPlugins"
        "onCommand:antigravity.openSettings"
    ] {
        if not ($ev in $act) {
            $act = ($act | append $ev)
        }
    }
    $pkg = ($pkg | upsert activationEvents $act)

    # 2b. Views: totally remove antigravity.panel and antigravity-sidebar container (mocked via antigravity.panel.focus in wrapper.js)
    mut contributes = $pkg.contributes
    if ("views" in $contributes) {
        let remaining_views = ($contributes.views | reject -o "antigravity-sidebar")
        if ($remaining_views | columns | is-empty) {
            $contributes = ($contributes | reject views)
        } else {
            $contributes = ($contributes | upsert views $remaining_views)
        }
    }
    if ("viewsContainers" in $contributes) {
        $contributes = ($contributes | reject viewsContainers)
    }
    $pkg = ($pkg | upsert contributes $contributes)

    # 2c. Commands: add missing $(search) icon on searchConversations + add native tab & terminal commands
    mut cmds = ($pkg.contributes.commands | each {|c|
        if ($c | get -o command) == "antigravity.searchConversations" {
            $c | upsert icon "$(search)"
        } else {
            $c
        }
    })
    let extra_commands = [
        { command: "antigravity.openSpecificConversationTab", title: "Open Conversation Tab", category: "Antigravity" }
        { command: "antigravity.openPlugins", title: "Open Plugins", category: "Antigravity", icon: "$(plug)" }
        { command: "antigravity.reloadActiveTab", title: "Reload Active Conversation Tab", category: "Antigravity", icon: "$(refresh)" }
        { command: "antigravity.toggleAuxPane", title: "Toggle Aux Pane (Artifacts / Files / Subagents)", category: "Antigravity", icon: "$(layout-sidebar-right)" }
        { command: "antigravity.toggleTopBar", title: "Toggle Inner Upper Bar", category: "Antigravity", icon: "$(eye)" }
        { command: "antigravity.openChatMenu", title: "Conversation Tab Menu...", category: "Antigravity", icon: "$(ellipsis)" }
        { command: "antigravity.focusCodeEditor", title: "Focus Code Editor", category: "Antigravity" }
        { command: "antigravity.focusChatTab", title: "Focus Conversation Tab", category: "Antigravity", icon: "$(comment-discussion)" }
        { command: "antigravity.toggleMaximizeTab", title: "Maximize / Restore Conversation Tab", category: "Antigravity", icon: "$(screen-full)" }
        { command: "antigravity.toggleTerminalTab", title: "Toggle Terminal Tab", category: "Antigravity", icon: "$(terminal)" }
        { command: "antigravity.newTerminalTab", title: "New Terminal Tab", category: "Antigravity", icon: "$(add)" }
        { command: "antigravity.closeAllConversationTabs", title: "Close All Conversation Tabs", category: "Antigravity", icon: "$(close-all)" }
        { command: "antigravity.renameConversation", title: "Rename Conversation", category: "Antigravity", icon: "$(edit)" }
        { command: "antigravity.togglePinConversation", title: "Pin / Unpin Conversation", category: "Antigravity", icon: "$(pin)" }
        { command: "antigravity.markConversationUnread", title: "Mark Unread / Read", category: "Antigravity", icon: "$(mail)" }
        { command: "antigravity.toggleStarConversation", title: "Star / Unstar Conversation", category: "Antigravity", icon: "$(star-empty)" }
        { command: "antigravity.archiveConversation", title: "Archive Conversation", category: "Antigravity", icon: "$(archive)" }
        { command: "antigravity.forkConversation", title: "Fork Conversation", category: "Antigravity", icon: "$(repo-forked)" }
        { command: "antigravity.deleteConversation", title: "Delete Conversation", category: "Antigravity", icon: "$(trash)" }
        { command: "antigravity.copyConversationId", title: "Copy Conversation ID", category: "Antigravity", icon: "$(copy)" }
    ]
    let existing_cmd_ids = ($cmds | get command)
    for c in $extra_commands {
        if not ($c.command in $existing_cmd_ids) {
            $cmds = ($cmds | append $c)
        }
    }
    $pkg = ($pkg | upsert contributes.commands $cmds)

    # 2d. Menus (drop view/title entries targeting removed antigravity.panel; hide Group B internal/superseded entries)
    mut menus = ($pkg.contributes.menus | reject -o "view/title")
    let cp_hide_ids = [
        "antigravity.openSpecificConversationTab"
        "antigravity.panel.focus"
        "antigravity.openChatMenu"
        "antigravity.toggleTopBar"
        "antigravity.toggleInnerSidebar"
        "antigravity.toggleBottomTerminal"
    ]
    mut cp_menus = ($menus | get -o commandPalette | default [])
    for cid in $cp_hide_ids {
        $cp_menus = ($cp_menus | where {|m| ($m | get -o command) != $cid } | append { command: $cid, when: "false" })
    }
    $menus = ($menus | upsert commandPalette $cp_menus)

    if ("antigravity.editorContextSubmenu" in $menus) {
        let updated_ctx = ($menus | get "antigravity.editorContextSubmenu" | each {|item|
            if ($item | get -o command) == "antigravity.panel.focus" {
                $item | upsert command "antigravity.focusChatTab"
            } else {
                $item
            }
        })
        $menus = ($menus | upsert "antigravity.editorContextSubmenu" $updated_ctx)
    }

    # 3 clean icons in Chat Tab header (Plugins, Aux Pane, Settings) + single VS Code ... overflow menu
    let editor_title = (($menus | get -o "editor/title" | default []) | append [
        { command: "antigravity.openPlugins", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "navigation@1" }
        { command: "antigravity.toggleAuxPane", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "navigation@2" }
        { command: "antigravity.openSettings", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "navigation@3" }
        { command: "antigravity.startNewConversation", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "1_conversation@1" }
        { command: "antigravity.searchConversations", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "1_conversation@2" }
        { command: "antigravity.renameConversation", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "1_conversation@3" }
        { command: "antigravity.togglePinConversation", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "1_conversation@4" }
        { command: "antigravity.markConversationUnread", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "1_conversation@5" }
        { command: "antigravity.archiveConversation", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "1_conversation@6" }
        { command: "antigravity.copyConversationId", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "1_conversation@7" }
        { command: "antigravity.forkConversation", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "1_conversation@8" }
        { command: "antigravity.deleteConversation", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "1_conversation@9" }
        { command: "antigravity.reloadActiveTab", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "2_tab@1" }
        { command: "antigravity.closeAllConversationTabs", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "2_tab@2" }
        { command: "antigravity.openTelemetrySettings", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "3_settings@1" }
        { command: "antigravity.toggleInlineDiff", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "3_settings@2" }
        { command: "antigravity.downloadLogs", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "4_help@1" }
        { command: "antigravity.openChangelog", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "4_help@2" }
        { command: "antigravity.showThirdPartyNotices", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "4_help@3" }
        { command: "antigravity.resetConversationState", when: "activeWebviewPanelId == 'antigravity.conversationTab'", group: "4_help@4" }
        { command: "antigravity.signIn", when: "activeWebviewPanelId == 'antigravity.conversationTab' && antigravity.authStatusKnown && !antigravity.signedIn", group: "5_account@1" }
        { command: "antigravity.signOut", when: "activeWebviewPanelId == 'antigravity.conversationTab' && antigravity.signedIn", group: "5_account@1" }
        { command: "antigravity.newTerminalTab", when: "terminalFocus", group: "navigation@1" }
    ])
    $menus = ($menus | upsert "editor/title" $editor_title)
    $pkg = ($pkg | upsert contributes.menus $menus)

    # 2e. Keybindings: extend panel-scoped bindings to match conversationTab + JupyterLab terminal tab shortcuts
    mut kbs = ($pkg.contributes.keybindings | each {|kb|
        let w = ($kb | get -o when)
        if ($w != null) and ($w | str contains "focusedView == 'antigravity.panel'") {
            let replaced = ($w | str replace -a "focusedView == 'antigravity.panel'" "(focusedView == 'antigravity.panel' || activeWebviewPanelId == 'antigravity.conversationTab')")
            $kb | upsert when $replaced
        } else {
            $kb
        }
    })
    $kbs = ($kbs | append [
        {
            command: "antigravity.searchConversations"
            key: "ctrl+shift+a"
            mac: "cmd+shift+a"
            when: "config.antigravity.keybindingScheme == 'agy'"
        }
        {
            command: "antigravity.toggleTerminalTab"
            key: "ctrl+`"
            mac: "ctrl+`"
        }
        {
            command: "antigravity.newTerminalTab"
            key: "ctrl+shift+`"
            mac: "ctrl+shift+`"
        }
    ])
    $pkg = ($pkg | upsert contributes.keybindings $kbs)

    # 2f. Configuration properties
    mut props = $pkg.contributes.configuration.properties
    $props = ($props | upsert "antigravity.openOnStartup" {
        type: "boolean"
        default: false
        description: "Automatically open the most recent conversation in an editor tab when Antigravity IDE starts with no previously open chat tabs."
    })
    $props = ($props | upsert "antigravity.showStatusBarButtons" {
        type: "boolean"
        default: true
        description: "Show Status Bar buttons for Antigravity Chats overlay and New Chat tab."
    })
    $props = ($props | upsert "antigravity.statusBarAlignment" {
        type: "string"
        enum: ["right", "left"]
        default: "right"
        description: "Alignment of the Antigravity Status Bar buttons."
    })
    $props = ($props | upsert "antigravity.disableSeasonalTheme" {
        type: "boolean"
        default: true
        description: "Remove the seasonal holiday frost/snow overlay on the chat input box."
    })
    $props = ($props | upsert "antigravity.hideTopBar" {
        type: "boolean"
        default: true
        description: "Hide the redundant inner upper title bar and dark outer shell frame inside conversation editor tabs."
    })
    $props = ($props | upsert "antigravity.enableCliKeyboardFlow" {
        type: "boolean"
        default: true
        description: "Enable OpenCode/agy-cli-style keyboard interactions inside conversation tabs."
    })
    $props = ($props | upsert "antigravity.focusFollowsMouse" {
        type: "boolean"
        default: true
        description: "Tiling WM-style focus-follows-cursor across editor splits, terminal panes, and chat tabs."
    })
    $props = ($props | upsert "antigravity.focusFollowsMouseDelayMs" {
        type: "number"
        default: 50
        description: "Debounce delay in milliseconds before focusing the hovered split or terminal pane."
    })
    $pkg = ($pkg | upsert contributes.configuration.properties $props)

    # 2g. Configuration defaults: JupyterLab-style editor tab terminals + runtime persistence across restarts
    mut cfg_defaults = ($pkg.contributes | get -o configurationDefaults | default {})
    $cfg_defaults = ($cfg_defaults | upsert "terminal.integrated.defaultLocation" "editor")
    $cfg_defaults = ($cfg_defaults | upsert "terminal.integrated.enablePersistentSessions" true)
    $cfg_defaults = ($cfg_defaults | upsert "terminal.integrated.persistentSessionReviveProcess" "onExitAndWindowClose")
    let existing_skip = ($cfg_defaults | get -o "terminal.integrated.commandsToSkipShell" | default [])
    $cfg_defaults = ($cfg_defaults | upsert "terminal.integrated.commandsToSkipShell" ($existing_skip | append [
        "antigravity.toggleTerminalTab"
        "antigravity.newTerminalTab"
        "workbench.action.openEditorAtIndex1"
        "workbench.action.openEditorAtIndex2"
        "workbench.action.openEditorAtIndex3"
        "workbench.action.openEditorAtIndex4"
        "workbench.action.openEditorAtIndex5"
        "workbench.action.openEditorAtIndex6"
        "workbench.action.openEditorAtIndex7"
        "workbench.action.openEditorAtIndex8"
        "workbench.action.openEditorAtIndex9"
    ] | uniq))
    $pkg = ($pkg | upsert contributes.configurationDefaults $cfg_defaults)

    $pkg | to json -r | save -f $PKG_TARGET
    print $"Applied native multi-tab extension patch to ($AGY_DIR)"

    # 3. Patch core workbench.desktop.main.js + product.json checksum
    apply-workbench-patches
}

def "main restore" [] {
    for pair in [
        [$PKG_BACKUP, $PKG_TARGET]
        [$EXT_BACKUP, $EXT_TARGET]
        [$WB_BACKUP, $WB_TARGET]
        [$PRODUCT_BACKUP, $PRODUCT_TARGET]
    ] {
        if ($pair.0 | path exists) {
            cp -f $pair.0 $pair.1
            print $"Restored ($pair.1)"
        }
    }
    if ($OVERLAY_TARGET | path exists) {
        rm -f $OVERLAY_TARGET
        print $"Removed ($OVERLAY_TARGET)"
    }
    if ($TABS_ICON_DIR | path exists) {
        rm -rf $TABS_ICON_DIR
        print $"Removed ($TABS_ICON_DIR)"
    }
}

def main [] {
    print "Usage: patch.nu [apply|restore]"
}
