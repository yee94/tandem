#!/bin/sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
host=${1:?Vein root required}/host/android
test -f "$host/system/system.blood"
mkdir -p "$host/java/dev/yee94/tandem"
for src in "$here"/java/dev/yee94/tandem/*.java; do
    dst="$host/java/dev/yee94/tandem/${src##*/}"
    cmp -s "$src" "$dst" || cp "$src" "$dst"
done
python3 - "$host" <<'PY'
from pathlib import Path
import sys
host = Path(sys.argv[1])
java = host / 'java/io/github/atresnjo/vein'
def inject(file, anchor, replacement):
    text = file.read_text()
    if replacement in text: return
    if text.count(anchor) != 1: raise SystemExit(f'Unexpected Vein host: {file} ({anchor})')
    file.write_text(text.replace(anchor, replacement))

inject(host/'system/system.blood', '    serve("about",', '''    serve("swift", host.android.Hooks.call({ request, move r => call("swift", request, r) }))
    host.android.plug.on_native("swift", host.android.plug.Component {
        made: host.android.Hooks.made({ slot, move _r => host.android.node.make(94, slot) })
        set: host.android.Hooks.set({ slot, view, move r => facet(4094, slot, view, r) })
        size: 0, gone: 0
    })
    serve("about",''')
bridge = 'dev.yee94.tandem.TandemAndroidBridge'
screen = 'dev.yee94.tandem.TandemRemoteDesktopBridge.Stage'
inject(java/'Vein.java', 'View v = kind == 1 ?', f'View v = kind == 94 ? new {screen}(c) : kind == 1 ?')
inject(java/'VeinGesture.java', 'if (h.pinch && (phase != MOVE || scale != 0))', '''STAGE desktop = STAGE.forCanvas(v);
        if (desktop != null) {
            String event = phase == DOWN ? "two_down" : phase == MOVE ? "two_move" : "two_up";
            String values = phase == UP || phase == CANCEL ? (phase == CANCEL ? "1" : "0") :
                (l[0] / d) + "\\t" + (l[1] / d) + "\\t" + (span(e) / d);
            VeinSystem.say(desktop, 4203, 0, VeinSystem.utf8(event + "\\t" + values));
            return;
        }
        if (h.pinch && (phase != MOVE || scale != 0))'''.replace('STAGE',screen))
system = java/'VeinSystem.java'
inject(system, 'case "about":', '''case "swift":
                    BRIDGE.call(activity(), a.str(), a.str(),
                        (intent, callback) -> VeinSystemAsk.start(intent, (code, data, failed) ->
                            callback.finish(!failed && code == Activity.RESULT_OK, failed ? "failed" : "")),
                        file -> VeinSystemFiles.uriFor(app(), file),
                        (ok, text) -> reply(request, ok ? DONE : FAILED, text));
                    return;
                case "about":'''.replace('BRIDGE', bridge))
inject(system, 'case "host": break; // nobody tells', '''case "host":
                    Runnable remove = BRIDGE.listen((event, text) -> emit(t, 0, 0, new Out().str(event).str(text).bytes()));
                    s = remove::run; break;'''.replace('BRIDGE',bridge))
inject(system, 'case 13: VeinSystemDrop.', '''case 4094:
                In payload = new In(bytes);
                if ("tandem_rd_surface".equals(payload.str())) ((STAGE)v).bind(payload.str());
                break;
            case 13: VeinSystemDrop.'''.replace('STAGE',screen))
PY
