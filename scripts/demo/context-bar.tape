Output "assets/images/pi-context-bar-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Height 860

# click.py lets the tape click: ctrl+g, some text and ctrl+g again clicks that text on screen
Hide
Type "cd $DEMO_HOME/stats && clear && exec $CLICK $PI_PREFIX env HOME=$DEMO_HOME pi ${PI_FLAGS/--no-session/} --session $DEMO_HOME/session.jsonl 2>/dev/null"
Enter
Sleep 6s
Show

Sleep 2500ms
Hide
Ctrl+G
Type@1ms "Context"
Ctrl+G
Show
Sleep 3500ms
Hide
Ctrl+G
Type@1ms "Commands"
Ctrl+G
Show
Sleep 3500ms
Hide
Ctrl+G
Type@1ms "Files read"
Ctrl+G
Show
Sleep 6s
