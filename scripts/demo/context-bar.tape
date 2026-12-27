Output "assets/images/pi-context-bar-dark.gif"

Source "scripts/demo/style-dark.tape"
Set Height 400

Hide
Type "cd $DEMO_HOME/stats && clear && exec $PI_PREFIX env HOME=$DEMO_HOME pi $PI_FLAGS 2>/dev/null"
Enter
Sleep 4s
Show

Type "Say hi in five words."
Enter
Wait+Screen@90s /\d+s · \d+:\d+ [AP]M/
Sleep 5s
