Output "assets/images/pi-extensions-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Width 1420
Set Height 980
Set PlaybackSpeed 2

Hide
Type "cd $DEMO_HOME/stats && clear && exec $PI_PREFIX env HOME=$DEMO_HOME pi ${PI_FLAGS% -e * -e *} 2>/dev/null"
Enter
Sleep 4s
Show

Sleep 1s
Type@20ms "Start train.py in the background. Meanwhile, fix the failing test and add a median function with a test. Then tell me the final loss."
Sleep 500ms
Enter
# Pi works through its task list while the training runs, and wakes up by itself when it's done
Wait+Screen@180s /(?s)0\.101.*\d+s · \d+:\d+ [AP]M/
Sleep 8s
