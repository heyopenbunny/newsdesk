// Newsdesk panel icon. Left-click toggles the Discover Desk popup right above the icon;
// right-click shows the menu. Talks to the app over $XDG_RUNTIME_DIR/discover-desk.sock
// (see ~/Applications/discover-desk/main.js); starts the app if it is not running.
import GObject from 'gi://GObject';
import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const SOCK = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'discover-desk.sock']);
const LAUNCHER = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'discover-desk']);

// Send one command; `onReply` gets the parsed JSON reply line, if the command has one.
function send(cmd, onReply) {
    const client = new Gio.SocketClient();
    client.connect_async(new Gio.UnixSocketAddress({path: SOCK}), null, (c, res) => {
        let conn;
        try {
            conn = c.connect_finish(res);
        } catch {
            // App not running: start it (it opens shown) unless we were only asking for state.
            if (cmd !== 'state' && cmd !== 'hello')
                GLib.spawn_command_line_async(`${LAUNCHER} --show`);
            onReply?.(null);
            return;
        }
        conn.get_output_stream().write_all(new TextEncoder().encode(`${cmd}\n`), null);
        if (!onReply) {
            conn.close(null);
            return;
        }
        const input = new Gio.DataInputStream({base_stream: conn.get_input_stream()});
        input.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, r) => {
            let reply = null;
            try {
                const [line] = s.read_line_finish_utf8(r);
                reply = line ? JSON.parse(line) : null;
            } catch {}
            conn.close(null);
            onReply(reply);
        });
    });
}

// The popup is an X11 (XWayland) window; GNOME's focus-stealing prevention can leave it
// unfocused when it is shown from a background process, so focus it from the shell side.
function focusPopupSoon() {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 180, () => {
        for (const actor of global.get_window_actors()) {
            const w = actor.meta_window;
            if (w.get_wm_class() === 'discover-desk' && w.showing_on_its_workspace())
                Main.activateWindow(w);
        }
        return GLib.SOURCE_REMOVE;
    });
}

const NewsdeskButton = GObject.registerClass(
class NewsdeskButton extends PanelMenu.Button {
    _init(iconPath) {
        super._init(0.5, 'Newsdesk', false);
        this.add_child(new St.Icon({gicon: Gio.icon_new_for_string(iconPath), style_class: 'system-status-icon'}));

        const item = (label, cmd) => {
            const it = new PopupMenu.PopupMenuItem(label);
            it.connect('activate', () => { send(cmd); if (['feed', 'interests'].includes(cmd)) focusPopupSoon(); });
            this.menu.addMenuItem(it);
        };
        item('Feed', 'feed');
        item('Your interests', 'interests');
        item('Reload', 'reload');
        item('Reset position', 'resetpos');
        item('Open Newsdesk in browser', 'browser');
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._onTop = new PopupMenu.PopupSwitchMenuItem('Always on top', true);
        this._onTop.connect('toggled', (_i, on) => send(`ontop ${on ? 'on' : 'off'}`));
        this.menu.addMenuItem(this._onTop);
        this._hideOnBlur = new PopupMenu.PopupSwitchMenuItem('Hide when focus is lost', true);
        this._hideOnBlur.connect('toggled', (_i, on) => send(`hideonblur ${on ? 'on' : 'off'}`));
        this.menu.addMenuItem(this._hideOnBlur);
        this._autostart = new PopupMenu.PopupSwitchMenuItem('Start at login', true);
        this._autostart.connect('toggled', (_i, on) => send(`autostart ${on ? 'on' : 'off'}`));
        this.menu.addMenuItem(this._autostart);
        this._autoUpdate = new PopupMenu.PopupSwitchMenuItem('Install updates automatically', true);
        this._autoUpdate.connect('toggled', (_i, on) => send(`autoupdate ${on ? 'on' : 'off'}`));
        this.menu.addMenuItem(this._autoUpdate);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._update = new PopupMenu.PopupMenuItem('Check for updates');
        this._update.connect('activate', () => send('update'));
        this.menu.addMenuItem(this._update);
        item('Quit Newsdesk', 'quit');

        // Show the app's real switch states whenever the menu opens.
        this.menu.connect('open-state-changed', (_m, open) => {
            if (!open) return;
            send('state', (st) => {
                if (!st) return;
                this._onTop.setToggleState(!!st.alwaysOnTop);
                this._hideOnBlur.setToggleState(!!st.hideOnBlur);
                this._autostart.setToggleState(!!st.autostart);
                this._autoUpdate.visible = !!st.autoUpdateCapable;
                this._autoUpdate.setToggleState(!!st.autoUpdate);
                this._update.visible = st.packaged !== false;
                this._update.label.text = st.updateReady ? `Update to ${st.updateReady}…` : `Check for updates (v${st.version || '?'})`;
            });
        });
    }

    // Left-click = toggle the popup (anchored on this icon); right-click = menu.
    vfunc_event(event) {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) {
            const button = type === Clutter.EventType.TOUCH_BEGIN ? Clutter.BUTTON_PRIMARY : event.get_button();
            if (button === Clutter.BUTTON_PRIMARY) {
                this.menu.close();
                const [x] = this.get_transformed_position();
                const [w] = this.get_transformed_size();
                send(`toggle ${Math.round(x + w / 2)}`);
                focusPopupSoon();
                return Clutter.EVENT_STOP;
            }
            if (button === Clutter.BUTTON_SECONDARY) {
                this.menu.toggle();
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }
});

export default class NewsdeskTrayExtension extends Extension {
    enable() {
        this._button = new NewsdeskButton(GLib.build_filenamev([this.path, 'icon.png']));
        Main.panel.addToStatusArea(this.uuid, this._button);
        // Tell the app its own tray icon is no longer needed (and again whenever it restarts).
        this._hello = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => { send('hello', () => {}); return GLib.SOURCE_CONTINUE; });
        send('hello', () => {});
    }

    disable() {
        if (this._hello) GLib.source_remove(this._hello);
        this._hello = null;
        this._button?.destroy();
        this._button = null;
    }
}
