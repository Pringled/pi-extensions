Output "assets/images/pi-tasklist-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Height 760
Set PlaybackSpeed 1.5

Hide
Type "cd $DEMO_HOME/stats && clear && exec $PI_PREFIX env HOME=$DEMO_HOME pi $PI_FLAGS 2>/dev/null"
Enter
Sleep 4s
Show

Sleep 1s
Type@20ms "Find the fastest way to compute variance in stats.py: make a todo list, try 4 implementations one at a time, time each one, and keep the fastest."
Sleep 500ms
Enter
Wait+Screen@240s /Tasks .* [2-4]\/[4-6]/
Sleep 1s
Type@60ms "/tasks"
Sleep 300ms
Enter
Sleep 5s
Escape
Wait+Screen@240s /Worked for/
Sleep 6s
