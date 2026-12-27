Output "assets/images/pi-tasklist-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Height 760
Set PlaybackSpeed 1.5

Hide
Type "cd $DEMO_HOME/stats && clear && exec $CLICK $PI_PREFIX env HOME=$DEMO_HOME pi $PI_FLAGS 2>/dev/null"
Enter
Sleep 4s
Show

Sleep 1s
Type@20ms "Find the fastest way to compute variance in stats.py: make a todo list, try 4 implementations one at a time, time each one, and keep the fastest."
Sleep 500ms
Enter
Wait+Screen@240s /Tasks +[2-4] of [4-6] done/
# click.py lets the tape click: ctrl+g, some text and ctrl+g again clicks that text on screen. The triangle folds the
# list and shows it again, and the title opens the card
Sleep 1500ms
Ctrl+G
Type "▾ Tasks"
Ctrl+G
Sleep 2500ms
Ctrl+G
Type "▸ Tasks"
Ctrl+G
Sleep 2000ms
Ctrl+G
Type "Tasks  "
Ctrl+G
Sleep 5s
Escape
Wait+Screen@240s /\d+s · \d+:\d+ [AP]M/
Sleep 6s
