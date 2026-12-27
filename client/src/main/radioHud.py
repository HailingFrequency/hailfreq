"""Click-through Wayland layer. Read only locally generated SVG from our parent."""

import base64
import os
import sys

from PySide6.QtCore import QSocketNotifier, Qt
from PySide6.QtGui import QGuiApplication
from PySide6.QtQml import QQmlApplicationEngine
from PySide6.QtQuick import QQuickPaintedItem, QQuickWindow, QSGRendererInterface
from PySide6.QtSvg import QSvgRenderer

QML = b"""
import QtQuick
import org.kde.layershell 1.0 as Shell
Window {
    id: panel
    property int corner: 0

    flags: Qt.FramelessWindowHint | Qt.WindowTransparentForInput | Qt.WindowDoesNotAcceptFocus
    color: "transparent"
    width: 352; height: 134
    Shell.Window.scope: "hailfreq-radio"
    Shell.Window.layer: Shell.Window.LayerOverlay
    Shell.Window.anchors: (corner < 2 ? Shell.Window.AnchorTop : Shell.Window.AnchorBottom)
                           | (corner % 2 ? Shell.Window.AnchorLeft : Shell.Window.AnchorRight)
    Shell.Window.exclusionZone: 0
    Shell.Window.keyboardInteractivity: Shell.Window.KeyboardInteractivityNone
    Shell.Window.activateOnShow: false

}
"""


class Picture(QQuickPaintedItem):
    def paint(self, painter):
        renderer.render(painter)


# No game hooks, timers, focus requests or desktop capture. The software
# backend draws only when the frame changes, including on virtual KWin.
QQuickWindow.setGraphicsApi(QSGRendererInterface.GraphicsApi.Software)
app = QGuiApplication(sys.argv[:1])
engine = QQmlApplicationEngine()
engine.loadData(QML)
if not engine.rootObjects():
    sys.exit(1)
window = engine.rootObjects()[0]
window.setProperty("corner", int(sys.argv[1]))
renderer = QSvgRenderer()
picture = Picture(window.contentItem())
picture.setX(16)
picture.setY(16)
picture.setWidth(320)
picture.setHeight(102)
pending = b""
ready = False


def swapped():
    global ready
    if not ready and renderer.isValid():
        ready = True
        print("ready", flush=True)


def update(*_):
    global pending
    data = os.read(0, 65536)
    if not data:
        app.quit()
        return
    pending += data
    if len(pending) > 131072:
        app.exit(1)
        return
    if b"\n" not in pending:
        return
    *frames, pending = pending.split(b"\n")
    if not renderer.load(base64.b64decode(frames[-1], validate=True)):
        app.exit(1)
        return
    picture.update()
    window.show()


window.frameSwapped.connect(swapped, Qt.ConnectionType.QueuedConnection)
pipe = QSocketNotifier(0, QSocketNotifier.Type.Read)
pipe.activated.connect(update)
sys.exit(app.exec())
