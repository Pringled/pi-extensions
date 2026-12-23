Output "assets/images/pi-extensions-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Width 1420
Set Height 980
Set PlaybackSpeed 1.5

Hide
Type "cd $DEMO_HOME/stats && clear && exec $PI_PREFIX env HOME=$DEMO_HOME pi ${PI_FLAGS% -e *} 2>/dev/null"
Enter
Sleep 4s
Show

Sleep 1s
Type@20ms "Start train.py in the background. While it runs, fix the failing test in test_stats.py and add a median function with a test. Tell me the final loss when it's done."
Sleep 500ms
Enter
# Pi works through its task list while the training runs, and wakes up by itself when it's done
Wait+Screen@180s /(?s)exited 0.*Worked for/
Sleep 6s
