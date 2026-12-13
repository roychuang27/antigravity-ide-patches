#!/usr/bin/env nu

# Patches /opt/antigravity-ide/resources/app/extensions/agy/ to bring
# Antigravity's native antigravity.panel into first-class multi-tab WebviewPanel
# instances, restore all native panel buttons to the tab header, bake in
# OpenCode/agy-cli keyboard flow, and make integrated shell terminals work as
# JupyterLab-style editor tabs.
#
# Usage:
#   pkexec nu /home/roychuang/Vibe/antigravity-ide-patch/patch.nu apply
#   pkexec nu /home/roychuang/Vibe/antigravity-ide-patch/patch.nu restore

const AGY_DIR = "/opt/antigravity-ide/resources/app/extensions/agy"
const PKG_TARGET = "/opt/antigravity-ide/resources/app/extensions/agy/package.json"
const PKG_BACKUP = "/opt/antigravity-ide/resources/app/extensions/agy/package.json.orig"
const EXT_TARGET = "/opt/antigravity-ide/resources/app/extensions/agy/dist/extension.js"
const EXT_BACKUP = "/opt/antigravity-ide/resources/app/extensions/agy/dist/extension.orig.js"
const OVERLAY_TARGET = "/opt/antigravity-ide/resources/app/extensions/agy/dist/overlay.js"
const TABS_ICON_DIR = "/opt/antigravity-ide/resources/app/extensions/agy/img/tabs"

def "main apply" [] {
    let patch_dir = ($env.CURRENT_FILE | path dirname)
    let wrapper_src = ($patch_dir | path join "wrapper.js")
    let overlay_src = ($patch_dir | path join "overlay.js")
    let icons_src = ($patch_dir | path join "icons")

    if not ($PKG_TARGET | path exists) or not ($EXT_TARGET | path exists) {
        error make { msg: $"Antigravity IDE extension not found under ($AGY_DIR)" }
    }
    if not ($wrapper_src | path exists) or not ($overlay_src | path exists) {
        error make { msg: $"wrapper.js or overlay.js not found in ($patch_dir)" }
    }

    if not ($PKG_BACKUP | path exists) {
        cp $PKG_TARGET $PKG_BACKUP
        print $"Backed up ($PKG_BACKUP)"
    }
    if not ($EXT_BACKUP | path exists) {
        cp $EXT_TARGET $EXT_BACKUP
        print $"Backed up ($EXT_BACKUP)"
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

    # 2. Patch package.json cleanly from untouched backup
    mut pkg = (open --raw $PKG_BACKUP | from json)

    # 2a. Activation events
    mut act = ($pkg.activationEvents | default [])
    for ev in ["onWebviewPanel:antigravity.conversationTab", "onWebviewPanel:antigravity.pluginsTab"] {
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

    # 2d. Menus (drop view/title entries targeting the removed antigravity.panel view)
    mut menus = ($pkg.contributes.menus | reject -o "view/title")
    let cp_menus = (($menus | get -o commandPalette | default []) | append {
        command: "antigravity.openSpecificConversationTab"
        when: "false"
    })
    $menus = ($menus | upsert commandPalette $cp_menus)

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
        description: "Show Status Bar buttons for Antigravity search, new chat, and terminal tab."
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
    print $"Applied native multi-tab patch to ($AGY_DIR)"
}

def "main restore" [] {
    if ($PKG_BACKUP | path exists) {
        cp -f $PKG_BACKUP $PKG_TARGET
        print $"Restored ($PKG_TARGET)"
    }
    if ($EXT_BACKUP | path exists) {
        cp -f $EXT_BACKUP $EXT_TARGET
        print $"Restored ($EXT_TARGET)"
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
