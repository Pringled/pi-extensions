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
Type@20ms "Add median, mode, variance and percentile to stats.py, one at a time, each with a test."
Sleep 500ms
Enter
Wait+Screen@240s /Worked for/
Sleep 6s
