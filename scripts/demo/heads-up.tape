Output "assets/images/pi-heads-up-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Height 980

Hide
Type "cd $DEMO_HOME/stats && clear && exec $PI_PREFIX env HOME=$DEMO_HOME pi $PI_FLAGS 2>/dev/null"
Enter
Sleep 4s
Show

Sleep 1s
Type@20ms "Make train.py finish in under 5 seconds and run it. Answer in one short sentence."
Sleep 500ms
Enter
Wait+Screen@180s /Heads-up  /
Sleep 6s
