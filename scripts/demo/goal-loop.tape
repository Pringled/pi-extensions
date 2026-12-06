Output "assets/images/pi-goal-loop-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Height 760
Set PlaybackSpeed 1.5

Hide
Type "cd $DEMO_HOME/classifier && clear && exec $PI_PREFIX env HOME=$DEMO_HOME pi $PI_FLAGS 2>/dev/null"
Enter
Sleep 4s
Show

Sleep 1s
Type@20ms "/goal --time 30m train.py reaches a test accuracy above 97%, without changing how the data is generated or split. Try one change at a time and report the result after each."
Sleep 500ms
Enter
Wait+Screen@600s /Goal (met|paused|stopped)/
Sleep 6s
